import { decimalMoneyBalance } from '@rafamedtech/nuxt-shared/utils'
import * as z from 'zod'
import { orderMoney } from '#shared/utils/orderAmounts'
import type { Prisma, SalesOrderPayment } from '../../generated/prisma/client'
import type { AppUser, UserRole } from '~/types/siigo'
import type { OrderPayment } from '~/types/siigo-payments'
import { canDeletePaymentRecord, PAYMENT_FORM_KEYS, SIIGO_PAYMENT_METHODS } from '~/utils/orderPayment'
import { recordAuditEvent } from './audit'

const PAYMENT_VOID_TRANSACTION_OPTIONS = {
  isolationLevel: 'ReadCommitted' as const,
  maxWait: 5_000,
  timeout: 15_000
}

const dateSchema = z.iso.date('Usa una fecha válida con formato AAAA-MM-DD.')
const amountSchema = z.number().positive('El importe debe ser mayor a cero.')
  .max(9_999_999_999_999.99)
  .refine(value => Number(value.toFixed(2)) === value, 'El importe admite máximo dos decimales.')

export const createLocalOrderPaymentSchema = z.object({
  destination: z.literal('local'),
  requestId: z.string().uuid(),
  paymentMethod: z.enum(PAYMENT_FORM_KEYS as [string, ...string[]]),
  amount: amountSchema,
  date: dateSchema,
  reference: z.string().trim().max(250).nullable().optional(),
  observations: z.string().trim().max(2500).nullable().optional()
})

export const createOrderPaymentSchema = createLocalOrderPaymentSchema

export function orderPaymentTotals(orderTotal: number, payments: readonly Pick<OrderPayment, 'amount'>[]) {
  const total = orderMoney(orderTotal)
  const paid = payments.reduce((sum, payment) => sum.plus(orderMoney(payment.amount)), orderMoney(0))
  return {
    orderTotal: total.toNumber(),
    paidTotal: paid.toNumber(),
    balance: Math.max(0, total.minus(paid).toNumber())
  }
}

export function paymentMethodFromCfdi(cfdiCode: string) {
  return SIIGO_PAYMENT_METHODS.find(method => method.cfdiCode === cfdiCode)?.key ?? 'otro'
}

export function paymentStatus(totalPaid: number, orderTotal: number) {
  if (totalPaid <= 0) return 'pendiente_pago'
  return decimalMoneyBalance(orderTotal, totalPaid).lte(0) ? 'pago_recibido' : 'abonado'
}

export function assertPaymentFitsBalance(amount: number, paidTotal: number, orderTotal: number) {
  const balance = decimalMoneyBalance(orderTotal, paidTotal)
  if (orderMoney(amount).gt(balance)) {
    throw createError({
      statusCode: 422,
      statusMessage: `El importe supera el saldo pendiente de ${balance.toFixed(2)}.`
    })
  }
}

/** Filtro de Prisma para pagos vigentes (sin anular). Úsalo en toda suma o listado de cobros. */
export const ACTIVE_ORDER_PAYMENT = { voidedAt: null } as const satisfies Prisma.SalesOrderPaymentWhereInput

/** Pagos vigentes de una lista que incluye anulados. */
export function activeOrderPayments<T extends { voidedAt?: Date | string | null }>(payments: readonly T[]) {
  return payments.filter(payment => !payment.voidedAt)
}

/** Suma de los pagos vigentes de un pedido dentro de la transacción. */
export async function activeOrderPaidTotal(tx: Prisma.TransactionClient, orderId: string) {
  const totals = await tx.salesOrderPayment.aggregate({
    where: { orderId, ...ACTIVE_ORDER_PAYMENT },
    _sum: { amount: true }
  })
  return Number(totals._sum.amount?.toString() || 0)
}

/**
 * Recalcula `paymentStatus`, `paymentMethod` y `paymentDate` del pedido con sus pagos vigentes.
 * El método y la fecha son los del último pago vigente registrado.
 */
export async function refreshOrderPaymentSummary(
  tx: Prisma.TransactionClient,
  orderId: string,
  orderTotal: number,
  user: Pick<AppUser, 'email'>
) {
  const totalPaid = await activeOrderPaidTotal(tx, orderId)
  const latestPayment = await tx.salesOrderPayment.findFirst({
    where: { orderId, ...ACTIVE_ORDER_PAYMENT },
    orderBy: { createdAt: 'desc' },
    select: { paymentMethod: true, paymentDate: true }
  })
  await tx.salesOrder.update({
    where: { id: orderId },
    data: {
      paymentStatus: paymentStatus(totalPaid, orderTotal),
      paymentMethod: latestPayment?.paymentMethod ?? null,
      paymentDate: latestPayment?.paymentDate ?? null,
      updatedByEmail: user.email,
      version: { increment: 1 }
    }
  })
  return totalPaid
}

export function assertOrderPaymentVoidRole(role: UserRole) {
  if (role !== 'admin') {
    throw createError({
      statusCode: 403,
      statusMessage: 'Solo un administrador puede anular pagos.'
    })
  }
}

export function canVoidOrderPayment(payment: Pick<SalesOrderPayment, 'provider' | 'externalStatus' | 'siigoVoucherId'>) {
  return canDeletePaymentRecord(payment.provider, payment.externalStatus, payment.siigoVoucherId)
}

export const voidOrderPaymentSchema = z.object({
  reason: z.string().trim().min(3, 'Escribe el motivo (mínimo 3 caracteres).').max(1000)
})

/**
 * Anula un pago de un pedido con motivo; no lo borra. Conserva la historia y deja de contar en
 * saldos, `paymentStatus`, reportes de Pinturas y CVR. Un pago de un cobro se anula desde el cobro.
 */
export async function voidOrderPayment(orderId: string, paymentId: string, reason: string, user: AppUser) {
  assertOrderPaymentVoidRole(user.role)
  const { usePrisma } = await import('./prisma')

  return usePrisma().$transaction(async (tx: Prisma.TransactionClient) => {
    // Bloquear el pedido serializa la anulación con cobros, pagos y cambios de estado.
    await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${orderId}::uuid FOR UPDATE`
    const order = await tx.salesOrder.findUnique({
      where: { id: orderId },
      select: { total: true }
    })
    if (!order) {
      throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
    }
    const payment = await tx.salesOrderPayment.findFirst({
      where: { id: paymentId, orderId }
    })
    if (!payment) {
      throw createError({ statusCode: 404, statusMessage: 'No se encontró el pago.' })
    }
    if (payment.voidedAt) {
      throw createError({ statusCode: 409, statusMessage: 'El pago ya está anulado.' })
    }
    if (payment.receiptId) {
      throw createError({ statusCode: 409, statusMessage: 'Este pago pertenece a un cobro de varios pedidos. Anula el cobro completo desde Cobranza.' })
    }
    if (!canVoidOrderPayment(payment)) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Este pago puede estar vinculado con una recepción en Siigo y no se puede anular únicamente en la aplicación.'
      })
    }

    const voidedAt = new Date()
    await tx.salesOrderPayment.update({
      where: { id: payment.id },
      data: { voidedAt, voidedByEmail: user.email, voidReason: reason }
    })
    await recordAuditEvent(tx, user, {
      entityType: 'sales_order_payment',
      entityId: payment.id,
      action: 'void',
      snapshot: payment,
      changes: { voidedAt, voidedByEmail: user.email, voidReason: reason },
      reason,
      effectiveDate: payment.paymentDate,
      source: { type: 'sales_order', id: orderId }
    })
    await refreshOrderPaymentSummary(tx, orderId, Number(order.total.toString()), user)

    return orderPaymentView({ ...payment, voidedAt, voidedByEmail: user.email, voidReason: reason })
  }, PAYMENT_VOID_TRANSACTION_OPTIONS)
}

function decimal(value: { toString(): string }) {
  return Number(value.toString())
}

export function orderPaymentView(payment: SalesOrderPayment): OrderPayment {
  const hasSiigoData = payment.provider === 'siigo'
    && payment.siigoInvoiceId
    && payment.siigoInvoiceName
    && payment.siigoDocumentTypeId
    && payment.siigoPaymentTypeId
    && payment.siigoCfdiCode
    && payment.siigoPaymentMethod
    && payment.siigoQuote

  return {
    id: payment.id,
    requestId: payment.requestId,
    provider: payment.provider,
    externalStatus: payment.externalStatus as OrderPayment['externalStatus'],
    externalError: payment.externalError,
    paymentMethod: payment.paymentMethod,
    amount: decimal(payment.amount),
    currencyCode: payment.currencyCode,
    paymentDate: payment.paymentDate.toISOString().slice(0, 10),
    reference: payment.reference,
    observations: payment.observations,
    siigo: hasSiigoData
      ? {
          voucherId: payment.siigoVoucherId,
          voucherName: payment.siigoVoucherName,
          invoiceId: payment.siigoInvoiceId!,
          invoiceName: payment.siigoInvoiceName!,
          documentTypeId: payment.siigoDocumentTypeId!,
          paymentTypeId: payment.siigoPaymentTypeId!,
          costCenterId: payment.siigoCostCenterId,
          cfdiCode: payment.siigoCfdiCode!,
          paymentMethod: payment.siigoPaymentMethod === 'PPD' ? 'PPD' : 'PUE',
          quote: payment.siigoQuote!
        }
      : null,
    createdBy: {
      name: payment.createdByName,
      email: payment.createdByEmail
    },
    createdAt: payment.createdAt.toISOString(),
    receiptId: payment.receiptId,
    voidedAt: payment.voidedAt?.toISOString() ?? null,
    voidedByEmail: payment.voidedByEmail,
    voidReason: payment.voidReason
  }
}

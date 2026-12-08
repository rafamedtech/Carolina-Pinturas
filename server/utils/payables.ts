import { createHash } from 'node:crypto'
import Decimal from 'decimal.js'
import type { Prisma } from '../../generated/prisma/client'
import type { AppUser } from '~/types/siigo'
import type { PayableInvoiceView } from '~/types/purchases'
import { mexicoToday } from '~/utils/datetime'
import type { OpeningInvoiceInput, PayablePaymentInput } from '#shared/schemas/payables'
import { usePrisma } from './prisma'
import { purchaseAssert, purchaseBalance } from './purchase-domain'

// Cuentas por pagar (CVR-07): un abono es un pago real al proveedor. Se aplica a una o varias
// facturas del mismo proveedor y moneda y genera un solo gasto, que CVR concilia contra el banco.

type Tx = Prisma.TransactionClient
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue
const date = (s: string) => new Date(`${s}T00:00:00Z`)
const day = (d: Date) => d.toISOString().slice(0, 10)
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')

export type PaymentFields = Pick<PayablePaymentInput, 'providerId' | 'currencyCode' | 'date' | 'method' | 'exchangeRate' | 'applications'>

/** Bloquea el proveedor: serializa abonos, facturas de apertura y folios de un mismo proveedor. */
export async function lockProvider(tx: Tx, providerId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM siigo_customers WHERE id = ${providerId}::uuid FOR UPDATE`
  purchaseAssert(rows.length === 1, 'Proveedor no encontrado.')
}

/** Las órdenes se bloquean antes que el proveedor, en orden fijo, igual que en `mutatePurchase`. */
async function lockOrders(tx: Tx, orderIds: string[], skip: string[] = []) {
  const ids = [...new Set(orderIds)].filter(id => !skip.includes(id)).sort()
  for (const id of ids) await tx.purchaseOrder.update({ where: { id }, data: { version: { increment: 1 } } })
}

/** Proveedor tal como queda en el gasto: el de la orden o, sin orden, el catálogo local. */
async function providerSnapshot(tx: Tx, providerId: string, order: { providerName: string, providerRfc: string | null, providerPayload: Prisma.JsonValue } | null) {
  if (order) return { providerNameSnapshot: order.providerName, providerRfcSnapshot: order.providerRfc, providerPayload: json(order.providerPayload) }
  const provider = await tx.siigoCustomer.findUniqueOrThrow({ where: { id: providerId }, select: { displayName: true, rfcId: true, rawPayload: true } })
  return { providerNameSnapshot: provider.displayName, providerRfcSnapshot: provider.rfcId, providerPayload: json(provider.rawPayload) }
}

export function paymentDescription(invoices: Array<{ folio: string, opening: boolean, order: { folio: number } | null }>) {
  if (invoices.length === 1) {
    const [invoice] = invoices
    return invoice!.order ? `Compra OC-${invoice!.order.folio} / factura ${invoice!.folio}` : `Saldo inicial / factura ${invoice!.folio}`
  }
  const text = `Abono a facturas ${invoices.map(invoice => invoice.folio).join(', ')}`
  return text.length > 250 ? `${text.slice(0, 247)}...` : text
}

/**
 * Registra un abono con sus aplicaciones y su gasto. Valida proveedor, moneda, saldo de cada
 * factura y que la orden esté confirmada. `lockedOrderIds`: órdenes ya bloqueadas por el llamador.
 */
export async function applyPurchasePayment(tx: Tx, input: PaymentFields, user: AppUser, extra: { requestId?: string, requestHash?: string, lockedOrderIds?: string[] } = {}) {
  purchaseAssert(input.currencyCode !== 'MXN' || input.exchangeRate === 1, 'El tipo de cambio para MXN debe ser 1.')
  // Un abono es dinero que ya salió: no se registra con fecha futura.
  purchaseAssert(input.date <= mexicoToday(), 'La fecha del abono no puede ser posterior a hoy.')
  const ids = input.applications.map(a => a.invoiceId)
  const preview = await tx.purchaseInvoice.findMany({ where: { id: { in: ids } }, select: { orderId: true } })
  await lockOrders(tx, preview.flatMap(i => i.orderId ? [i.orderId] : []), extra.lockedOrderIds)
  await lockProvider(tx, input.providerId)
  const invoices = await tx.purchaseInvoice.findMany({
    where: { id: { in: ids } },
    include: { applications: true, order: { select: { folio: true, status: true, providerName: true, providerRfc: true, providerPayload: true } } }
  })
  purchaseAssert(invoices.length === ids.length, 'Una factura no existe.')
  for (const application of input.applications) {
    const invoice = invoices.find(i => i.id === application.invoiceId)!
    purchaseAssert(!invoice.voidedAt, `La factura ${invoice.folio} está anulada.`)
    purchaseAssert(invoice.providerId === input.providerId, `La factura ${invoice.folio} es de otro proveedor.`)
    purchaseAssert(invoice.currencyCode === input.currencyCode, `La factura ${invoice.folio} es de otra moneda.`)
    purchaseAssert(day(invoice.date) <= input.date, `La fecha del abono es anterior a la factura ${invoice.folio}.`)
    purchaseAssert(!invoice.order || invoice.order.status === 'confirmada', `La orden de la factura ${invoice.folio} no está confirmada.`)
    purchaseAssert(purchaseBalance(invoice.amount.toString(), invoice.applications).gte(application.amount), `El abono supera el saldo de la factura ${invoice.folio}.`)
  }
  const ordered = input.applications.map(a => invoices.find(i => i.id === a.invoiceId)!)
  const total = input.applications.reduce((sum, a) => sum.plus(a.amount), new Decimal(0))
  const payment = await tx.purchasePayment.create({ data: {
    invoiceId: ordered.length === 1 ? ordered[0]!.id : null,
    providerId: input.providerId, currencyCode: input.currencyCode,
    requestId: extra.requestId ?? null, requestHash: extra.requestHash ?? null,
    date: date(input.date), amount: total.toString(), exchangeRate: input.exchangeRate, method: input.method, createdBy: user.email,
    applications: { create: input.applications.map(a => ({ invoiceId: a.invoiceId, amount: a.amount })) }
  } })
  await tx.expense.create({ data: {
    purchasePaymentId: payment.id, expenseDate: date(input.date), category: 'Compra de materiales', description: paymentDescription(ordered),
    providerId: input.providerId, ...(await providerSnapshot(tx, input.providerId, ordered.find(i => i.order)?.order ?? null)),
    currencyCode: input.currencyCode, exchangeRate: input.exchangeRate, amount: total.toString(), paymentMethod: input.method,
    createdByUserId: user.id, createdByName: user.name, createdByEmail: user.email, createdByRole: user.role
  } })
  return payment
}

/** Anula un abono con todas sus aplicaciones y elimina su gasto. */
export async function voidPurchasePayment(tx: Tx, paymentId: string, reason: string, lockedOrderIds: string[] = []) {
  const preview = await tx.purchasePayment.findUnique({ where: { id: paymentId }, include: { applications: { include: { invoice: { select: { orderId: true } } } } } })
  purchaseAssert(preview && !preview.voidedAt, 'Pago no vigente.')
  const orderIds = preview.applications.flatMap(a => a.invoice.orderId ? [a.invoice.orderId] : [])
  // Desde una orden ya bloqueada no se bloquean otras fuera de orden (evita interbloqueos).
  purchaseAssert(!lockedOrderIds.length || orderIds.every(id => lockedOrderIds.includes(id)), 'Este abono también pagó facturas de otras compras; anúlalo desde Cuentas por pagar.')
  await lockOrders(tx, orderIds, lockedOrderIds)
  await lockProvider(tx, preview.providerId)
  const current = await tx.purchasePayment.findUniqueOrThrow({ where: { id: paymentId } })
  purchaseAssert(!current.voidedAt, 'Pago no vigente.')
  const removed = await tx.expense.deleteMany({ where: { purchasePaymentId: paymentId } })
  purchaseAssert(removed.count === 1, 'El gasto vinculado requiere revisión antes de anular el pago.')
  const voidedAt = new Date()
  await tx.purchasePayment.update({ where: { id: paymentId }, data: { voidedAt, voidReason: reason } })
  await tx.purchasePaymentApplication.updateMany({ where: { paymentId }, data: { voidedAt } })
}

/** Abono desde cuentas por pagar. Reintentar con el mismo `requestId` devuelve el mismo abono. */
export async function createPayablePayment(input: PayablePaymentInput, user: AppUser) {
  const { requestId, ...fields } = input
  const requestHash = hash({ actor: user.id, ...fields })
  const replay = async () => {
    const prior = await usePrisma().purchasePayment.findUnique({ where: { requestId } })
    if (!prior) return null
    purchaseAssert(prior.requestHash === requestHash, 'Identificador de solicitud reutilizado con otros datos.')
    return { id: prior.id }
  }
  const prior = await replay()
  if (prior) return prior
  try {
    return await usePrisma().$transaction(async (tx) => {
      const payment = await applyPurchasePayment(tx, fields, user, { requestId, requestHash })
      return { id: payment.id }
    }, { timeout: 15000 })
  } catch (error) {
    const result = await replay()
    if (result) return result
    throw error
  }
}

export async function voidPayablePayment(id: string, reason: string) {
  await usePrisma().$transaction(tx => voidPurchasePayment(tx, id, reason), { timeout: 15000 })
  return { id }
}

/** Un proveedor no repite el folio de una factura vigente (sin distinguir mayúsculas). */
export async function assertUniqueInvoiceFolio(tx: Tx, providerId: string, folio: string, exceptId?: string) {
  const duplicate = await tx.purchaseInvoice.findFirst({ where: { providerId, folio: { equals: folio, mode: 'insensitive' }, voidedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) } })
  purchaseAssert(!duplicate, 'Ya existe una factura vigente con este folio para el proveedor.')
}

/** Factura abierta al 31/12/2026 sin orden. Repetir la misma carga choca con el folio. */
export async function createOpeningInvoice(input: OpeningInvoiceInput, user: AppUser) {
  return usePrisma().$transaction(async (tx) => {
    const provider = await tx.siigoCustomer.findUnique({ where: { id: input.providerId }, select: { isSupplier: true } })
    purchaseAssert(provider?.isSupplier, 'Selecciona un proveedor.')
    await lockProvider(tx, input.providerId)
    await assertUniqueInvoiceFolio(tx, input.providerId, input.folio)
    const invoice = await tx.purchaseInvoice.create({ data: {
      opening: true, orderId: null, providerId: input.providerId, currencyCode: input.currencyCode,
      folio: input.folio, date: date(input.date), dueDate: date(input.dueDate), amount: input.amount, createdBy: user.email
    } })
    return { id: invoice.id }
  }, { timeout: 15000 })
}

export async function voidOpeningInvoice(id: string, reason: string) {
  return usePrisma().$transaction(async (tx) => {
    const preview = await tx.purchaseInvoice.findUnique({ where: { id }, select: { providerId: true } })
    purchaseAssert(preview, 'Factura de apertura no vigente.')
    await lockProvider(tx, preview.providerId)
    // Releer tras el bloqueo: un abono concurrente pudo aplicarse a esta factura.
    const invoice = await tx.purchaseInvoice.findUniqueOrThrow({ where: { id }, include: { applications: true } })
    purchaseAssert(invoice.opening && !invoice.voidedAt, 'Factura de apertura no vigente.')
    purchaseAssert(!invoice.applications.some(a => !a.voidedAt), 'Anula primero los abonos de esta factura.')
    await tx.purchaseInvoice.update({ where: { id }, data: { voidedAt: new Date(), voidReason: reason } })
    return { id }
  }, { timeout: 15000 })
}

export const payableInvoiceInclude = {
  order: { select: { id: true, folio: true, status: true } },
  provider: { select: { displayName: true } },
  applications: { include: { payment: { select: { id: true, date: true, amount: true, method: true, exchangeRate: true, voidedAt: true, voidReason: true, _count: { select: { applications: true } } } } } }
} satisfies Prisma.PurchaseInvoiceInclude
type PayableInvoiceRow = Prisma.PurchaseInvoiceGetPayload<{ include: typeof payableInvoiceInclude }>

export function payableInvoiceView(row: PayableInvoiceRow, today = mexicoToday()): PayableInvoiceView {
  const balance = row.voidedAt ? 0 : purchaseBalance(row.amount.toString(), row.applications).toNumber()
  return {
    id: row.id, folio: row.folio, date: day(row.date), dueDate: day(row.dueDate), amount: Number(row.amount), balance,
    status: row.voidedAt ? 'anulada' : balance === 0 ? 'liquidada' : day(row.dueDate) < today ? 'vencida' : 'pendiente',
    voidedAt: row.voidedAt?.toISOString() ?? null, voidReason: row.voidReason,
    opening: row.opening, orderId: row.order?.id ?? null, orderFolio: row.order?.folio ?? null,
    providerId: row.providerId, providerName: row.provider.displayName, currencyCode: row.currencyCode as 'MXN' | 'USD',
    payments: row.applications.map(a => ({
      id: a.payment.id, date: day(a.payment.date), amount: Number(a.amount), paymentTotal: Number(a.payment.amount),
      shared: a.payment._count.applications > 1, exchangeRate: Number(a.payment.exchangeRate), method: a.payment.method,
      voidedAt: a.payment.voidedAt?.toISOString() ?? null, voidReason: a.payment.voidReason
    })).sort((a, b) => a.date.localeCompare(b.date))
  }
}

/** Facturas vigentes de órdenes confirmadas y de apertura, para cuentas por pagar. */
export async function listPayableInvoices() {
  const rows = await usePrisma().purchaseInvoice.findMany({
    where: { voidedAt: null, OR: [{ opening: true }, { order: { status: 'confirmada' } }] },
    include: payableInvoiceInclude,
    orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }]
  })
  const today = mexicoToday()
  return rows.map(row => payableInvoiceView(row, today))
}

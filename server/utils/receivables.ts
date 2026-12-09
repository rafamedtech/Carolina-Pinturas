import { createHash } from 'node:crypto'
import Decimal from 'decimal.js'
import * as z from 'zod'
import { calendarDateKeyInTimeZone } from '@rafamedtech/nuxt-shared/utils'
import type { Prisma } from '../../generated/prisma/client'
import type { AppUser } from '~/types/siigo'
import { MEXICO_TIME_ZONE, mexicoToday } from '#shared/utils/datetime'
import { orderMoney } from '#shared/utils/orderAmounts'
import { PAYMENT_FORM_KEYS } from '#shared/utils/paymentMethods'
import { daysBetween, paymentCountsAsOf, receivableBucket, RECEIVABLE_BUCKETS } from '#shared/utils/receivables'
import type {
  OrderCreditContext,
  ReceiptCreateResult,
  ReceiptView,
  ReceivableBucket,
  ReceivableCredit,
  ReceivableCurrencyTotals,
  ReceivablePerson,
  ReceivableRow,
  ReceivablesResponse
} from '#shared/types/receivables'
import { recordAuditEvent } from './audit'
import { ACTIVE_ORDER_PAYMENT, refreshOrderPaymentSummary } from './order-payments'
import { orderNumber } from './orders'
import { usePrisma } from './prisma'

// Crédito y cobranza de pedidos (CVR-08.1). Un crédito identifica quién lo autorizó, quién sigue
// el cobro y su vencimiento. Un cobro es el dinero real del cliente: se aplica a uno o varios
// pedidos del mismo cliente y moneda y crea un pago por pedido con `receipt_id`. CVR lo lee como
// un solo movimiento de tesorería. Nada aquí escribe en Siigo.

type Tx = Prisma.TransactionClient

const TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 15_000 }
/** Estados que cuentan como venta entregada para «Saldo sin crédito». */
export const DELIVERED_STATUS_KEYS = ['entregado', 'facturado'] as const
const CLOSED_STATUS_KEYS = ['borrador', 'cancelado']
export const RECEIPT_APPLICATIONS_MAX = 50

const date = (value: string) => new Date(`${value}T00:00:00.000Z`)
/** Columnas `@db.Date`: el día ya viene en UTC. */
const dateKey = (value: Date) => value.toISOString().slice(0, 10)
/** Timestamps: día calendario en México. */
const mexicoDateKey = (value: Date) => calendarDateKeyInTimeZone(value, MEXICO_TIME_ZONE)
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function fail(statusCode: number, statusMessage: string): never {
  throw createError({ statusCode, statusMessage })
}

const dateSchema = z.iso.date('Usa una fecha válida con formato AAAA-MM-DD.')
const moneySchema = z.number().positive('El importe debe ser mayor a cero.')
  .max(9_999_999_999_999.99)
  .refine(value => Number(value.toFixed(2)) === value, 'El importe admite máximo dos decimales.')

export const orderCreditSchema = z.object({
  authorizedById: z.uuid('Selecciona quién autorizó el crédito.'),
  collectorId: z.uuid('Selecciona quién sigue el cobro.'),
  issueDate: dateSchema.nullish(),
  dueDate: dateSchema.nullish(),
  notes: z.string().trim().max(1000).nullish()
})
export type OrderCreditInput = z.infer<typeof orderCreditSchema>

export const receiptSchema = z.object({
  requestId: z.uuid(),
  customerId: z.uuid(),
  currencyCode: z.enum(['MXN', 'USD']),
  date: dateSchema,
  paymentMethod: z.enum(PAYMENT_FORM_KEYS as [string, ...string[]]),
  amount: moneySchema,
  reference: z.string().trim().max(250).nullish(),
  observations: z.string().trim().max(2500).nullish(),
  applications: z.array(z.object({ orderId: z.uuid(), amount: moneySchema }))
    .min(1, 'Selecciona al menos un pedido.')
    .max(RECEIPT_APPLICATIONS_MAX, `Aplica máximo ${RECEIPT_APPLICATIONS_MAX} pedidos por cobro.`)
}).refine(value => new Set(value.applications.map(item => item.orderId)).size === value.applications.length, 'No repitas pedidos.')
  .refine(
    value => value.applications.reduce((sum, item) => sum.plus(item.amount), new Decimal(0)).eq(value.amount),
    'La suma aplicada a los pedidos debe ser igual al importe del cobro.'
  )
export type ReceiptInput = z.infer<typeof receiptSchema>

export const receiptVoidSchema = z.object({
  reason: z.string().trim().min(3, 'Escribe el motivo (mínimo 3 caracteres).').max(1000)
})

export const receivablesQuerySchema = z.object({
  asOf: dateSchema.optional(),
  customerId: z.uuid().optional(),
  collectorId: z.uuid().optional(),
  status: z.enum(['open', 'all']).default('open')
})
export type ReceivablesQuery = z.infer<typeof receivablesQuerySchema>

const personSelect = { userId: true, name: true, role: true, active: true } as const
const creditInclude = {
  authorizedBy: { select: personSelect },
  collector: { select: personSelect }
} satisfies Prisma.SalesOrderCreditInclude
type CreditRecord = Prisma.SalesOrderCreditGetPayload<{ include: typeof creditInclude }>

function personView(person: { userId: string, name: string, role: string, active: boolean }): ReceivablePerson {
  return { id: person.userId, name: person.name, role: person.role, active: person.active }
}

export function creditView(credit: CreditRecord): ReceivableCredit {
  return {
    id: credit.id,
    authorizedBy: personView(credit.authorizedBy),
    collector: personView(credit.collector),
    issueDate: dateKey(credit.issueDate),
    dueDate: dateKey(credit.dueDate),
    notes: credit.notes,
    createdByEmail: credit.createdByEmail,
    updatedByEmail: credit.updatedByEmail,
    updatedAt: credit.updatedAt.toISOString()
  }
}

const latestDelivery = {
  where: { toStatusKey: 'entregado' },
  orderBy: { changedAt: 'desc' as const },
  take: 1,
  select: { changedAt: true }
}

/** Personas que pueden autorizar un crédito o seguir su cobro: usuarios activos que no son de consulta. */
export async function listReceivablePeople(): Promise<ReceivablePerson[]> {
  const people = await usePrisma().appUser.findMany({
    where: { active: true, role: { not: 'consulta' } },
    select: personSelect,
    orderBy: { name: 'asc' }
  })
  return people.map(personView)
}

function emptyBuckets(): Record<ReceivableBucket, number> {
  return Object.fromEntries(RECEIVABLE_BUCKETS.map(bucket => [bucket.key, 0])) as Record<ReceivableBucket, number>
}

/** Totales por moneda: saldo, vencido y antigüedad. */
export function receivableTotals(rows: readonly ReceivableRow[]): ReceivableCurrencyTotals[] {
  const groups = new Map<string, { balance: Decimal, overdue: Decimal, documents: number, buckets: Record<ReceivableBucket, Decimal> }>()
  for (const row of rows) {
    if (row.balance <= 0) continue
    const group = groups.get(row.currencyCode) ?? {
      balance: new Decimal(0),
      overdue: new Decimal(0),
      documents: 0,
      buckets: Object.fromEntries(RECEIVABLE_BUCKETS.map(bucket => [bucket.key, new Decimal(0)])) as Record<ReceivableBucket, Decimal>
    }
    group.balance = group.balance.plus(row.balance)
    if (row.bucket !== 'current' && row.bucket !== 'no_credit') group.overdue = group.overdue.plus(row.balance)
    group.buckets[row.bucket] = group.buckets[row.bucket].plus(row.balance)
    group.documents++
    groups.set(row.currencyCode, group)
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currencyCode, group]) => {
    const buckets = emptyBuckets()
    for (const bucket of RECEIVABLE_BUCKETS) buckets[bucket.key] = group.buckets[bucket.key].toNumber()
    return { currencyCode, balance: group.balance.toNumber(), overdue: group.overdue.toNumber(), documents: group.documents, buckets }
  })
}

/**
 * Pedidos por cobrar a una fecha. Incluye los pedidos con crédito emitido a esa fecha y los
 * entregados sin crédito («Saldo sin crédito»). El saldo usa el total vigente del pedido y los
 * pagos con fecha ≤ `asOf` que no estaban anulados ese día.
 */
export async function listReceivables(query: ReceivablesQuery, today = mexicoToday()): Promise<ReceivablesResponse> {
  const asOf = query.asOf ?? today
  const orders = await usePrisma().salesOrder.findMany({
    where: {
      statusKey: { notIn: CLOSED_STATUS_KEYS },
      orderDate: { lte: date(asOf) },
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.collectorId
        ? { credit: { is: { collectorId: query.collectorId } } }
        : { OR: [{ credit: { isNot: null } }, { statusKey: { in: [...DELIVERED_STATUS_KEYS] } }] })
    },
    select: {
      id: true,
      folio: true,
      statusKey: true,
      customerId: true,
      customerNameSnapshot: true,
      currencyCode: true,
      orderDate: true,
      total: true,
      credit: { include: creditInclude },
      statusHistory: latestDelivery,
      payments: {
        where: { paymentDate: { lte: date(asOf) } },
        select: { amount: true, paymentDate: true, voidedAt: true }
      }
    },
    orderBy: [{ orderDate: 'asc' }, { folio: 'asc' }]
  })

  const results: ReceivableRow[] = []
  for (const order of orders) {
    const deliveredDate = order.statusHistory[0] ? mexicoDateKey(order.statusHistory[0].changedAt) : null
    const credit = order.credit ? creditView(order.credit) : null
    const issueDate = credit?.issueDate ?? deliveredDate ?? dateKey(order.orderDate)
    if (issueDate > asOf) continue

    const paid = order.payments
      .filter(payment => paymentCountsAsOf({
        paymentDate: dateKey(payment.paymentDate),
        voidedDate: payment.voidedAt ? mexicoDateKey(payment.voidedAt) : null
      }, asOf))
      .reduce((sum, payment) => sum.plus(orderMoney(payment.amount.toString())), orderMoney(0))
    const total = orderMoney(order.total.toString())
    const balance = Decimal.max(0, total.minus(paid))
    if (balance.lte(0) && (query.status === 'open' || !credit)) continue

    const dueDate = credit?.dueDate ?? null
    results.push({
      orderId: order.id,
      orderNumber: orderNumber(order.folio),
      statusKey: order.statusKey,
      customerId: order.customerId,
      customerName: order.customerNameSnapshot,
      currencyCode: order.currencyCode,
      orderDate: dateKey(order.orderDate),
      deliveredDate,
      issueDate,
      dueDate,
      total: total.toNumber(),
      paid: paid.toNumber(),
      balance: balance.toNumber(),
      daysOverdue: dueDate ? daysBetween(dueDate, asOf) : null,
      bucket: receivableBucket(asOf, dueDate),
      credit
    })
  }
  results.sort((a, b) => (a.dueDate ?? a.issueDate).localeCompare(b.dueDate ?? b.issueDate) || a.orderNumber.localeCompare(b.orderNumber))
  return { asOf, status: query.status, results, totals: receivableTotals(results) }
}

const creditContextSelect = {
  id: true,
  folio: true,
  statusKey: true,
  customerNameSnapshot: true,
  currencyCode: true,
  orderDate: true,
  total: true,
  credit: { include: creditInclude },
  siigoInvoice: { select: { status: true, paymentMethod: true, dueDate: true } },
  statusHistory: latestDelivery,
  payments: { where: ACTIVE_ORDER_PAYMENT, select: { amount: true } }
} satisfies Prisma.SalesOrderSelect
type CreditContextRecord = Prisma.SalesOrderGetPayload<{ select: typeof creditContextSelect }>

function creditContextView(order: CreditContextRecord): OrderCreditContext {
  const total = orderMoney(order.total.toString())
  const paid = order.payments.reduce((sum, payment) => sum.plus(orderMoney(payment.amount.toString())), orderMoney(0))
  const invoice = order.siigoInvoice
  return {
    orderId: order.id,
    orderNumber: orderNumber(order.folio),
    statusKey: order.statusKey,
    customerName: order.customerNameSnapshot,
    currencyCode: order.currencyCode,
    total: total.toNumber(),
    paid: paid.toNumber(),
    balance: Decimal.max(0, total.minus(paid)).toNumber(),
    deliveredDate: order.statusHistory[0] ? mexicoDateKey(order.statusHistory[0].changedAt) : null,
    invoiceDueDate: invoice?.status === 'created' && invoice.paymentMethod === 'PPD' ? dateKey(invoice.dueDate) : null,
    credit: order.credit ? creditView(order.credit) : null
  }
}

export async function getOrderCreditContext(orderId: string, client: Tx = usePrisma()) {
  const order = await client.salesOrder.findUnique({ where: { id: orderId }, select: creditContextSelect })
  if (!order) fail(404, 'No se encontró el pedido.')
  return creditContextView(order)
}

async function assertCreditPeople(tx: Tx, ids: string[]) {
  const people = await tx.appUser.findMany({ where: { userId: { in: [...new Set(ids)] } }, select: personSelect })
  for (const id of ids) {
    const person = people.find(item => item.userId === id)
    if (!person || !person.active || person.role === 'consulta') {
      fail(422, 'Quien autoriza y quien sigue el cobro deben ser usuarios activos que no sean de consulta.')
    }
  }
}

/** Registra (`create`) o edita (`update`) el crédito de un pedido. Solo admin. */
export async function saveOrderCredit(orderId: string, input: OrderCreditInput, user: AppUser, mode: 'create' | 'update') {
  if (user.role !== 'admin') fail(403, 'Solo un administrador puede registrar o editar créditos.')

  return usePrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${orderId}::uuid FOR UPDATE`
    const context = await getOrderCreditContext(orderId, tx)
    if (CLOSED_STATUS_KEYS.includes(context.statusKey)) fail(409, 'Una cotización o un pedido cancelado no admite crédito.')
    const existing = await tx.salesOrderCredit.findUnique({ where: { orderId } })
    if (mode === 'create' && existing) fail(409, 'El pedido ya tiene crédito. Edítalo en lugar de registrar otro.')
    if (mode === 'update' && !existing) fail(404, 'El pedido no tiene crédito registrado.')
    if (mode === 'create' && context.balance <= 0) fail(409, 'El pedido no tiene saldo pendiente.')

    await assertCreditPeople(tx, [input.authorizedById, input.collectorId])
    const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: orderId }, select: { orderDate: true } })
    const issueDate = input.issueDate ?? (existing ? dateKey(existing.issueDate) : context.deliveredDate)
    if (!issueDate) fail(422, 'Captura la fecha de emisión: el pedido no tiene entrega registrada.')
    const dueDate = input.dueDate ?? (existing ? dateKey(existing.dueDate) : context.invoiceDueDate)
    if (!dueDate) fail(422, 'Captura la fecha de vencimiento.')
    if (issueDate < dateKey(order.orderDate)) fail(422, 'La emisión no puede ser anterior a la fecha del pedido.')
    if (dueDate < issueDate) fail(422, 'El vencimiento no puede ser anterior a la emisión.')

    const data = {
      authorizedById: input.authorizedById,
      collectorId: input.collectorId,
      issueDate: date(issueDate),
      dueDate: date(dueDate),
      notes: input.notes === undefined ? existing?.notes ?? null : input.notes || null,
      updatedByEmail: user.email
    }
    const saved = existing
      ? await tx.salesOrderCredit.update({ where: { orderId }, data })
      : await tx.salesOrderCredit.create({ data: { ...data, orderId, createdByEmail: user.email, createdByRole: user.role } })
    await recordAuditEvent(tx, user, {
      entityType: 'sales_order_credit',
      entityId: saved.id,
      action: existing ? 'update' : 'create',
      snapshot: existing ?? saved,
      changes: existing ? saved : undefined,
      effectiveDate: saved.issueDate,
      source: { type: 'sales_order', id: orderId }
    })
    return getOrderCreditContext(orderId, tx)
  }, TRANSACTION_OPTIONS)
}

async function lockCustomer(tx: Tx, customerId: string) {
  const rows = await tx.$queryRaw<Array<{ display_name: string | null }>>`SELECT display_name FROM siigo_customers WHERE id = ${customerId}::uuid FOR UPDATE`
  if (rows.length !== 1) fail(404, 'No se encontró el cliente.')
  return rows[0]!.display_name
}

/** Bloquea pedidos en orden fijo (después del cliente) para evitar interbloqueos. */
async function lockOrders(tx: Tx, orderIds: string[]) {
  for (const id of [...new Set(orderIds)].sort()) {
    await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${id}::uuid FOR UPDATE`
  }
}

function requestHashOf(input: ReceiptInput, user: AppUser) {
  const { requestId: _requestId, ...fields } = input
  return hash({
    actor: user.id,
    ...fields,
    reference: fields.reference || null,
    observations: fields.observations || null
  })
}

/**
 * Cobro a uno o varios pedidos del mismo cliente y moneda, en una transacción. Repetir el mismo
 * `requestId` (aun en paralelo) devuelve el mismo cobro; con otros datos responde 409.
 */
export async function createReceipt(input: ReceiptInput, user: AppUser): Promise<ReceiptCreateResult> {
  if (user.role !== 'admin') fail(403, 'Solo un administrador puede registrar cobros de varios pedidos.')
  const requestHash = requestHashOf(input, user)
  const replay = async (client: Tx = usePrisma()) => {
    const prior = await client.salesOrderReceipt.findUnique({ where: { requestId: input.requestId }, select: { id: true, requestHash: true } })
    if (!prior) return null
    if (prior.requestHash !== requestHash) fail(409, 'El identificador del cobro ya se usó con otros datos. Recarga antes de reintentar.')
    return { id: prior.id, repeated: true }
  }

  const prior = await replay()
  if (prior) return prior
  try {
    return await usePrisma().$transaction(async (tx) => {
      const customerName = await lockCustomer(tx, input.customerId)
      // Tras el bloqueo: una solicitud gemela ya pudo confirmar el mismo cobro.
      const twin = await replay(tx)
      if (twin) return twin
      if (input.date > mexicoToday()) fail(422, 'La fecha del cobro no puede ser posterior a hoy.')

      const orderIds = input.applications.map(item => item.orderId)
      await lockOrders(tx, orderIds)
      const orders = await tx.salesOrder.findMany({
        where: { id: { in: orderIds } },
        select: {
          id: true, folio: true, statusKey: true, customerId: true, customerNameSnapshot: true,
          currencyCode: true, orderDate: true, total: true,
          payments: { where: ACTIVE_ORDER_PAYMENT, select: { amount: true } }
        }
      })
      if (orders.length !== orderIds.length) fail(404, 'Uno de los pedidos no existe.')

      for (const application of input.applications) {
        const order = orders.find(item => item.id === application.orderId)!
        const label = orderNumber(order.folio)
        if (CLOSED_STATUS_KEYS.includes(order.statusKey)) fail(409, `${label} es una cotización o está cancelado.`)
        if (order.customerId !== input.customerId) fail(422, `${label} es de otro cliente.`)
        if (order.currencyCode !== input.currencyCode) fail(422, `${label} es de otra moneda.`)
        if (input.date < dateKey(order.orderDate)) fail(422, `La fecha del cobro es anterior a ${label}.`)
        const paid = order.payments.reduce((sum, payment) => sum.plus(orderMoney(payment.amount.toString())), orderMoney(0))
        const balance = Decimal.max(0, orderMoney(order.total.toString()).minus(paid))
        if (orderMoney(application.amount).gt(balance)) fail(422, `El importe aplicado a ${label} supera su saldo de ${balance.toFixed(2)}.`)
      }

      const shared = {
        provider: 'local',
        externalStatus: 'not_applicable',
        paymentMethod: input.paymentMethod,
        currencyCode: input.currencyCode,
        paymentDate: date(input.date),
        reference: input.reference || null,
        observations: input.observations || null,
        createdByName: user.name,
        createdByEmail: user.email,
        createdByRole: user.role
      }
      const receipt = await tx.salesOrderReceipt.create({
        data: {
          requestId: input.requestId,
          requestHash,
          customerId: input.customerId,
          customerNameSnapshot: customerName || orders[0]!.customerNameSnapshot,
          currencyCode: input.currencyCode,
          date: date(input.date),
          amount: input.amount,
          paymentMethod: input.paymentMethod,
          reference: shared.reference,
          observations: shared.observations,
          createdByName: user.name,
          createdByEmail: user.email,
          createdByRole: user.role,
          applications: {
            create: input.applications.map(item => ({ ...shared, orderId: item.orderId, amount: item.amount }))
          }
        }
      })
      for (const order of orders) {
        await refreshOrderPaymentSummary(tx, order.id, Number(order.total.toString()), user)
      }
      return { id: receipt.id, repeated: false }
    }, TRANSACTION_OPTIONS)
  } catch (error) {
    // Una solicitud paralela pudo ganar la carrera por `request_id` único.
    const result = await replay().catch(() => null)
    if (result) return result
    throw error
  }
}

const receiptInclude = {
  applications: {
    orderBy: { createdAt: 'asc' as const },
    include: { order: { select: { id: true, folio: true } } }
  }
} satisfies Prisma.SalesOrderReceiptInclude
type ReceiptRecord = Prisma.SalesOrderReceiptGetPayload<{ include: typeof receiptInclude }>

function receiptView(receipt: ReceiptRecord): ReceiptView {
  return {
    id: receipt.id,
    requestId: receipt.requestId,
    customerId: receipt.customerId,
    customerName: receipt.customerNameSnapshot,
    currencyCode: receipt.currencyCode,
    date: dateKey(receipt.date),
    amount: Number(receipt.amount.toString()),
    paymentMethod: receipt.paymentMethod,
    reference: receipt.reference,
    observations: receipt.observations,
    createdByName: receipt.createdByName,
    createdByEmail: receipt.createdByEmail,
    createdAt: receipt.createdAt.toISOString(),
    voidedAt: receipt.voidedAt?.toISOString() ?? null,
    voidedByEmail: receipt.voidedByEmail,
    voidReason: receipt.voidReason,
    applications: receipt.applications.map(payment => ({
      paymentId: payment.id,
      orderId: payment.order.id,
      orderNumber: orderNumber(payment.order.folio),
      amount: Number(payment.amount.toString()),
      voidedAt: payment.voidedAt?.toISOString() ?? null
    }))
  }
}

export async function getReceipt(id: string, client: Tx = usePrisma()) {
  const receipt = await client.salesOrderReceipt.findUnique({ where: { id }, include: receiptInclude })
  if (!receipt) fail(404, 'No se encontró el cobro.')
  return receiptView(receipt)
}

/** Anula un cobro y todas sus aplicaciones; recalcula el estado de pago de cada pedido. Solo admin. */
export async function voidReceipt(id: string, reason: string, user: AppUser) {
  if (user.role !== 'admin') fail(403, 'Solo un administrador puede anular cobros.')

  return usePrisma().$transaction(async (tx) => {
    const preview = await tx.salesOrderReceipt.findUnique({ where: { id }, select: { customerId: true, applications: { select: { orderId: true } } } })
    if (!preview) fail(404, 'No se encontró el cobro.')
    await lockCustomer(tx, preview.customerId)
    await lockOrders(tx, preview.applications.map(item => item.orderId))
    const receipt = await tx.salesOrderReceipt.findUniqueOrThrow({ where: { id }, include: { applications: true } })
    if (receipt.voidedAt) fail(409, 'El cobro ya está anulado.')
    if (receipt.applications.some(payment => !payment.voidedAt && (payment.provider !== 'local' || payment.siigoVoucherId))) {
      fail(409, 'Un pago de este cobro está vinculado con una recepción en Siigo y no se puede anular únicamente en la aplicación.')
    }

    const voidedAt = new Date()
    const voidFields = { voidedAt, voidedByEmail: user.email, voidReason: reason }
    await tx.salesOrderReceipt.update({ where: { id }, data: voidFields })
    await tx.salesOrderPayment.updateMany({ where: { receiptId: id, voidedAt: null }, data: voidFields })
    await recordAuditEvent(tx, user, {
      entityType: 'sales_order_receipt',
      entityId: id,
      action: 'void',
      snapshot: receipt,
      changes: voidFields,
      reason,
      effectiveDate: receipt.date,
      source: { type: 'customer', id: receipt.customerId }
    })
    const orders = await tx.salesOrder.findMany({
      where: { id: { in: [...new Set(receipt.applications.map(item => item.orderId))] } },
      select: { id: true, total: true }
    })
    for (const order of orders) {
      await refreshOrderPaymentSummary(tx, order.id, Number(order.total.toString()), user)
    }
    return getReceipt(id, tx)
  }, TRANSACTION_OPTIONS)
}

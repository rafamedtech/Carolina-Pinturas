import Decimal from 'decimal.js'
import type { Prisma } from '../../generated/prisma/client'
import type { AppUser } from '~/types/siigo'
import type { OrderTimelineCategory, OrderTimelineChange, SalesOrderTimelineItem } from '~/types/orders'
import { formatDate } from '#shared/utils/datetime'
import { paymentMethodDisplayLabel } from '#shared/utils/paymentMethods'
import { ORDER_LOGISTICS_ROLES } from '~/utils/roleAccess'

/** Tipos permitidos por el CHECK de `sales_order_events` (migración 20261210200000). */
export const ORDER_EVENT_TYPES = [
  'pedido_editado',
  'partida_cantidad',
  'partida_precio',
  'partida_observaciones',
  'partida_eliminada',
  'remision',
  'repartidor',
  'etiquetas',
  'requiere_factura',
  'almacen',
  'orden_cvr',
  'recibo_siigo',
  'recibo_siigo_asignado',
  'factura_siigo_asignada',
  'factura_siigo_retirada'
] as const

export type OrderEventType = typeof ORDER_EVENT_TYPES[number]

export const EVENT_CATEGORY: Record<OrderEventType, OrderTimelineCategory> = {
  pedido_editado: 'pedido',
  partida_cantidad: 'partida',
  partida_precio: 'partida',
  partida_observaciones: 'partida',
  partida_eliminada: 'partida',
  remision: 'logistica',
  repartidor: 'logistica',
  etiquetas: 'pedido',
  requiere_factura: 'pedido',
  almacen: 'logistica',
  orden_cvr: 'pedido',
  recibo_siigo: 'pago',
  recibo_siigo_asignado: 'pago',
  factura_siigo_asignada: 'factura',
  factura_siigo_retirada: 'factura'
}

/** Categorías con montos o documentos fiscales: solo las ven quienes consultan pagos y crédito. */
const FINANCIAL_CATEGORIES = new Set<OrderTimelineCategory>(['pago', 'cobro', 'factura', 'credito'])

export interface OrderEventInput {
  type: OrderEventType
  summary: string
  changes?: OrderTimelineChange[]
  note?: string | null
  /** Momento del cambio; permite agrupar filas escritas en la misma operación. */
  at?: Date
}

type Actor = Pick<AppUser, 'name' | 'email' | 'role'>

/** Registra un evento del pedido dentro de la misma transacción que produce el cambio. */
export async function recordOrderEvent(
  tx: Prisma.TransactionClient,
  orderId: string,
  user: Actor,
  input: OrderEventInput
) {
  await tx.salesOrderEvent.create({ data: orderEventData(orderId, user, input) })
}

export function orderEventData(orderId: string, user: Actor, input: OrderEventInput) {
  const details: { changes?: OrderTimelineChange[], note?: string } = {}
  if (input.changes?.length) details.changes = input.changes
  if (input.note?.trim()) details.note = input.note.trim()
  return {
    orderId,
    type: input.type,
    summary: input.summary,
    details: details as Prisma.InputJsonValue,
    actorName: user.name,
    actorEmail: user.email,
    actorRole: user.role,
    ...(input.at ? { createdAt: input.at } : {})
  }
}

// --- Formato de valores -----------------------------------------------------

const moneyFormatter = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })

export function eventMoney(value: Decimal.Value | null | undefined) {
  if (value === null || value === undefined) return null
  return moneyFormatter.format(new Decimal(value).toNumber())
}

export function eventQuantity(value: Decimal.Value | null | undefined) {
  if (value === null || value === undefined) return null
  return new Decimal(value).toDecimalPlaces(6).toString()
}

export function eventDate(value: Date | string | null | undefined) {
  if (!value) return null
  const key = typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
  return formatDate(key)
}

export function eventText(value: string | null | undefined) {
  const text = value?.trim()
  return text ? text : null
}

export function eventBoolean(value: boolean) {
  return value ? 'Sí' : 'No'
}

export function eventList(values: readonly string[]) {
  return values.length ? [...values].sort((a, b) => a.localeCompare(b, 'es')).join(', ') : null
}

/** Agrega un cambio solo si el valor mostrado es distinto. */
export function pushChange(changes: OrderTimelineChange[], label: string, before: string | null, after: string | null) {
  if (before !== after) changes.push({ label, before, after })
}

// --- Diferencias al editar el pedido completo ------------------------------

export interface OrderSnapshotLine {
  productId: string
  name: string
  quantity: Decimal.Value
  unitPrice: Decimal.Value
  discountType: string
  discountValue: Decimal.Value
  observations: string | null
}

export interface OrderSnapshot {
  customerName: string
  orderDate: Date | string
  promisedDate: Date | string | null
  observations: string | null
  requiresInvoice: boolean
  tags: string[]
  paymentMethod: string | null
  repartidorName: string | null
  warehouseName: string | null
  discountType: string
  discountValue: Decimal.Value
  total: Decimal.Value
  lines: OrderSnapshotLine[]
}

function discountLabel(type: string, value: Decimal.Value) {
  const amount = new Decimal(value)
  if (amount.isZero()) return 'Sin descuento'
  return type === 'porcentaje' ? `${amount.toString()} %` : eventMoney(amount)!
}

function lineLabel(line: OrderSnapshotLine) {
  return `${line.name} × ${eventQuantity(line.quantity)}`
}

/**
 * Compara el pedido antes y después de guardarlo desde el editor.
 * Las partidas se emparejan por producto en el orden en que aparecen.
 */
export function diffOrderSnapshots(before: OrderSnapshot, after: OrderSnapshot): OrderTimelineChange[] {
  const changes: OrderTimelineChange[] = []
  pushChange(changes, 'Cliente', before.customerName, after.customerName)
  pushChange(changes, 'Fecha del pedido', eventDate(before.orderDate), eventDate(after.orderDate))
  pushChange(changes, 'Fecha prometida', eventDate(before.promisedDate), eventDate(after.promisedDate))
  pushChange(changes, 'Observaciones', eventText(before.observations), eventText(after.observations))
  pushChange(changes, 'Requiere factura', eventBoolean(before.requiresInvoice), eventBoolean(after.requiresInvoice))
  pushChange(changes, 'Etiquetas', eventList(before.tags), eventList(after.tags))
  pushChange(changes, 'Método de pago', eventText(before.paymentMethod), eventText(after.paymentMethod))
  pushChange(changes, 'Repartidor', before.repartidorName, after.repartidorName)
  pushChange(changes, 'Almacén', before.warehouseName, after.warehouseName)
  pushChange(changes, 'Descuento', discountLabel(before.discountType, before.discountValue), discountLabel(after.discountType, after.discountValue))

  const remaining = [...before.lines]
  for (const line of after.lines) {
    const index = remaining.findIndex(previous => previous.productId === line.productId)
    if (index === -1) {
      changes.push({ label: 'Partida agregada', before: null, after: lineLabel(line) })
      continue
    }
    const [previous] = remaining.splice(index, 1)
    const prefix = line.name
    pushChange(changes, `${prefix} · cantidad`, eventQuantity(previous!.quantity), eventQuantity(line.quantity))
    pushChange(changes, `${prefix} · precio`, eventMoney(previous!.unitPrice), eventMoney(line.unitPrice))
    pushChange(changes, `${prefix} · descuento`, discountLabel(previous!.discountType, previous!.discountValue), discountLabel(line.discountType, line.discountValue))
    pushChange(changes, `${prefix} · observaciones`, eventText(previous!.observations), eventText(line.observations))
  }
  for (const line of remaining) {
    changes.push({ label: 'Partida eliminada', before: lineLabel(line), after: null })
  }

  pushChange(changes, 'Total', eventMoney(before.total), eventMoney(after.total))
  return changes
}

// --- Línea de tiempo -------------------------------------------------------

type ActorView = SalesOrderTimelineItem['actor']

interface StatusHistoryRecord {
  id: bigint
  fromStatusKey: string | null
  toStatusKey: string
  note: string | null
  changedByName: string
  changedByEmail: string
  changedByRole: string
  changedAt: Date
  fromStatus: { label: string } | null
  toStatus: { label: string }
}

interface PriceHistoryRecord {
  id: bigint
  previousPrice: Decimal.Value
  newPrice: Decimal.Value
  note: string | null
  changedByName: string
  changedByEmail: string
  changedByRole: string
  changedAt: Date
}

interface EventRecord {
  id: bigint
  type: string
  summary: string
  details: Prisma.JsonValue
  actorName: string
  actorEmail: string
  actorRole: string
  createdAt: Date
}

interface PaymentRecord {
  id: string
  amount: Decimal.Value
  currencyCode: string
  paymentMethod: string
  paymentDate: Date
  reference: string | null
  receiptId: string | null
  createdByName: string
  createdByEmail: string
  createdByRole: string
  createdAt: Date
  voidedAt: Date | null
  voidedByEmail: string | null
  voidReason: string | null
}

interface InvoiceRecord {
  id: string
  status: string
  siigoInvoiceName: string | null
  total: Decimal.Value
  lastError: string | null
  createdByName: string
  createdByEmail: string
  createdByRole: string
  requestedAt: Date
}

interface CreditAuditRecord {
  id: string
  action: string
  actorEmail: string
  actorRole: string
  createdAt: Date
  snapshot: Prisma.JsonValue
  changes: Prisma.JsonValue | null
}

export interface OrderTimelineSources {
  statusHistory: StatusHistoryRecord[]
  items: Array<{ name: string, priceHistory: PriceHistoryRecord[] }>
  events: EventRecord[]
  payments: PaymentRecord[]
  siigoInvoice: InvoiceRecord | null
  creditAudits: CreditAuditRecord[]
}

const LEGACY_UPDATE_NOTES = new Set(['pedido actualizado.', 'cotización actualizada.'])

function actor(name: string, email: string, role: string): ActorView {
  return { name, email, role }
}

function eventDetails(value: Prisma.JsonValue): { changes: OrderTimelineChange[], note: string | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { changes: [], note: null }
  const record = value as Record<string, unknown>
  const changes = Array.isArray(record.changes)
    ? record.changes.filter((change): change is OrderTimelineChange => (
        !!change && typeof change === 'object' && typeof (change as OrderTimelineChange).label === 'string'
      ))
    : []
  return { changes, note: typeof record.note === 'string' ? record.note : null }
}

function jsonDate(value: unknown) {
  return typeof value === 'string' ? eventDate(value) : null
}

export function canViewOrderFinancialHistory(role: AppUser['role']) {
  return role === 'consulta' || (ORDER_LOGISTICS_ROLES as readonly string[]).includes(role)
}

/**
 * Une en una sola lista, del más antiguo al más reciente, los cambios del pedido
 * que viven en tablas distintas. Los registros anteriores a `sales_order_events`
 * se reconstruyen con lo que ya existe en la base; no se infiere nada más.
 */
export function buildOrderTimeline(sources: OrderTimelineSources, role: AppUser['role']): SalesOrderTimelineItem[] {
  const timeline: SalesOrderTimelineItem[] = []
  // El historial de precio se guarda con el mismo instante que el evento que ya lo describe:
  // el ajuste por partida lo repite completo; la edición completa muestra el precio en su detalle
  // pero no la nota, así que solo se omite la fila sin nota.
  const priceEventInstants = new Set<number>()
  const editInstants = new Set<number>()
  // Una factura existente asignada a mano ya aparece como evento con el mismo instante.
  const invoiceAssignInstants = new Set<number>()

  sources.statusHistory.forEach((entry, index) => {
    const note = entry.note?.trim() || null
    const isCreation = index === 0 && !entry.fromStatusKey
    const isLegacyUpdate = !isCreation && !entry.fromStatusKey && !!note && LEGACY_UPDATE_NOTES.has(note.toLowerCase())
    timeline.push({
      id: `status-${entry.id}`,
      category: isLegacyUpdate ? 'pedido' : 'estado',
      title: isCreation
        ? (entry.toStatusKey === 'borrador' ? 'Cotización creada' : `Pedido creado · ${entry.toStatus.label}`)
        : isLegacyUpdate
          ? (entry.toStatusKey === 'borrador' ? 'Cotización actualizada' : 'Pedido actualizado')
          : `${entry.fromStatus ? `${entry.fromStatus.label} → ` : ''}${entry.toStatus.label}`,
      description: isCreation || isLegacyUpdate ? null : note,
      changes: [],
      actor: actor(entry.changedByName, entry.changedByEmail, entry.changedByRole),
      at: entry.changedAt.toISOString(),
      ...(isLegacyUpdate ? {} : { status: { from: entry.fromStatusKey, to: entry.toStatusKey } })
    })
  })

  for (const event of sources.events) {
    const type = event.type as OrderEventType
    const category = EVENT_CATEGORY[type] as OrderTimelineCategory | undefined
    // Un tipo sin categoría no se muestra: podría contener datos financieros.
    if (!category) continue
    if (type === 'pedido_editado') editInstants.add(event.createdAt.getTime())
    if (type === 'partida_precio') priceEventInstants.add(event.createdAt.getTime())
    if (type === 'factura_siigo_asignada') invoiceAssignInstants.add(event.createdAt.getTime())
    const details = eventDetails(event.details)
    timeline.push({
      id: `event-${event.id}`,
      category,
      title: event.summary,
      description: details.note,
      changes: details.changes,
      actor: actor(event.actorName, event.actorEmail, event.actorRole),
      at: event.createdAt.toISOString()
    })
  }

  for (const item of sources.items) {
    for (const entry of item.priceHistory) {
      const instant = entry.changedAt.getTime()
      if (priceEventInstants.has(instant) || (editInstants.has(instant) && !eventText(entry.note))) continue
      timeline.push({
        id: `price-${entry.id}`,
        category: 'partida',
        title: `Precio modificado · ${item.name}`,
        description: eventText(entry.note),
        changes: [{ label: 'Precio unitario', before: eventMoney(entry.previousPrice), after: eventMoney(entry.newPrice) }],
        actor: actor(entry.changedByName, entry.changedByEmail, entry.changedByRole),
        at: entry.changedAt.toISOString()
      })
    }
  }

  if (canViewOrderFinancialHistory(role)) {
    for (const payment of sources.payments) {
      const fromReceipt = !!payment.receiptId
      const amount = eventMoney(payment.amount)
      const changes: OrderTimelineChange[] = [
        { label: 'Monto', before: null, after: amount },
        { label: 'Método', before: null, after: paymentMethodDisplayLabel(payment.paymentMethod) ?? payment.paymentMethod },
        { label: 'Fecha de pago', before: null, after: eventDate(payment.paymentDate) }
      ]
      if (payment.reference) changes.push({ label: 'Referencia', before: null, after: payment.reference })
      timeline.push({
        id: `payment-${payment.id}`,
        category: fromReceipt ? 'cobro' : 'pago',
        title: fromReceipt ? `Cobro aplicado · ${amount}` : `Pago registrado · ${amount}`,
        description: null,
        changes,
        actor: actor(payment.createdByName, payment.createdByEmail, payment.createdByRole),
        at: payment.createdAt.toISOString()
      })
      if (payment.voidedAt) {
        timeline.push({
          id: `payment-void-${payment.id}`,
          category: fromReceipt ? 'cobro' : 'pago',
          title: fromReceipt ? `Cobro anulado · ${amount}` : `Pago anulado · ${amount}`,
          description: eventText(payment.voidReason),
          changes: [],
          actor: payment.voidedByEmail ? actor(payment.voidedByEmail, payment.voidedByEmail, '') : null,
          at: payment.voidedAt.toISOString()
        })
      }
    }

    const invoice = sources.siigoInvoice
    if (invoice && !invoiceAssignInstants.has(invoice.requestedAt.getTime())) {
      timeline.push({
        id: `invoice-${invoice.id}`,
        category: 'factura',
        title: invoice.siigoInvoiceName ? `Factura solicitada · ${invoice.siigoInvoiceName}` : 'Factura solicitada en Siigo',
        description: invoice.status === 'failed' ? eventText(invoice.lastError) : null,
        changes: [
          { label: 'Estado', before: null, after: INVOICE_STATUS_LABELS[invoice.status] ?? invoice.status },
          { label: 'Total', before: null, after: eventMoney(invoice.total) }
        ],
        actor: actor(invoice.createdByName, invoice.createdByEmail, invoice.createdByRole),
        at: invoice.requestedAt.toISOString()
      })
    }

    for (const audit of sources.creditAudits) {
      const values = (audit.action === 'create' ? audit.snapshot : audit.changes) as Record<string, unknown> | null
      const before = audit.action === 'create' ? null : audit.snapshot as Record<string, unknown> | null
      const changes: OrderTimelineChange[] = []
      pushChange(changes, 'Emisión', jsonDate(before?.issueDate), jsonDate(values?.issueDate))
      pushChange(changes, 'Vencimiento', jsonDate(before?.dueDate), jsonDate(values?.dueDate))
      timeline.push({
        id: `credit-${audit.id}`,
        category: 'credito',
        title: audit.action === 'create' ? 'Crédito registrado' : 'Crédito actualizado',
        description: null,
        changes,
        // Como en /credit: solo admin y consulta ven el correo de quien registró el crédito.
        actor: role === 'admin' || role === 'consulta'
          ? actor(audit.actorEmail, audit.actorEmail, audit.actorRole)
          : actor('Administración', '', audit.actorRole),
        at: audit.createdAt.toISOString()
      })
    }
  }

  return timeline
    .filter(entry => canViewOrderFinancialHistory(role) || !FINANCIAL_CATEGORIES.has(entry.category))
    // Orden estable: a igual instante conserva estados → eventos → precios → pagos.
    .sort((a, b) => a.at.localeCompare(b.at))
}

const INVOICE_STATUS_LABELS: Record<string, string> = {
  pending: 'En proceso',
  created: 'Creada',
  stamped: 'Timbrada',
  synced: 'Registrada',
  failed: 'Con error',
  uncertain: 'Sin confirmar',
  unknown: 'Sin confirmar'
}

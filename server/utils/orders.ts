import { randomUUID } from 'node:crypto'
import { inventoryRequest, inventorySettings, syncOrderInventory, assertOrderInventoryEditable } from './inventory'
import { orderWarehouseForSave } from './order-warehouse'
import { ACTIVE_ORDER_PAYMENT, activeOrderPaidTotal, orderPaymentTotals, paymentStatus } from './order-payments'
import { fillProductAccountGroups } from './product-catalog-persistence'
import { captureInventoryRecipes } from './product-compositions'
import { fillOrderRecipeUnits } from './order-recipe-units'
import { inventoryRecipeSchema } from '#shared/schemas/product'
import Decimal from 'decimal.js'
import { orderLineAmounts as lineAmounts, orderAmounts as orderTotals, orderMoney } from '#shared/utils/orderAmounts'
import { missingTaxPercentageMessage, productTaxPercentages } from '#shared/utils/productTaxes'
import type { Prisma, SalesOrder } from '../../generated/prisma/client'
import type { AppUser, SiigoCustomer, SiigoProduct } from '~/types/siigo'
import type { SalesOrderDetail, SalesOrderListItem } from '~/types/orders'
import type {
  CreateOrderInput,
  DeleteOrderItemInput,
  UpdateOrderInput,
  RequireOrderInvoiceInput,
  UpdateOrderRemisionInput,
  UpdateOrderRepartidorInput,
  UpdateOrderTagsInput,
  UpdateOrderStatusInput,
  UpdateOrderItemPriceInput,
  UpdateOrderItemQuantityInput,
  UpdateOrderItemObservationsInput
} from './order-validation'
import { STATUS_KEYS_REQUIRING_REPARTIDOR } from './order-validation'
import { usePrisma } from './prisma'
import {
  buildOrderTimeline,
  canViewOrderFinancialHistory,
  diffOrderSnapshots,
  eventList,
  eventMoney,
  eventQuantity,
  eventText,
  recordOrderEvent
} from './order-events'
import type { OrderSnapshot, OrderTimelineSources } from './order-events'
import type { OrderCvrLink } from './order-cvr-link'
import { assertCanOrderForCustomer, INTERNAL_CUSTOMER_FLAGS_SELECT, isBodyShopCustomer } from './order-internal-customer'
import {
  canEditOrderRemision,
  canManageOrderLogistics,
  canViewInternalOrders,
  editableOrderStatusKeys
} from '~/utils/roleAccess'
import { resolveCreatedOrderStatusKey } from '~/utils/orderCreation'
import { isCounterCustomerName, orderCustomerDisplayName } from '~/utils/siigoCustomer'
import { paymentMethodDisplayLabel } from '#shared/utils/paymentMethods'
import {
  siigoCustomerDisplayName,
  siigoJson,
  upsertSiigoCustomer
} from './siigo-persistence'

const orderDetailInclude = {
  inventoryMovements: { where: { type: 'surtido' }, select: { id: true } },
  inventoryReservations: { select: { productId: true }, take: 1 },
  status: true,
  customer: true,
  repartidor: {
    select: { esMostrador: true }
  },
  siigoInvoice: {
    select: {
      id: true,
      status: true,
      siigoInvoiceId: true,
      siigoInvoiceName: true,
      total: true,
      lastError: true,
      createdByName: true,
      createdByEmail: true,
      createdByRole: true,
      requestedAt: true
    }
  },
  events: {
    orderBy: { createdAt: 'asc' }
  },
  payments: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      amount: true,
      currencyCode: true,
      paymentMethod: true,
      paymentDate: true,
      reference: true,
      receiptId: true,
      createdByName: true,
      createdByEmail: true,
      createdByRole: true,
      createdAt: true,
      voidedAt: true,
      voidedByEmail: true,
      voidReason: true
    }
  },
  items: {
    orderBy: { position: 'asc' },
    include: {
      priceHistory: {
        orderBy: { changedAt: 'asc' }
      }
    }
  },
  statusHistory: {
    include: {
      fromStatus: true,
      toStatus: true
    },
    orderBy: { changedAt: 'asc' }
  }
} satisfies Prisma.SalesOrderInclude

type OrderDetailRecord = Prisma.SalesOrderGetPayload<{ include: typeof orderDetailInclude }>

// Prisma cancela las transacciones interactivas después de 5 s por defecto.
// Los snapshots de Siigo se sincronizan antes y fuera de la transacción, de
// modo que la escritura del pedido conserva un límite explícito y acotado:
// la latencia del pooler de producción puede superar el umbral predeterminado
// aun con queries pequeñas, y con varias partidas lo agotaba.
const ORDER_WRITE_TRANSACTION_OPTIONS = {
  maxWait: 5_000,
  timeout: 15_000
} as const

function money(value: Decimal.Value) {
  return new Decimal(value).toDecimalPlaces(6)
}

function number(value: { toString(): string } | number) {
  return Number(value.toString())
}

function dateOnly(value: Date | null) {
  return value ? value.toISOString().slice(0, 10) : null
}

function orderTaxBreakdown(order: OrderDetailRecord): SalesOrderDetail['taxBreakdown'] {
  const breakdown = new Map<string, {
    name: string
    percentage: number | null
    amount: Decimal
  }>()

  for (const item of order.items) {
    const taxes = Array.isArray(item.taxPayload)
      ? item.taxPayload.flatMap((tax) => {
          if (!tax || typeof tax !== 'object' || Array.isArray(tax)) return []

          const percentage = Number(tax.percentage)
          if (!Number.isFinite(percentage) || percentage <= 0) return []

          const name = typeof tax.name === 'string' && tax.name.trim()
            ? tax.name.trim()
            : typeof tax.type === 'string' && tax.type.trim()
              ? tax.type.trim()
              : 'Impuesto'

          return [{ name, percentage }]
        })
      : []
    const itemTaxAmount = money(item.taxAmount)
    const combinedPercentage = taxes.reduce(
      (total, tax) => total.plus(tax.percentage),
      money(0)
    )

    if (!taxes.length || combinedPercentage.isZero()) {
      if (!itemTaxAmount.isZero()) {
        const current = breakdown.get('Impuestos|')
        breakdown.set('Impuestos|', {
          name: 'Impuestos',
          percentage: null,
          amount: (current?.amount || money(0)).plus(itemTaxAmount)
        })
      }
      continue
    }

    for (const tax of taxes) {
      const key = `${tax.name}|${tax.percentage}`
      const current = breakdown.get(key)
      const amount = itemTaxAmount.mul(tax.percentage).div(combinedPercentage)
      breakdown.set(key, {
        name: tax.name,
        percentage: tax.percentage,
        amount: (current?.amount || money(0)).plus(amount)
      })
    }
  }

  return [...breakdown.values()].map(tax => ({
    name: tax.name,
    percentage: tax.percentage,
    amount: number(tax.amount)
  }))
}

export function orderNumber(folio: number) {
  return `PED-${String(folio).padStart(6, '0')}`
}

function productPrice(product: SiigoProduct) {
  const price = product.prices?.find(item =>
    item.currency_code === 'MXN' && item.price_list?.some(entry => entry.position === 1)
  ) ?? product.prices?.find(item => item.price_list?.some(entry => entry.position === 1))
  ?? product.prices?.[0]
  const entry = price?.price_list?.find(item => item.position === 1) ?? price?.price_list?.[0]
  const value = Number(entry?.value ?? 0)

  return {
    currencyCode: price?.currency_code || 'MXN',
    value: Number.isFinite(value) ? orderMoney(value) : orderMoney(0)
  }
}

function taxPercentagesFromPayload(taxPayload: Prisma.JsonValue): number[] {
  const taxes = Array.isArray(taxPayload) ? taxPayload : []
  return taxes.flatMap((tax) => {
    if (!tax || typeof tax !== 'object' || Array.isArray(tax)) return []
    const percentage = Number(tax.percentage)
    return Number.isFinite(percentage) ? [percentage] : []
  })
}

function buildLine(
  product: SiigoProduct,
  line: {
    quantity: number
    unitPrice?: number | null
    priceNote?: string | null
    observations?: string | null
    discountType: string
    discountValue: number
  },
  position: number
) {
  const quantity = money(line.quantity)
  const selectedPrice = productPrice(product)
  // El precio editado en el editor sustituye al de lista de Siigo; el cambio
  // queda auditado en sales_order_item_price_history al guardar.
  const unitPrice = line.unitPrice != null ? orderMoney(line.unitPrice) : selectedPrice.value
  const priceOverridden = !unitPrice.equals(selectedPrice.value)
  const percentage = productTaxPercentages(product.taxes)
  if (!percentage) {
    throw createError({ statusCode: 422, statusMessage: missingTaxPercentageMessage(product.code, 'guardar el pedido') })
  }
  const { subtotal, discountAmount, taxAmount, total } = lineAmounts(
    quantity,
    unitPrice,
    percentage,
    product.tax_included ?? false,
    line.discountType,
    line.discountValue
  )
  const unit = product.unit && typeof product.unit === 'object' ? product.unit : undefined

  return {
    position,
    productId: product.id,
    productCodeSnapshot: product.code,
    productNameSnapshot: product.name,
    productDescriptionSnapshot: product.description || null,
    productReferenceSnapshot: product.reference || null,
    unitCodeSnapshot: unit?.code || null,
    unitNameSnapshot: unit?.name || null,
    productPayload: siigoJson(product),
    quantity: quantity.toString(),
    unitPrice: unitPrice.toString(),
    taxIncluded: product.tax_included ?? false,
    discountType: line.discountType,
    discountValue: orderMoney(line.discountValue).toString(),
    discountPercentage: line.discountType === 'porcentaje' ? orderMoney(line.discountValue).toString() : '0',
    discountAmount: discountAmount.toString(),
    taxPayload: siigoJson(product.taxes || []),
    subtotal: subtotal.toString(),
    taxAmount: taxAmount.toString(),
    total: total.toString(),
    observations: line.observations || null,
    currencyCode: selectedPrice.currencyCode,
    catalogPrice: selectedPrice.value.toString(),
    priceNote: line.priceNote || null,
    priceOverridden
  }
}

type BuiltLine = ReturnType<typeof buildLine>

function assertLinePricePermission(lines: BuiltLine[], user: AppUser) {
  if (lines.some(line => line.priceOverridden) && !canManageOrderLogistics(user.role)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para modificar el precio de las partidas.'
    })
  }
}

// createMany no devuelve ids: se recuperan por posición para ligar el
// historial de precio de las partidas con precio editado.
async function createLinePriceHistory(
  tx: Prisma.TransactionClient,
  orderId: string,
  lines: BuiltLine[],
  user: AppUser,
  at: Date
) {
  const overriddenLines = lines.filter(line => line.priceOverridden)
  if (!overriddenLines.length) return

  const createdItems = await tx.salesOrderItem.findMany({
    where: { orderId },
    select: { id: true, position: true }
  })
  const itemIdByPosition = new Map(createdItems.map(item => [item.position, item.id]))

  await tx.salesOrderItemPriceHistory.createMany({
    data: overriddenLines.flatMap((line) => {
      const orderItemId = itemIdByPosition.get(line.position)
      if (!orderItemId) return []

      return [{
        orderItemId,
        orderId,
        previousPrice: line.catalogPrice,
        newPrice: line.unitPrice,
        note: line.priceNote,
        changedByName: user.name,
        changedByEmail: user.email,
        changedByRole: user.role,
        changedAt: at
      }]
    })
  })
}

const IGUALACION_MATCH = 'igualacion de color'
const IGUALACION_CODE_PREFIX = 'bi-'
const IGUALACION_STATUS_KEYS = ['confirmado', 'surtido', 'en_espera']
const igualacionFilter = {
  items: {
    some: {
      OR: [
        { productCodeSnapshot: { contains: IGUALACION_MATCH, mode: 'insensitive' as const } },
        { productNameSnapshot: { contains: IGUALACION_MATCH, mode: 'insensitive' as const } },
        { productCodeSnapshot: { startsWith: IGUALACION_CODE_PREFIX, mode: 'insensitive' as const } }
      ]
    }
  }
} satisfies Prisma.SalesOrderWhereInput

function isIgualacionItem(item: { productCodeSnapshot: string, productNameSnapshot: string }) {
  const code = item.productCodeSnapshot.toLowerCase()

  return code.includes(IGUALACION_MATCH)
    || item.productNameSnapshot.toLowerCase().includes(IGUALACION_MATCH)
    || code.startsWith(IGUALACION_CODE_PREFIX)
}

function orderVisibilityFilter(user: AppUser): Prisma.SalesOrderWhereInput {
  if (user.role === 'igualaciones') return igualacionFilter

  if (user.role === 'repartidor') {
    return {
      OR: [
        ...(user.repartidorId ? [{ repartidorId: user.repartidorId }] : []),
        { vendedorEmail: { equals: user.email, mode: 'insensitive' } }
      ]
    }
  }

  return {}
}

function assertStatusPermission(user: AppUser, statusKey: string) {
  const editableStatusKeys = editableOrderStatusKeys(user.role)

  if (editableStatusKeys && !editableStatusKeys.includes(statusKey)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para asignar ese estado al pedido.'
    })
  }
}

/**
 * Vehículo, Unidad y cliente del taller son datos personales de CVR: solo los ven los roles con acceso a
 * pedidos internos (`canViewInternalOrders`). Los demás reciben solo el folio de la OT.
 */
function cvrServiceOrderSummary(order: SalesOrder, role: AppUser['role']) {
  if (!order.cvrServiceOrderId || !order.cvrServiceOrderFolio) return null
  const showJob = canViewInternalOrders(role)
  return {
    folio: order.cvrServiceOrderFolio,
    vehicle: showJob ? order.cvrVehicle : null,
    unit: showJob ? order.cvrVehicleUnit : null,
    customerName: showJob ? order.cvrCustomerName : null
  }
}

function listItem(role: AppUser['role'], order: SalesOrder & {
  payments?: { amount: Prisma.Decimal }[]
  siigoInvoice?: { status: string, siigoInvoiceName?: string | null, siigoInvoiceId?: string | null } | null
  status: { key: string, label: string, color: string, sortOrder: number, isTerminal: boolean }
  _count: { items: number }
  statusHistory?: { toStatusKey: string, changedAt: Date }[]
  items?: { productCodeSnapshot: string, productNameSnapshot: string, quantity: Prisma.Decimal, observations: string | null }[]
}): SalesOrderListItem {
  return {
    id: order.id,
    folio: order.folio,
    number: orderNumber(order.folio),
    status: {
      key: order.status.key,
      label: order.status.label,
      color: order.status.color,
      sortOrder: order.status.sortOrder,
      isTerminal: order.status.isTerminal
    },
    customer: {
      id: order.customerId,
      name: orderCustomerDisplayName(order.customerNameSnapshot),
      rfc: order.customerRfcSnapshot
    },
    orderDate: dateOnly(order.orderDate) || '',
    promisedDate: dateOnly(order.promisedDate),
    repartidorName: order.repartidorNombreSnapshot,
    deliveredAt: order.statusHistory
      ?.filter(entry => entry.toStatusKey === 'entregado')
      .reduce<Date | null>((latest, entry) => !latest || entry.changedAt > latest ? entry.changedAt : latest, null)
      ?.toISOString() ?? null,
    total: number(order.total),
    ...(order.payments ? { balance: orderPaymentTotals(number(order.total), order.payments.map(payment => ({ amount: number(payment.amount) }))).balance } : {}),
    itemCount: order._count.items,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    tags: order.tags,
    cvrServiceOrder: cvrServiceOrderSummary(order, role),
    invoiceCreated: order.siigoInvoice?.status === 'created',
    siigoInvoiceName: order.siigoInvoice?.status === 'created' ? order.siigoInvoice.siigoInvoiceName ?? null : null,
    siigoInvoiceId: order.siigoInvoice?.status === 'created' ? order.siigoInvoice.siigoInvoiceId ?? null : null,
    ...(order.items
      ? {
          partidas: order.items.map(item => ({
            code: item.productCodeSnapshot,
            name: item.productNameSnapshot,
            quantity: number(item.quantity),
            observations: item.observations,
            isIgualacion: isIgualacionItem(item)
          }))
        }
      : {}),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString()
  }
}

// Phone and address live only in the customer snapshot JSON; the ticket and
// detail views surface them without widening the snapshot columns.
function customerContact(payload: Prisma.JsonValue): { phone: string | null, address: string | null } {
  const customer = payload as Partial<SiigoCustomer> | null
  if (!customer || typeof customer !== 'object') return { phone: null, address: null }

  const phone = customer.phones?.map(entry => entry.number?.trim()).find(Boolean) || null

  const address = customer.address
  const street = [address?.street, address?.exterior_number].filter(Boolean).join(' ')
  const interior = address?.interior_number ? `Int. ${address.interior_number}` : ''
  const colony = address?.colony ? `Col. ${address.colony}` : ''
  const postal = address?.postal_code ? `C.P. ${address.postal_code}` : ''
  const city = [address?.city?.city_name, address?.city?.state_name].filter(Boolean).join(', ')
  const line = [street, interior, colony, postal, city].filter(Boolean).join(', ')

  return { phone, address: line || null }
}

function detail(
  order: OrderDetailRecord,
  role: AppUser['role'],
  creditAudits: OrderTimelineSources['creditAudits'] = []
): SalesOrderDetail {
  // Los pagos del detalle incluyen anulados (para el historial); el saldo no se calcula aquí.
  const base = listItem(role, { ...order, payments: undefined, _count: { items: order.items.length } })

  return {
    ...base,
    customer: {
      ...base.customer,
      ...customerContact(order.customerPayload),
      isInternalOrderCustomer: order.customer.isInternalOrderCustomer
    },
    observations: order.observations,
    remision: order.remision,
    cvrWorkshop: order.customer.cvrWorkshopSlug === 'carroceria' ? 'carroceria' : null,
    cvrServiceOrder: base.cvrServiceOrder && order.cvrServiceOrderId && order.cvrLinkedAt && order.cvrLinkedByEmail
      ? {
          ...base.cvrServiceOrder,
          id: order.cvrServiceOrderId,
          linkedAt: order.cvrLinkedAt.toISOString(),
          linkedByEmail: order.cvrLinkedByEmail
        }
      : null,
    requiresInvoice: order.requiresInvoice,
    isCounterSale: order.repartidor?.esMostrador ?? false,
    invoiceCreated: order.siigoInvoice?.status === 'created',
    tags: order.tags,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    paymentDate: dateOnly(order.paymentDate),
    currencyCode: order.currencyCode,
    subtotal: number(order.subtotal),
    discountType: order.discountType === 'monto' ? 'monto' : 'porcentaje',
    discountValue: number(order.discountValue),
    discountAmount: number(order.discountAmount),
    discountTotal: number(order.discountTotal),
    taxTotal: number(order.taxTotal),
    taxBreakdown: orderTaxBreakdown(order),
    siigoReference: order.siigoReference,
    registeredInSiigoAt: order.registeredInSiigoAt?.toISOString() || null,
    warehouseId: order.warehouseId,
    inventoryManaged: order.inventoryManaged,
    inventoryDispatched: Boolean(order.inventoryMovements?.length),
    inventoryLocked: Boolean(order.inventoryMovements?.length)
      || (order.statusKey === 'en_camino' && Boolean(order.inventoryReservations?.length)),
    version: order.version,
    vendedor: {
      name: order.vendedorNombre,
      email: order.vendedorEmail
    },
    repartidor: order.repartidorId
      ? {
          id: order.repartidorId,
          name: order.repartidorNombreSnapshot ?? '',
          telefono: order.repartidorTelefonoSnapshot
        }
      : null,
    createdBy: {
      name: order.createdByName,
      email: order.createdByEmail,
      role: order.createdByRole
    },
    items: order.items.map(item => ({
      id: item.id,
      position: item.position,
      productId: item.productId,
      code: item.productCodeSnapshot,
      name: item.productNameSnapshot,
      description: item.productDescriptionSnapshot,
      reference: item.productReferenceSnapshot,
      unit: {
        code: item.unitCodeSnapshot,
        name: item.unitNameSnapshot
      },
      quantity: number(item.quantity),
      unitPrice: number(item.unitPrice),
      taxIncluded: item.taxIncluded,
      taxPercentages: taxPercentagesFromPayload(item.taxPayload),
      discountType: item.discountType === 'monto' ? 'monto' : 'porcentaje',
      discountValue: number(item.discountValue),
      discountPercentage: number(item.discountPercentage),
      discountAmount: number(item.discountAmount),
      subtotal: number(item.subtotal),
      taxAmount: number(item.taxAmount),
      total: number(item.total),
      observations: item.observations,
      inventoryRecipe: item.inventoryRecipe == null ? null : inventoryRecipeSchema.parse(item.inventoryRecipe),
      priceHistory: item.priceHistory.map(entry => ({
        id: entry.id.toString(),
        previousPrice: number(entry.previousPrice),
        newPrice: number(entry.newPrice),
        note: entry.note,
        changedBy: {
          name: entry.changedByName,
          email: entry.changedByEmail,
          role: entry.changedByRole
        },
        changedAt: entry.changedAt.toISOString()
      }))
    })),
    statusHistory: order.statusHistory.map(history => ({
      id: history.id.toString(),
      fromStatus: history.fromStatus
        ? { key: history.fromStatus.key, label: history.fromStatus.label }
        : null,
      toStatus: {
        key: history.toStatus.key,
        label: history.toStatus.label
      },
      note: history.note,
      changedBy: {
        name: history.changedByName,
        email: history.changedByEmail,
        role: history.changedByRole
      },
      changedAt: history.changedAt.toISOString()
    })),
    timeline: buildOrderTimeline({
      statusHistory: order.statusHistory,
      items: order.items.map(item => ({ name: item.productNameSnapshot, priceHistory: item.priceHistory })),
      events: order.events,
      payments: order.payments,
      siigoInvoice: order.siigoInvoice,
      creditAudits
    }, role)
  }
}

function assertCounterCustomerSale(customerName: string, repartidor: { esMostrador: boolean } | null) {
  if (isCounterCustomerName(customerName) && !repartidor?.esMostrador) {
    throw createError({
      statusCode: 422,
      statusMessage: 'El cliente MOSTRADOR solo se usa en ventas de mostrador.'
    })
  }
}

export async function createOrder(
  input: CreateOrderInput,
  user: AppUser,
  customer: SiigoCustomer,
  products: Map<string, SiigoProduct>,
  repartidor: {
    id: string
    nombre: string
    telefono: string | null
    esMostrador: boolean
  } | null,
  cvrLink: OrderCvrLink | null = null
) {
  const prisma = usePrisma()
  const lines = input.lines.map((line, index) => {
    const product = products.get(line.productId)
    if (!product || product.active === false || (product.type !== undefined && product.type !== 'Product')) {
      throw createError({
        statusCode: 422,
        statusMessage: `El producto ${line.productId} ya no está disponible en Siigo.`
      })
    }
    return buildLine(product, line, index + 1)
  })
  const currencyCodes = new Set(lines.map(line => line.currencyCode))
  if (currencyCodes.size > 1) {
    throw createError({
      statusCode: 422,
      statusMessage: 'Todos los productos del pedido deben usar la misma moneda.'
    })
  }
  assertLinePricePermission(lines, user)
  const totals = orderTotals(lines, input.discountType, input.discountValue)
  const displayName = siigoCustomerDisplayName(customer)
  assertCounterCustomerSale(displayName, repartidor)
  const statusKey = resolveCreatedOrderStatusKey(
    input.statusKey,
    repartidor?.esMostrador ?? false
  )
  const initialPaymentDate = input.initialPayment
    ? new Date(`${input.initialPayment.date}T00:00:00.000Z`)
    : null
  const paymentDate = input.paymentDate
    ? new Date(`${input.paymentDate}T00:00:00.000Z`)
    : initialPaymentDate

  const status = await prisma.orderStatus.findFirst({
    where: { key: statusKey, isActive: true }
  })
  if (!status) {
    throw createError({ statusCode: 422, statusMessage: 'El estado seleccionado no está disponible.' })
  }

  // El cliente recién leído de Siigo se guarda antes y fuera de la transacción.
  // Los productos ya vienen del catálogo local: reescribirlos costaba 15 consultas
  // por producto. Solo se completa su línea, que leen los reportes.
  await upsertSiigoCustomer(prisma, customer)
  await fillProductAccountGroups(prisma, [...products.keys()])

  const createdOrderId = await inventoryRequest({ requestId: input.requestId ?? input.initialPayment?.requestId ?? randomUUID(), command: input }, user, async (tx) => {
    const customerSettings = await tx.siigoCustomer.findUniqueOrThrow({
      where: { id: customer.id },
      select: { requiresInvoice: true, cvrWorkshopSlug: true }
    })
    const settings = await inventorySettings(tx)
    const warehouseId = await orderWarehouseForSave(tx, user.role, input.warehouseId)
    const recipes = await captureInventoryRecipes(tx, input.lines.map(l => l.productId))
    const order = await tx.salesOrder.create({
      data: {
        warehouseId: warehouseId ?? null,
        inventoryManaged: Boolean(settings.enabledAt),
        statusKey: status.key,
        customerId: customer.id,
        customerNameSnapshot: displayName,
        customerRfcSnapshot: customer.rfc_id || customer.identification || null,
        customerPayload: siigoJson(customer),
        orderDate: new Date(`${input.orderDate}T00:00:00.000Z`),
        promisedDate: input.promisedDate
          ? new Date(`${input.promisedDate}T00:00:00.000Z`)
          : null,
        observations: input.observations || null,
        remision: input.remision || null,
        // Los pedidos internos de Carrocería no se facturan.
        requiresInvoice: customerSettings.cvrWorkshopSlug !== 'carroceria' && (customerSettings.requiresInvoice || input.requiresInvoice),
        tags: input.tags,
        paymentStatus: input.initialPayment ? 'pago_recibido' : 'pendiente_pago',
        paymentMethod: input.initialPayment?.paymentMethod ?? null,
        paymentDate,
        currencyCode: lines[0]?.currencyCode || 'MXN',
        subtotal: totals.subtotal.toString(),
        discountType: input.discountType,
        discountValue: orderMoney(input.discountValue).toString(),
        discountAmount: totals.discountAmount.toString(),
        discountTotal: totals.discountTotal.toString(),
        taxTotal: totals.taxTotal.toString(),
        total: totals.total.toString(),
        vendedorNombre: user.name,
        vendedorEmail: user.email,
        repartidorId: repartidor?.id ?? null,
        repartidorNombreSnapshot: repartidor?.nombre ?? null,
        repartidorTelefonoSnapshot: repartidor?.telefono ?? null,
        createdByName: user.name,
        createdByEmail: user.email,
        createdByRole: user.role,
        updatedByEmail: user.email,
        // Vínculo validado en CVR antes de la transacción (resolveNewOrderCvrLink).
        ...cvrLink
      }
    })
    await tx.salesOrderItem.createMany({
      data: lines.map(({ currencyCode: _currencyCode, catalogPrice: _catalogPrice, priceNote: _priceNote, priceOverridden: _priceOverridden, ...line }) => ({
        orderId: order.id,
        inventoryRecipe: siigoJson(recipes.get(line.productId)),
        ...line
      }))
    })
    const createdAt = new Date()
    await createLinePriceHistory(tx, order.id, lines, user, createdAt)
    if (input.initialPayment) {
      await tx.salesOrderPayment.create({
        data: {
          requestId: input.initialPayment.requestId,
          orderId: order.id,
          provider: 'local',
          externalStatus: 'not_applicable',
          paymentMethod: input.initialPayment.paymentMethod,
          amount: totals.total.toString(),
          currencyCode: lines[0]?.currencyCode || 'MXN',
          paymentDate: initialPaymentDate!,
          createdByName: user.name,
          createdByEmail: user.email,
          createdByRole: user.role
        }
      })
    }
    await tx.salesOrderStatusHistory.create({
      data: {
        orderId: order.id,
        toStatusKey: status.key,
        note: status.key === 'borrador' ? 'Cotización creada.' : 'Pedido creado.',
        changedByName: user.name,
        changedByEmail: user.email,
        changedByRole: user.role,
        changedAt: createdAt
      }
    })

    await syncOrderInventory(tx, order.id, user)
    return order.id
  })

  return getOrder(String(createdOrderId), user)
}

export async function updateOrder(
  id: string,
  input: UpdateOrderInput,
  user: AppUser,
  customer: SiigoCustomer,
  products: Map<string, SiigoProduct>,
  repartidor: {
    id: string
    nombre: string
    telefono: string | null
    esMostrador: boolean
  } | null
) {
  const prisma = usePrisma()
  const existing = await prisma.salesOrder.findFirst({
    where: {
      id,
      AND: [orderVisibilityFilter(user)]
    },
    select: {
      statusKey: true,
      warehouseId: true,
      customerId: true,
      orderDate: true,
      paymentStatus: true,
      items: { select: { productId: true } }
    }
  })

  if (!existing) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }
  if (existing.statusKey === 'entregado' && user.role !== 'admin') {
    throw createError({
      statusCode: 403,
      statusMessage: 'Solo un administrador puede editar un pedido entregado.'
    })
  }
  if (input.customerId !== existing.customerId) {
    assertCanOrderForCustomer(await prisma.siigoCustomer.findUnique({
      where: { id: input.customerId },
      select: INTERNAL_CUSTOMER_FLAGS_SELECT
    }), user.role)
  }
  if (existing.statusKey !== 'borrador' && !repartidor) {
    throw createError({
      statusCode: 422,
      statusMessage: 'Selecciona un repartidor para guardar el pedido.'
    })
  }
  if (
    existing.statusKey !== 'borrador'
    && (
      input.customerId !== existing.customerId
      || input.orderDate !== dateOnly(existing.orderDate)
      || input.paymentStatus !== existing.paymentStatus
    )
  ) {
    throw createError({
      statusCode: 422,
      statusMessage: 'El cliente, la fecha del pedido y el estado de pago no se pueden modificar.'
    })
  }

  const lines = input.lines.map((line, index) => {
    const product = products.get(line.productId)
    if (!product || ((product.active === false || (product.type !== undefined && product.type !== 'Product')) && !existing.items.some(item => item.productId === product.id))) {
      throw createError({
        statusCode: 422,
        statusMessage: `El producto ${line.productId} ya no está disponible en Siigo.`
      })
    }
    return buildLine(product, line, index + 1)
  })
  const currencyCodes = new Set(lines.map(line => line.currencyCode))
  if (currencyCodes.size > 1) {
    throw createError({
      statusCode: 422,
      statusMessage: 'Todos los productos del pedido deben usar la misma moneda.'
    })
  }

  assertLinePricePermission(lines, user)
  const totals = orderTotals(lines, input.discountType, input.discountValue)
  const displayName = siigoCustomerDisplayName(customer)
  // Solo al cambiar de cliente: un pedido histórico que ya usa MOSTRADOR sigue siendo editable.
  if (input.customerId !== existing.customerId) assertCounterCustomerSale(displayName, repartidor)

  // El cliente recién leído de Siigo se guarda antes y fuera de la transacción.
  // Los productos ya vienen del catálogo local: reescribirlos costaba 15 consultas
  // por producto. Solo se completa su línea, que leen los reportes.
  await upsertSiigoCustomer(prisma, customer)
  await fillProductAccountGroups(prisma, [...products.keys()])

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${id}::uuid FOR UPDATE`
    const before = await tx.salesOrder.findUniqueOrThrow({ where: { id }, select: ORDER_SNAPSHOT_SELECT })
    const customerSettings = await tx.siigoCustomer.findUniqueOrThrow({
      where: { id: customer.id },
      select: { requiresInvoice: true, cvrWorkshopSlug: true }
    })
    await inventorySettings(tx)
    // `existing` se leyó antes de la transacción; el control de versión de abajo rechaza un cambio concurrente.
    const warehouseId = await orderWarehouseForSave(tx, user.role, input.warehouseId, existing.warehouseId ?? null)
    await assertOrderInventoryEditable(tx, id, input.lines, warehouseId)
    const previousItems = await tx.salesOrderItem.findMany({ where: { orderId: id }, select: { productId: true, inventoryRecipe: true } })
    const recipes = await captureInventoryRecipes(tx, input.lines.map(l => l.productId), previousItems)
    const result = await tx.salesOrder.updateMany({
      where: {
        id,
        version: input.version,
        ...(user.role !== 'admin' ? { statusKey: { not: 'entregado' } } : {})
      },
      data: {
        ...(warehouseId !== undefined ? { warehouseId } : {}),
        customerId: customer.id,
        customerNameSnapshot: displayName,
        customerRfcSnapshot: customer.rfc_id || customer.identification || null,
        customerPayload: siigoJson(customer),
        orderDate: new Date(`${input.orderDate}T00:00:00.000Z`),
        promisedDate: input.promisedDate
          ? new Date(`${input.promisedDate}T00:00:00.000Z`)
          : null,
        observations: input.observations || null,
        // Los pedidos internos de Carrocería no se facturan.
        requiresInvoice: customerSettings.cvrWorkshopSlug !== 'carroceria' && (customerSettings.requiresInvoice || input.requiresInvoice),
        tags: input.tags,
        paymentStatus: input.paymentStatus,
        paymentMethod: input.paymentMethod || null,
        paymentDate: input.paymentDate
          ? new Date(`${input.paymentDate}T00:00:00.000Z`)
          : null,
        repartidorId: repartidor?.id ?? null,
        repartidorNombreSnapshot: repartidor?.nombre ?? null,
        repartidorTelefonoSnapshot: repartidor?.telefono ?? null,
        currencyCode: lines[0]?.currencyCode || 'MXN',
        subtotal: totals.subtotal.toString(),
        discountType: input.discountType,
        discountValue: orderMoney(input.discountValue).toString(),
        discountAmount: totals.discountAmount.toString(),
        discountTotal: totals.discountTotal.toString(),
        taxTotal: totals.taxTotal.toString(),
        total: totals.total.toString(),
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras lo editabas o ya fue entregado. Recarga e intenta de nuevo.'
      })
    }

    await tx.salesOrderItem.deleteMany({ where: { orderId: id } })
    await tx.salesOrderItem.createMany({
      data: lines.map(({ currencyCode: _currencyCode, catalogPrice: _catalogPrice, priceNote: _priceNote, priceOverridden: _priceOverridden, ...line }) => ({
        orderId: id,
        inventoryRecipe: siigoJson(recipes.get(line.productId)),
        ...line
      }))
    })
    await syncOrderInventory(tx, id, user)
    const editedAt = new Date()
    await createLinePriceHistory(tx, id, lines, user, editedAt)
    const after = await tx.salesOrder.findUniqueOrThrow({ where: { id }, select: ORDER_SNAPSHOT_SELECT })
    const warehouseNames = await orderWarehouseNames(tx, [before.warehouseId, after.warehouseId])
    await recordOrderEvent(tx, id, user, {
      type: 'pedido_editado',
      summary: existing.statusKey === 'borrador' ? 'Cotización actualizada' : 'Pedido actualizado',
      changes: diffOrderSnapshots(orderSnapshot(before, warehouseNames), orderSnapshot(after, warehouseNames)),
      at: editedAt
    })
  }, ORDER_WRITE_TRANSACTION_OPTIONS)

  return getOrder(id, user)
}

const ORDER_SNAPSHOT_SELECT = {
  customerNameSnapshot: true,
  orderDate: true,
  promisedDate: true,
  observations: true,
  requiresInvoice: true,
  tags: true,
  paymentMethod: true,
  repartidorNombreSnapshot: true,
  warehouseId: true,
  discountType: true,
  discountValue: true,
  total: true,
  items: {
    orderBy: { position: 'asc' },
    select: {
      productId: true,
      productNameSnapshot: true,
      quantity: true,
      unitPrice: true,
      discountType: true,
      discountValue: true,
      observations: true
    }
  }
} satisfies Prisma.SalesOrderSelect

type OrderSnapshotRecord = Prisma.SalesOrderGetPayload<{ select: typeof ORDER_SNAPSHOT_SELECT }>

async function orderWarehouseNames(tx: Prisma.TransactionClient, ids: Array<string | null>) {
  const unique = [...new Set(ids.filter((id): id is string => !!id))]
  if (!unique.length) return new Map<string, string>()
  const warehouses = await tx.inventoryWarehouse.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } })
  return new Map(warehouses.map(warehouse => [warehouse.id, warehouse.name]))
}

function orderSnapshot(order: OrderSnapshotRecord, warehouseNames: Map<string, string>): OrderSnapshot {
  return {
    customerName: orderCustomerDisplayName(order.customerNameSnapshot),
    orderDate: order.orderDate,
    promisedDate: order.promisedDate,
    observations: order.observations,
    requiresInvoice: order.requiresInvoice,
    tags: order.tags,
    paymentMethod: paymentMethodDisplayLabel(order.paymentMethod) ?? order.paymentMethod,
    repartidorName: order.repartidorNombreSnapshot,
    warehouseName: order.warehouseId ? warehouseNames.get(order.warehouseId) ?? null : null,
    discountType: order.discountType,
    discountValue: order.discountValue.toString(),
    total: order.total.toString(),
    lines: order.items.map(item => ({
      productId: item.productId,
      name: item.productNameSnapshot,
      quantity: item.quantity.toString(),
      unitPrice: item.unitPrice.toString(),
      discountType: item.discountType,
      discountValue: item.discountValue.toString(),
      observations: item.observations
    }))
  }
}

/** Filtro de visibilidad por rol; lo reutilizan módulos que actualizan pedidos. */
export function orderVisibilityWhere(user: AppUser) {
  return orderVisibilityFilter(user)
}

export async function getOrder(id: string, user: AppUser) {
  // El crédito del historial se consulta en paralelo; si el pedido no es visible, se descarta.
  const [order, creditAudits] = await Promise.all([
    usePrisma().salesOrder.findFirst({
      where: {
        id,
        AND: [orderVisibilityFilter(user)]
      },
      include: orderDetailInclude
    }),
    canViewOrderFinancialHistory(user.role)
      ? usePrisma().auditEvent.findMany({
          where: { entityType: 'sales_order_credit', sourceType: 'sales_order', sourceId: id },
          orderBy: { createdAt: 'asc' },
          select: { id: true, action: true, actorEmail: true, actorRole: true, createdAt: true, snapshot: true, changes: true }
        })
      : Promise.resolve([])
  ])

  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }

  const result = detail(order, user.role, creditAudits)
  await fillOrderRecipeUnits(usePrisma(), result.items)
  return result
}

export async function listOrders(options: {
  page: number
  pageSize: number
  search?: string
  statusKey?: string
  paymentStatus?: string
  paymentMethod?: string
  hideCancelled?: boolean
  hideQuotes?: boolean
  dateFrom?: string
  dateTo?: string
  customerId?: string
  igualacion?: boolean
  internalCustomers?: boolean
  view?: 'cotizacion' | 'mostrador' | 'vendedor' | 'pendiente_pago' | 'entregado' | 'facturacion' | 'cancelado'
}, user: AppUser) {
  const prisma = usePrisma()
  const isIgualacionesView = options.igualacion || user.role === 'igualaciones'
  const folioMatch = options.search?.toUpperCase().match(/^(?:PED-?)?0*(\d+)$/)
  const folio = folioMatch?.[1] ? Number(folioMatch[1]) : null
  const statusFilter: Prisma.SalesOrderWhereInput = options.statusKey
    ? {
        statusKey: isIgualacionesView
          ? { in: IGUALACION_STATUS_KEYS.filter(key => key === options.statusKey) }
          : options.statusKey
      }
    : {}
  const paymentStatusFilter: Prisma.SalesOrderWhereInput = options.paymentStatus
    ? { paymentStatus: options.paymentStatus, statusKey: { notIn: ['borrador', 'cancelado'] } }
    : {}
  const paymentMethodFilter: Prisma.SalesOrderWhereInput = options.paymentMethod
    ? { paymentMethod: options.paymentMethod }
    : {}
  const excludedStatusKeys = [
    ...(options.hideCancelled ? ['cancelado'] : []),
    ...(options.hideQuotes ? ['borrador'] : [])
  ]
  const visibilityStatusFilter: Prisma.SalesOrderWhereInput = !options.statusKey && excludedStatusKeys.length
    ? { statusKey: { notIn: excludedStatusKeys } }
    : {}
  const dateFilter: Prisma.SalesOrderWhereInput = options.dateFrom || options.dateTo
    ? {
        orderDate: {
          ...(options.dateFrom ? { gte: new Date(`${options.dateFrom}T00:00:00.000Z`) } : {}),
          ...(options.dateTo
            ? { lt: new Date(new Date(`${options.dateTo}T00:00:00.000Z`).getTime() + 86_400_000) }
            : {})
        }
      }
    : {}
  const customerFilter: Prisma.SalesOrderWhereInput = options.customerId
    ? { customerId: options.customerId }
    : {}
  const internalCustomerFilter: Prisma.SalesOrderWhereInput = options.internalCustomers
    ? { customer: { isInternalOrderCustomer: true } }
    : {}
  const counterCustomerFilter: Prisma.SalesOrderWhereInput = {
    OR: [
      { customerNameSnapshot: { equals: 'MOSTRADOR .', mode: 'insensitive' } },
      { customerNameSnapshot: { equals: 'MOSTRADOR', mode: 'insensitive' } }
    ]
  }
  const viewFilter: Prisma.SalesOrderWhereInput = (() => {
    switch (options.view) {
      case 'cotizacion':
        return { statusKey: 'borrador' }
      case 'mostrador':
        return counterCustomerFilter
      case 'vendedor':
        return {
          NOT: counterCustomerFilter,
          customer: { isInternalOrderCustomer: false }
        }
      case 'pendiente_pago':
        return { paymentStatus: { in: ['pendiente_pago', 'abonado'] }, statusKey: { notIn: ['borrador', 'cancelado'] } }
      case 'entregado':
        return { statusKey: 'entregado' }
      case 'facturacion':
        return { requiresInvoice: true }
      case 'cancelado':
        return { statusKey: 'cancelado' }
      default:
        return {}
    }
  })()
  const searchFilter: Prisma.SalesOrderWhereInput = options.search
    ? {
        OR: [{
          customerNameSnapshot: { contains: options.search, mode: 'insensitive' }
        }, {
          customerRfcSnapshot: { contains: options.search, mode: 'insensitive' }
        }, {
          observations: { contains: options.search, mode: 'insensitive' }
        }, {
          remision: { contains: options.search, mode: 'insensitive' }
        }, {
          vendedorNombre: { contains: options.search, mode: 'insensitive' }
        }, {
          vendedorEmail: { contains: options.search, mode: 'insensitive' }
        }, {
          repartidorNombreSnapshot: { contains: options.search, mode: 'insensitive' }
        }, ...(canViewInternalOrders(user.role)
          ? [{
              cvrServiceOrderFolio: { contains: options.search, mode: 'insensitive' as const }
            }, {
              cvrVehicleUnit: { contains: options.search, mode: 'insensitive' as const }
            }, {
              cvrCustomerName: { contains: options.search, mode: 'insensitive' as const }
            }]
          : []), ...(folio && Number.isSafeInteger(folio) ? [{ folio }] : [])]
      }
    : {}
  const where: Prisma.SalesOrderWhereInput = {
    AND: [
      statusFilter,
      visibilityStatusFilter,
      paymentStatusFilter,
      paymentMethodFilter,
      dateFilter,
      customerFilter,
      internalCustomerFilter,
      viewFilter,
      orderVisibilityFilter(user),
      ...(isIgualacionesView ? [igualacionFilter] : []),
      searchFilter
    ]
  }
  const [orders, totalResults, totalAmount] = await Promise.all([
    prisma.salesOrder.findMany({
      where,
      include: {
        status: true,
        siigoInvoice: { select: { status: true, siigoInvoiceName: true, siigoInvoiceId: true } },
        ...(options.view === 'entregado'
          ? {
              statusHistory: {
                where: { toStatusKey: 'entregado' },
                orderBy: { changedAt: 'desc' as const },
                take: 1,
                select: { toStatusKey: true, changedAt: true }
              }
            }
          : {}),
        ...(options.view === 'pendiente_pago' ? { payments: { where: ACTIVE_ORDER_PAYMENT, select: { amount: true } } } : {}),
        _count: { select: { items: true } },
        ...(isIgualacionesView || options.internalCustomers
          ? {
              items: {
                select: { productCodeSnapshot: true, productNameSnapshot: true, quantity: true, observations: true },
                orderBy: { position: 'asc' as const }
              }
            }
          : {})
      },
      orderBy: [{ orderDate: 'desc' }, { folio: 'desc' }],
      skip: (options.page - 1) * options.pageSize,
      take: options.pageSize
    }),
    prisma.salesOrder.count({ where }),
    prisma.salesOrder.aggregate({
      where,
      _sum: { total: true }
    })
  ] as const)

  return {
    results: orders.map(order => listItem(user.role, order)),
    filteredTotal: number(totalAmount._sum.total ?? 0),
    pagination: {
      page: options.page,
      pageSize: options.pageSize,
      totalResults,
      totalPages: Math.ceil(totalResults / options.pageSize)
    }
  }
}

export async function updateOrderStatus(
  id: string,
  input: UpdateOrderStatusInput,
  user: AppUser
) {
  const prisma = usePrisma()
  assertStatusPermission(user, input.statusKey)

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${id}::uuid FOR UPDATE`
    const order = await tx.salesOrder.findFirst({
      where: {
        id,
        AND: [orderVisibilityFilter(user)]
      },
      select: {
        statusKey: true,
        version: true,
        repartidorId: true,
        total: true,
        cvrServiceOrderId: true,
        customer: { select: INTERNAL_CUSTOMER_FLAGS_SELECT },
        credit: { select: { id: true } }
      }
    })
    const status = await tx.orderStatus.findFirst({
      where: { key: input.statusKey, isActive: true }
    })

    if (!order) {
      throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
    }
    if (order.statusKey === 'entregado' && user.role !== 'admin') {
      throw createError({
        statusCode: 403,
        statusMessage: 'Solo un administrador puede cambiar el estado de un pedido entregado.'
      })
    }
    if (!status) {
      throw createError({ statusCode: 422, statusMessage: 'El estado seleccionado no está disponible.' })
    }
    if (order.version !== input.version) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.'
      })
    }
    if (STATUS_KEYS_REQUIRING_REPARTIDOR.includes(status.key) && !order.repartidorId) {
      throw createError({
        statusCode: 422,
        statusMessage: 'Asigna un repartidor antes de confirmar el pedido.'
      })
    }
    if (order.statusKey === status.key) return
    // Un pedido a crédito con saldo no se cancela: se cobra o se ajustan sus partidas (CVR-08.1).
    if (status.key === 'cancelado' && order.credit
      && orderMoney(order.total.toString()).minus(await activeOrderPaidTotal(tx, id)).gt(0)) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Este pedido tiene crédito y saldo pendiente. Regístralo como cobrado o ajusta sus partidas antes de cancelarlo.'
      })
    }
    // Convertir una cotización o reabrir un pedido cancelado equivale a crear el pedido:
    // mismas reglas de cliente interno y de orden de trabajo que el alta.
    if (['borrador', 'cancelado'].includes(order.statusKey) && !['borrador', 'cancelado'].includes(status.key)) {
      assertCanOrderForCustomer(order.customer, user.role)
      if (isBodyShopCustomer(order.customer) && !order.cvrServiceOrderId) {
        throw createError({ statusCode: 422, statusMessage: 'Liga la orden de trabajo de CVR antes de activar el pedido de Carrocería.' })
      }
    }
    if (order.statusKey === 'borrador' && !['borrador', 'cancelado'].includes(status.key)) {
      const historicalLines = await tx.salesOrderItem.findMany({ where: { orderId: id }, select: { product: { select: { type: true, availableForSale: true } } } })
      if (historicalLines.some(i => !i.product.availableForSale)) throw createError({ statusCode: 422, statusMessage: 'Reemplaza los productos no disponibles para venta directa antes de convertir la cotización en venta.' })
      if (historicalLines.some(i => i.product.type !== null && i.product.type !== 'Product')) throw createError({ statusCode: 422, statusMessage: 'Reemplaza los combos y servicios históricos por productos antes de convertir la cotización en venta.' })
    }

    const result = await tx.salesOrder.updateMany({
      where: { id, version: input.version },
      data: {
        statusKey: status.key,
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
      })
    }

    await syncOrderInventory(tx, id, user, order.statusKey)
    await tx.salesOrderStatusHistory.create({
      data: {
        orderId: id,
        fromStatusKey: order.statusKey,
        toStatusKey: status.key,
        note: input.note || null,
        changedByName: user.name,
        changedByEmail: user.email,
        changedByRole: user.role
      }
    })
  }, ORDER_WRITE_TRANSACTION_OPTIONS)

  return getOrder(id, user)
}

export async function updateOrderRemision(
  id: string,
  input: UpdateOrderRemisionInput,
  user: AppUser
) {
  const prisma = usePrisma()

  if (!canEditOrderRemision(user.role)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para modificar la remisión.'
    })
  }

  const order = await prisma.salesOrder.findFirst({
    where: {
      id,
      AND: [orderVisibilityFilter(user)]
    },
    select: { version: true, remision: true }
  })

  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }
  if (order.version !== input.version) {
    throw createError({
      statusCode: 409,
      statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.'
    })
  }

  const remision = input.remision || null
  await prisma.$transaction(async (tx) => {
    const result = await tx.salesOrder.updateMany({
      where: { id, version: input.version },
      data: {
        remision,
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
      })
    }
    if (eventText(order.remision) !== eventText(remision)) {
      await recordOrderEvent(tx, id, user, {
        type: 'remision',
        summary: remision ? 'Remisión actualizada' : 'Remisión eliminada',
        changes: [{ label: 'Remisión', before: eventText(order.remision), after: eventText(remision) }]
      })
    }
  })

  return getOrder(id, user)
}

export async function updateOrderRepartidor(
  id: string,
  input: UpdateOrderRepartidorInput,
  user: AppUser
) {
  const prisma = usePrisma()

  if (!canManageOrderLogistics(user.role)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para reasignar el repartidor.'
    })
  }

  const [order, repartidor] = await Promise.all([
    prisma.salesOrder.findFirst({
      where: {
        id,
        AND: [orderVisibilityFilter(user)]
      },
      select: { version: true, statusKey: true, repartidorId: true, repartidorNombreSnapshot: true }
    }),
    prisma.repartidor.findUnique({ where: { id: input.repartidorId } })
  ])

  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }
  if (order.statusKey === 'entregado') {
    throw createError({
      statusCode: 409,
      statusMessage: 'No se puede cambiar el repartidor de un pedido entregado.'
    })
  }
  if (!repartidor) {
    throw createError({ statusCode: 422, statusMessage: 'El repartidor seleccionado no está disponible.' })
  }
  if (order.version !== input.version) {
    throw createError({
      statusCode: 409,
      statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.'
    })
  }

  await prisma.$transaction(async (tx) => {
    const result = await tx.salesOrder.updateMany({
      where: { id, version: input.version, statusKey: { not: 'entregado' } },
      data: {
        repartidorId: repartidor.id,
        repartidorNombreSnapshot: repartidor.nombre,
        repartidorTelefonoSnapshot: repartidor.telefono,
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
      })
    }
    if (order.repartidorId !== repartidor.id) {
      await recordOrderEvent(tx, id, user, {
        type: 'repartidor',
        summary: order.repartidorId ? 'Repartidor reasignado' : 'Repartidor asignado',
        changes: [{ label: 'Repartidor', before: order.repartidorNombreSnapshot, after: repartidor.nombre }]
      })
    }
  })

  return getOrder(id, user)
}

export async function requireOrderInvoice(
  id: string,
  input: RequireOrderInvoiceInput,
  user: AppUser
) {
  const prisma = usePrisma()

  if (!canManageOrderLogistics(user.role)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para solicitar la factura del pedido.'
    })
  }

  const order = await prisma.salesOrder.findFirst({
    where: {
      id,
      AND: [orderVisibilityFilter(user)]
    },
    select: { version: true, requiresInvoice: true, statusKey: true, customer: { select: { cvrWorkshopSlug: true } } }
  })

  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }
  if (order.statusKey === 'borrador') {
    throw createError({
      statusCode: 422,
      statusMessage: 'Convierte la cotización en pedido antes de solicitar la factura.'
    })
  }
  if (order.customer.cvrWorkshopSlug === 'carroceria') {
    throw createError({
      statusCode: 422,
      statusMessage: 'Los pedidos internos de Carrocería no se facturan.'
    })
  }
  if (order.version !== input.version) {
    throw createError({
      statusCode: 409,
      statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.'
    })
  }
  if (order.requiresInvoice) return getOrder(id, user)

  await prisma.$transaction(async (tx) => {
    const result = await tx.salesOrder.updateMany({
      where: { id, version: input.version, requiresInvoice: false },
      data: {
        requiresInvoice: true,
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
      })
    }
    await recordOrderEvent(tx, id, user, {
      type: 'requiere_factura',
      summary: 'Factura solicitada para el pedido',
      changes: [{ label: 'Requiere factura', before: 'No', after: 'Sí' }]
    })
  })

  return getOrder(id, user)
}

export async function updateOrderTags(
  id: string,
  input: UpdateOrderTagsInput,
  user: AppUser
) {
  const prisma = usePrisma()

  if (!canManageOrderLogistics(user.role)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para modificar las etiquetas.'
    })
  }

  const order = await prisma.salesOrder.findFirst({
    where: {
      id,
      AND: [orderVisibilityFilter(user)]
    },
    select: { version: true, tags: true }
  })

  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }
  if (order.version !== input.version) {
    throw createError({
      statusCode: 409,
      statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.'
    })
  }

  await prisma.$transaction(async (tx) => {
    const result = await tx.salesOrder.updateMany({
      where: { id, version: input.version },
      data: {
        tags: input.tags,
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
      })
    }
    const before = eventList(order.tags)
    const after = eventList(input.tags)
    if (before !== after) {
      await recordOrderEvent(tx, id, user, {
        type: 'etiquetas',
        summary: 'Etiquetas actualizadas',
        changes: [{ label: 'Etiquetas', before, after }]
      })
    }
  })

  return getOrder(id, user)
}

export async function deleteOrderItem(
  orderId: string,
  itemId: string,
  input: DeleteOrderItemInput,
  user: AppUser
) {
  if (user.role !== 'admin') {
    throw createError({ statusCode: 403, statusMessage: 'Solo un administrador puede eliminar partidas.' })
  }

  return usePrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${orderId}::uuid FOR UPDATE`
    const order = await tx.salesOrder.findFirst({
      where: { id: orderId, AND: [orderVisibilityFilter(user)] },
      include: { items: true, siigoInvoice: true }
    })
    if (!order) {
      throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
    }
    if (['en_camino', 'entregado'].includes(order.statusKey)) {
      throw createError({
        statusCode: 409,
        statusMessage: 'No se pueden eliminar partidas de un pedido en camino o entregado.'
      })
    }
    if (order.siigoInvoice && order.siigoInvoice.status !== 'failed') {
      throw createError({
        statusCode: 409,
        statusMessage: 'No se pueden eliminar partidas de un pedido facturado o con una solicitud de factura en proceso.'
      })
    }
    if (order.version !== input.version) {
      throw createError({ statusCode: 409, statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.' })
    }
    if (!order.items.some(item => item.id === itemId)) {
      throw createError({ statusCode: 404, statusMessage: 'No se encontró la partida.' })
    }
    if (order.items.length <= 1) {
      throw createError({ statusCode: 409, statusMessage: 'El pedido debe conservar al menos una partida.' })
    }

    const remaining = order.items.filter(item => item.id !== itemId)
    const totals = orderTotals(remaining.map(item => ({
      subtotal: item.subtotal.toString(),
      discountAmount: item.discountAmount.toString(),
      taxAmount: item.taxAmount.toString(),
      total: item.total.toString()
    })), order.discountType, order.discountValue.toString())
    const paidTotal = await activeOrderPaidTotal(tx, orderId)
    const result = await tx.salesOrder.updateMany({
      where: {
        id: orderId,
        version: input.version,
        statusKey: { notIn: ['en_camino', 'entregado'] },
        OR: [{ siigoInvoice: null }, { siigoInvoice: { status: 'failed' } }]
      },
      data: {
        subtotal: totals.subtotal.toString(),
        discountAmount: totals.discountAmount.toString(),
        discountTotal: totals.discountTotal.toString(),
        taxTotal: totals.taxTotal.toString(),
        total: totals.total.toString(),
        paymentStatus: paymentStatus(paidTotal, totals.total.toNumber()),
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({ statusCode: 409, statusMessage: 'El pedido cambió o fue facturado mientras se actualizaba. Recarga e intenta de nuevo.' })
    }
    await tx.salesOrderItem.delete({ where: { id: itemId } })
    const deleted = order.items.find(item => item.id === itemId)!
    await recordOrderEvent(tx, orderId, user, {
      type: 'partida_eliminada',
      summary: `Partida eliminada · ${deleted.productNameSnapshot}`,
      changes: [
        { label: 'Partida', before: `${deleted.productNameSnapshot} × ${eventQuantity(deleted.quantity.toString())}`, after: null },
        { label: 'Total', before: eventMoney(order.total.toString()), after: eventMoney(totals.total.toString()) }
      ]
    })

    await inventorySettings(tx)
    const dispatch = await tx.inventoryMovement.findUnique({ where: { originKey: `order:${orderId}:dispatch` } })
    // Las salidas ya registradas se conservan; la devolución física se captura por separado.
    if (!dispatch) await syncOrderInventory(tx, orderId, user)

    return { id: itemId }
  }, ORDER_WRITE_TRANSACTION_OPTIONS)
}

export async function updateOrderItemPrice(
  orderId: string,
  itemId: string,
  input: UpdateOrderItemPriceInput,
  user: AppUser
) {
  const prisma = usePrisma()

  if (user.role !== 'admin') {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para modificar el precio de esta partida.'
    })
  }

  const order = await prisma.salesOrder.findFirst({
    where: {
      id: orderId,
      AND: [orderVisibilityFilter(user)]
    },
    select: { statusKey: true, version: true, discountType: true, discountValue: true }
  })
  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }
  // Cotizaciones (borrador) se editan completas desde el editor, que vuelve a
  // consultar Siigo y recrea las partidas: un ajuste puntual aquí se perdería
  // en el siguiente guardado sin dejar rastro.
  if (order.statusKey === 'borrador') {
    throw createError({
      statusCode: 409,
      statusMessage: 'Edita el precio desde la cotización mientras sigue siendo un borrador.'
    })
  }
  if (order.version !== input.version) {
    throw createError({
      statusCode: 409,
      statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.'
    })
  }

  const item = await prisma.salesOrderItem.findFirst({ where: { id: itemId, orderId } })
  if (!item) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró la partida.' })
  }

  const previousPrice = money(item.unitPrice)
  const newPrice = orderMoney(input.unitPrice)
  if (previousPrice.equals(newPrice)) {
    throw createError({
      statusCode: 422,
      statusMessage: 'El precio nuevo debe ser diferente al actual.'
    })
  }

  const quantity = money(item.quantity)
  const taxPercentage = taxPercentagesFromPayload(item.taxPayload)
  const { subtotal, discountAmount, taxAmount, total } = lineAmounts(
    quantity,
    newPrice,
    taxPercentage,
    item.taxIncluded,
    item.discountType,
    item.discountValue
  )

  await prisma.$transaction(async (tx) => {
    const changedAt = new Date()
    const { total: previousTotal } = await tx.salesOrder.findUniqueOrThrow({ where: { id: orderId }, select: { total: true } })
    await tx.salesOrderItem.update({
      where: { id: itemId },
      data: {
        unitPrice: newPrice.toString(),
        subtotal: subtotal.toString(),
        discountAmount: discountAmount.toString(),
        taxAmount: taxAmount.toString(),
        total: total.toString()
      }
    })
    await tx.salesOrderItemPriceHistory.create({
      data: {
        orderItemId: itemId,
        orderId,
        previousPrice: previousPrice.toString(),
        newPrice: newPrice.toString(),
        note: input.note || null,
        changedByName: user.name,
        changedByEmail: user.email,
        changedByRole: user.role,
        changedAt
      }
    })

    const items = await tx.salesOrderItem.findMany({ where: { orderId } })
    const totals = orderTotals(items.map(current => ({
      subtotal: current.subtotal.toString(),
      discountAmount: current.discountAmount.toString(),
      taxAmount: current.taxAmount.toString(),
      total: current.total.toString()
    })), order.discountType, order.discountValue.toString())

    const result = await tx.salesOrder.updateMany({
      where: { id: orderId, version: input.version },
      data: {
        subtotal: totals.subtotal.toString(),
        discountAmount: totals.discountAmount.toString(),
        discountTotal: totals.discountTotal.toString(),
        taxTotal: totals.taxTotal.toString(),
        total: totals.total.toString(),
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
      })
    }
    await recordOrderEvent(tx, orderId, user, {
      type: 'partida_precio',
      summary: `Precio modificado · ${item.productNameSnapshot}`,
      note: input.note,
      changes: [
        { label: 'Precio unitario', before: eventMoney(previousPrice), after: eventMoney(newPrice) },
        { label: 'Total del pedido', before: eventMoney(previousTotal.toString()), after: eventMoney(totals.total) }
      ],
      at: changedAt
    })
  })

  return getOrder(orderId, user)
}

export async function updateOrderItemQuantity(
  orderId: string,
  itemId: string,
  input: UpdateOrderItemQuantityInput,
  user: AppUser
) {
  const prisma = usePrisma()

  if (user.role !== 'admin') {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para modificar la cantidad de esta partida.'
    })
  }

  const order = await prisma.salesOrder.findFirst({
    where: {
      id: orderId,
      AND: [orderVisibilityFilter(user)]
    },
    select: { statusKey: true, version: true, discountType: true, discountValue: true }
  })
  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }
  if (order.statusKey === 'borrador') {
    throw createError({
      statusCode: 409,
      statusMessage: 'Edita la cantidad desde la cotización mientras sigue siendo un borrador.'
    })
  }
  if (order.version !== input.version) {
    throw createError({
      statusCode: 409,
      statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.'
    })
  }

  const item = await prisma.salesOrderItem.findFirst({ where: { id: itemId, orderId } })
  if (!item) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró la partida.' })
  }

  const previousQuantity = money(item.quantity)
  const newQuantity = money(input.quantity)
  if (previousQuantity.equals(newQuantity)) {
    throw createError({
      statusCode: 422,
      statusMessage: 'La cantidad nueva debe ser diferente a la actual.'
    })
  }

  const unitPrice = money(item.unitPrice)
  const taxPercentage = taxPercentagesFromPayload(item.taxPayload)
  const { subtotal, discountAmount, taxAmount, total } = lineAmounts(
    newQuantity,
    unitPrice,
    taxPercentage,
    item.taxIncluded,
    item.discountType,
    item.discountValue
  )

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${orderId}::uuid FOR UPDATE`
    const { total: previousTotal } = await tx.salesOrder.findUniqueOrThrow({ where: { id: orderId }, select: { total: true } })
    await inventorySettings(tx)
    const currentItems = await tx.salesOrderItem.findMany({ where: { orderId } })
    await assertOrderInventoryEditable(tx, orderId, currentItems.map(i => ({ productId: i.productId, quantity: i.id === itemId ? newQuantity.toString() : i.quantity.toString() })))
    await tx.salesOrderItem.update({
      where: { id: itemId },
      data: {
        quantity: newQuantity.toString(),
        subtotal: subtotal.toString(),
        discountAmount: discountAmount.toString(),
        taxAmount: taxAmount.toString(),
        total: total.toString()
      }
    })

    const items = await tx.salesOrderItem.findMany({ where: { orderId } })
    const totals = orderTotals(items.map(current => ({
      subtotal: current.subtotal.toString(),
      discountAmount: current.discountAmount.toString(),
      taxAmount: current.taxAmount.toString(),
      total: current.total.toString()
    })), order.discountType, order.discountValue.toString())

    const result = await tx.salesOrder.updateMany({
      where: { id: orderId, version: input.version },
      data: {
        subtotal: totals.subtotal.toString(),
        discountAmount: totals.discountAmount.toString(),
        discountTotal: totals.discountTotal.toString(),
        taxTotal: totals.taxTotal.toString(),
        total: totals.total.toString(),
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
      })
    }
    await syncOrderInventory(tx, orderId, user)
    await recordOrderEvent(tx, orderId, user, {
      type: 'partida_cantidad',
      summary: `Cantidad modificada · ${item.productNameSnapshot}`,
      changes: [
        { label: 'Cantidad', before: eventQuantity(previousQuantity), after: eventQuantity(newQuantity) },
        { label: 'Total del pedido', before: eventMoney(previousTotal.toString()), after: eventMoney(totals.total) }
      ]
    })
  }, ORDER_WRITE_TRANSACTION_OPTIONS)

  return getOrder(orderId, user)
}

export async function updateOrderItemObservations(
  orderId: string,
  itemId: string,
  input: UpdateOrderItemObservationsInput,
  user: AppUser
) {
  const prisma = usePrisma()

  if (!canManageOrderLogistics(user.role)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para modificar las observaciones de esta partida.'
    })
  }

  const order = await prisma.salesOrder.findFirst({
    where: {
      id: orderId,
      AND: [orderVisibilityFilter(user)]
    },
    select: { statusKey: true, version: true }
  })
  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }
  if (order.statusKey === 'borrador') {
    throw createError({
      statusCode: 409,
      statusMessage: 'Edita las observaciones desde la cotización mientras sigue siendo un borrador.'
    })
  }
  if (order.version !== input.version) {
    throw createError({
      statusCode: 409,
      statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.'
    })
  }

  const item = await prisma.salesOrderItem.findFirst({
    where: { id: itemId, orderId },
    select: { observations: true, productNameSnapshot: true }
  })
  if (!item) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró la partida.' })
  }

  const observations = input.observations || null
  if (item.observations === observations) {
    throw createError({
      statusCode: 422,
      statusMessage: 'Las observaciones nuevas deben ser diferentes a las actuales.'
    })
  }

  await prisma.$transaction(async (tx) => {
    await tx.salesOrderItem.update({
      where: { id: itemId },
      data: { observations }
    })
    await recordOrderEvent(tx, orderId, user, {
      type: 'partida_observaciones',
      summary: `Observaciones de partida · ${item.productNameSnapshot}`,
      changes: [{ label: 'Observaciones', before: eventText(item.observations), after: eventText(observations) }]
    })

    const result = await tx.salesOrder.updateMany({
      where: { id: orderId, version: input.version },
      data: {
        updatedByEmail: user.email,
        version: { increment: 1 }
      }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
      })
    }
  })

  return getOrder(orderId, user)
}

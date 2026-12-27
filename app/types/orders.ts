import type { DateValue } from '@internationalized/date'
import type { CvrWorkshopSlug } from './siigo'

export interface OrderDateRange {
  start: DateValue | undefined
  end: DateValue | undefined
}

export interface Repartidor {
  id: string
  nombre: string
  telefono: string | null
  activo: boolean
  esMostrador: boolean
  deliveredCount: number
}

export interface RepartidorDelivery {
  id: string
  folio: number
  number: string
  customerName: string
  orderDate: string
  total: number
}

export interface RepartidorDetail {
  id: string
  nombre: string
  telefono: string | null
  activo: boolean
  deliveredOrders: RepartidorDelivery[]
}

export type OrderDiscountType = 'porcentaje' | 'monto'
export type OrderSaleType = 'counter' | 'delivery'
/** Trabajo del taller copiado de la OT de CVR al vincularla; vehículo, Unidad y cliente pueden faltar. */
export interface CvrServiceOrderSummary {
  folio: string
  vehicle: string | null
  /** Unidad (alias) del vehículo en CVR; si falta, se identifica por `vehicle` (marca, modelo y año). */
  unit: string | null
  customerName: string | null
}

/** Pedido interno: `cliente` = cliente interno; `carroceria` = taller de Carrocería con orden de trabajo de CVR. */
export type InternalOrderKind = 'cliente' | 'carroceria'

export interface OrderStatus {
  key: string
  label: string
  color: string
  sortOrder: number
  isTerminal: boolean
}

export interface SalesOrderListItem {
  id: string
  folio: number
  number: string
  status: OrderStatus
  customer: {
    id: string
    name: string
    rfc: string | null
  }
  orderDate: string
  promisedDate: string | null
  repartidorName?: string | null
  deliveredAt?: string | null
  total: number
  itemCount: number
  balance?: number
  paymentStatus: string
  paymentMethod: string | null
  tags?: string[]
  /** Pedido interno de Carrocería: OT de CVR y copia del trabajo del taller (null en los demás). */
  cvrServiceOrder?: CvrServiceOrderSummary | null
  invoiceCreated?: boolean
  siigoInvoiceName?: string | null
  siigoInvoiceId?: string | null
  partidas?: { code: string, name: string, quantity: number, observations: string | null, isIgualacion: boolean }[]
  createdAt: string
  updatedAt: string
}

export interface SalesOrderListResponse {
  results: SalesOrderListItem[]
  filteredTotal: number
  pagination: {
    page: number
    pageSize: number
    totalResults: number
    totalPages: number
  }
}

export interface OrderItemPriceHistoryEntry {
  id: string
  previousPrice: number
  newPrice: number
  note: string | null
  changedBy: {
    name: string
    email: string
    role: string
  }
  changedAt: string
}

export interface SalesOrderItem {
  inventoryRecipe?: Array<{ productId: string, quantity: string, code: string, name: string, unit: string | null }> | null
  id: string
  position: number
  productId: string
  code: string
  name: string
  description: string | null
  reference: string | null
  unit: {
    code: string | null
    name: string | null
  }
  quantity: number
  unitPrice: number
  taxIncluded?: boolean
  taxPercentages?: number[]
  discountType: OrderDiscountType
  discountValue: number
  discountPercentage: number
  discountAmount: number
  subtotal: number
  taxAmount: number
  total: number
  observations: string | null
  priceHistory: OrderItemPriceHistoryEntry[]
}

export interface SalesOrderStatusHistoryItem {
  id: string
  fromStatus: Pick<OrderStatus, 'key' | 'label'> | null
  toStatus: Pick<OrderStatus, 'key' | 'label'>
  note: string | null
  changedBy: {
    name: string
    email: string
    role: string
  }
  changedAt: string
}

export type OrderTimelineCategory
  = | 'estado'
    | 'pedido'
    | 'partida'
    | 'logistica'
    | 'pago'
    | 'cobro'
    | 'factura'
    | 'credito'

export interface OrderTimelineChange {
  label: string
  before: string | null
  after: string | null
}

/** Entrada del historial completo del pedido (estados, ediciones, pagos, documentos). */
export interface SalesOrderTimelineItem {
  id: string
  category: OrderTimelineCategory
  title: string
  description: string | null
  changes: OrderTimelineChange[]
  actor: {
    name: string
    email: string
    role: string
  } | null
  at: string
  /** Solo en cambios de estado: claves para calcular el tiempo entre estados. */
  status?: { from: string | null, to: string }
}

export interface SalesOrderDetail extends SalesOrderListItem {
  customer: SalesOrderListItem['customer'] & {
    phone: string | null
    address: string | null
    /** Cliente de pedidos internos (incluye Carrocería): se ocultan datos de venta como el vendedor. */
    isInternalOrderCustomer: boolean
  }
  observations: string | null
  remision: string | null
  /** CVR-21: taller de CVR que representa hoy el cliente del pedido (muestra el selector). */
  cvrWorkshop: CvrWorkshopSlug | null
  /** CVR-21: orden de trabajo de CVR vinculada; se conserva aunque cambie el cliente. */
  cvrServiceOrder: (CvrServiceOrderSummary & {
    id: string
    linkedAt: string
    linkedByEmail: string
  }) | null
  requiresInvoice: boolean
  isCounterSale: boolean
  invoiceCreated: boolean
  tags: string[]
  paymentDate: string | null
  currencyCode: string
  subtotal: number
  discountType: OrderDiscountType
  discountValue: number
  discountAmount: number
  discountTotal: number
  taxTotal: number
  taxBreakdown: Array<{
    name: string
    percentage: number | null
    amount: number
  }>
  siigoReference: string | null
  registeredInSiigoAt: string | null
  warehouseId?: string | null
  inventoryManaged?: boolean
  inventoryDispatched?: boolean
  inventoryLocked?: boolean
  version: number
  vendedor: {
    name: string
    email: string
  }
  repartidor: {
    id: string
    name: string
    telefono: string | null
  } | null
  createdBy: {
    name: string
    email: string
    role: string
  }
  items: SalesOrderItem[]
  statusHistory: SalesOrderStatusHistoryItem[]
  timeline: SalesOrderTimelineItem[]
}

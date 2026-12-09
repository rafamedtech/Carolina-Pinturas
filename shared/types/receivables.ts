/** Cuentas por cobrar de pedidos de Carolina Pinturas (CVR-08.1). */

export type ReceivableBucket = 'current' | 'days_1_30' | 'days_31_60' | 'days_61_90' | 'days_over_90' | 'no_credit'

export interface ReceivablePerson {
  id: string
  name: string
  role: string
  active: boolean
}

export interface ReceivableCredit {
  id: string
  authorizedBy: ReceivablePerson
  collector: ReceivablePerson
  issueDate: string
  dueDate: string
  notes: string | null
  createdByEmail: string
  updatedByEmail: string
  updatedAt: string
}

export interface ReceivableRow {
  orderId: string
  orderNumber: string
  statusKey: string
  customerId: string
  customerName: string
  currencyCode: string
  orderDate: string
  deliveredDate: string | null
  /** Emisión: la del crédito o, sin crédito, la entrega (o el pedido si no hay entrega registrada). */
  issueDate: string
  dueDate: string | null
  total: number
  paid: number
  balance: number
  /** Días vencidos a la fecha consultada; negativo o cero = por vencer. Nulo sin crédito. */
  daysOverdue: number | null
  bucket: ReceivableBucket
  credit: ReceivableCredit | null
}

export interface ReceivableCurrencyTotals {
  currencyCode: string
  balance: number
  overdue: number
  documents: number
  buckets: Record<ReceivableBucket, number>
}

export interface ReceivablesResponse {
  asOf: string
  status: 'open' | 'all'
  results: ReceivableRow[]
  totals: ReceivableCurrencyTotals[]
}

export interface OrderCreditContext {
  orderId: string
  orderNumber: string
  statusKey: string
  customerName: string
  currencyCode: string
  total: number
  paid: number
  balance: number
  deliveredDate: string | null
  /** Vencimiento de la factura Siigo PPD del pedido, si existe; vencimiento por omisión. */
  invoiceDueDate: string | null
  credit: ReceivableCredit | null
}

export interface ReceiptApplicationView {
  paymentId: string
  orderId: string
  orderNumber: string
  amount: number
  voidedAt: string | null
}

export interface ReceiptView {
  id: string
  requestId: string
  customerId: string
  customerName: string
  currencyCode: string
  date: string
  amount: number
  paymentMethod: string
  reference: string | null
  observations: string | null
  createdByName: string
  createdByEmail: string
  createdAt: string
  voidedAt: string | null
  voidedByEmail: string | null
  voidReason: string | null
  applications: ReceiptApplicationView[]
}

export interface ReceiptCreateResult {
  id: string
  repeated: boolean
}

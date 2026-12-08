export interface PurchasePaymentView {
  id: string
  date: string
  /** Importe aplicado a esta factura. */
  amount: number
  /** Importe total del abono; difiere de `amount` cuando paga varias facturas. */
  paymentTotal: number
  /** El abono también pagó otras facturas. */
  shared: boolean
  exchangeRate: number
  method: string
  voidedAt: string | null
  voidReason: string | null
}
export interface PurchaseInvoiceView {
  id: string
  folio: string
  date: string
  dueDate: string
  amount: number
  balance: number
  status: 'pendiente' | 'vencida' | 'liquidada' | 'anulada'
  voidedAt: string | null
  voidReason: string | null
  payments: PurchasePaymentView[]
}
/** Factura en cuentas por pagar: de una orden confirmada o de apertura (sin orden). */
export interface PayableInvoiceView extends PurchaseInvoiceView {
  opening: boolean
  orderId: string | null
  orderFolio: number | null
  providerId: string
  providerName: string
  currencyCode: 'MXN' | 'USD'
}
export interface PurchaseView {
  id: string
  folio: number
  status: string
  version: number
  providerId: string
  providerName: string
  providerRfc: string | null
  date: string
  currencyCode: 'MXN' | 'USD'
  subtotal: number
  vatRate: 0 | 8 | 16
  vatAmount: number
  total: number
  balance: number
  invoiced: number
  notes: string
  receiptStatus: 'pendiente' | 'parcial' | 'completa'
  items: Array<{ id: string, productId: string, code: string, name: string, quantity: number, unitCost: number, total: number, received: number }>
  receipts: Array<{ warehouseId?: string | null, warehouseName?: string | null, inventoryMovements?: Array<{ id: string, folio: number, type: string }>, id: string, date: string, voidedAt: string | null, voidReason: string | null, items: Array<{ itemId: string, quantity: number }> }>
  invoices: PurchaseInvoiceView[]
  events: Array<{ id: string, action: string, createdBy: string, createdAt: string, detail: unknown }>
  /** El servidor ocultó costos, facturas y abonos para el rol actual (importes en cero). */
  financialsHidden?: boolean
}

export interface SupplierStatementSummary {
  id: string
  providerId: string
  providerName: string
  currencyCode: 'MXN' | 'USD'
  statementDate: string
  providerBalance: number
  reference: string | null
  voidedAt: string | null
  createdAt: string
}
export interface SupplierStatementCheckView {
  status: 'match' | 'difference'
  statementAmount: number | null
  note: string | null
}
export interface SupplierStatementRow {
  entityType: 'invoice' | 'payment'
  entityId: string
  date: string
  reference: string
  description: string
  /** Cargo del proveedor (factura). */
  charge: number
  /** Abono pagado. */
  credit: number
  check: SupplierStatementCheckView | null
}
export interface SupplierStatementView extends SupplierStatementSummary {
  notes: string | null
  version: number
  voidReason: string | null
  createdBy: string
  rows: SupplierStatementRow[]
  /** Partidas que solo aparecen en el estado de cuenta. Positivo = cargo; negativo = abono. */
  extras: Array<{ id: string, date: string, reference: string | null, description: string, amount: number }>
  totals: { systemBalance: number, extras: number, adjustments: number, unexplained: number, matched: number, differences: number, pending: number }
}

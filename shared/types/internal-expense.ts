export interface InternalExpenseItemRecord {
  productId: string
  productCode: string
  productName: string
  unitName: string | null
  quantity: string
  /** null cuando el rol no ve costos de compra (solo admin y consulta los ven). */
  unitCost: number | null
  total: number | null
}

export interface InternalExpenseRecord {
  id: string
  folio: number
  date: string
  warehouseId: string
  warehouse: string
  reason: string
  notes: string | null
  totalCost: number | null
  movementFolio: number
  status: 'vigente' | 'anulado'
  voided: { at: string, reason: string, by: string } | null
  items: InternalExpenseItemRecord[]
  createdBy: { name: string, email: string }
  createdAt: string
}

export interface InternalExpenseListResponse {
  results: InternalExpenseRecord[]
  /** Costo de los registros vigentes que cumplen los filtros; null si el rol no ve costos. */
  filteredTotal: number | null
  pagination: {
    page: number
    pageSize: number
    totalResults: number
    totalPages: number
  }
}

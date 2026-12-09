/** CVR-21 · Orden de trabajo de Carrocería devuelta por `GET /api/cvr/service-orders`. */
export interface CvrServiceOrderOption {
  id: string
  orderNumber: string
  status: string
  createdAt: string
  workshop: { slug: string, name: string }
  customerName: string
  vehicle: { make: string, model: string, year: number, licensePlate: string | null }
}

const STATUS_LABELS: Record<string, string> = {
  ESTIMATE: 'Cotización',
  AWAITING_APPROVAL: 'Por aprobar',
  APPROVED: 'Aprobada',
  IN_PROGRESS: 'En proceso',
  QUALITY_CONTROL: 'Control de calidad',
  READY: 'Lista para entregar',
  DELIVERED: 'Entregada',
  LIQUIDATED: 'Liquidada',
  CANCELLED: 'Cancelada'
}

export function cvrServiceOrderStatusLabel(status: string) {
  return STATUS_LABELS[status] ?? status
}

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

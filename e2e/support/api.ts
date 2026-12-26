import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'

// Datos fijos de supabase/seed.sql.
export const WAREHOUSE_MOSTRADOR = '00000000-0000-4000-8200-000000000002'
export const CUSTOMER = { id: '00000000-0000-4000-8300-000000000004', name: 'Constructora Valle Dorado SA de CV' }
export const SUPPLIER = { id: '00000000-0000-4000-8300-000000000002', name: 'Recubrimientos del Pacífico' }
const product = (n: number, code: string, name: string, price: number, cost: number) =>
  ({ id: `00000000-0000-4000-8400-${String(n).padStart(12, '0')}`, code, name, price, cost })
export const PAINT = product(5, 'ESM-NE-4', 'Esmalte alquidálico negro 4 L', 690, 430)
export const THINNER = product(13, 'THI-ST-1', 'Thinner estándar 1 L', 48, 26)

/** Los totales esperados salen del seed: si alguien editó estos productos en local, avisa. */
export async function assertSeedProducts(api: APIRequestContext) {
  for (const item of [PAINT, THINNER]) {
    const current = await ok<{ prices?: { price_list?: { position: number, value: number }[] }[], taxes?: { percentage?: number }[] }>(api.get(`/api/siigo/products/${item.id}`))
    const price = current.prices?.[0]?.price_list?.find(entry => entry.position === 1)?.value
    const taxes = (current.taxes ?? []).map(tax => Number(tax.percentage))
    if (Number(price) !== item.price || taxes.join() !== '16') {
      throw new Error(`E2E cancelado: ${item.code} ya no coincide con el seed (precio ${price}, IVA ${taxes.join() || 'ninguno'}). Reconstruye las bases: node scripts/local.mjs up --reset`)
    }
  }
}

/** Fecha de hoy en Tijuana: cae en el periodo actual del reporte de CVR y de Pinturas. */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Tijuana' }).format(new Date())

export const cents = (value: number) => Math.round(value * 100) / 100

export async function ok<T>(response: ReturnType<APIRequestContext['get']>): Promise<T> {
  const result = await response
  expect(result.ok(), `${result.url()} → ${result.status()} ${await result.text()}`).toBeTruthy()
  return result.json() as Promise<T>
}

export interface Order {
  id: string
  number: string
  version: number
  subtotal: number
  taxTotal: number
  total: number
  paymentStatus: string
  status: { key: string }
}

export interface PaymentContext {
  orderTotal: number
  paidTotal: number
  balance: number
  payments: { id: string, amount: number, voidedAt: string | null }[]
}

export const getOrder = (api: APIRequestContext, id: string) => ok<Order>(api.get(`/api/orders/${id}`))

export const payments = (api: APIRequestContext, orderId: string) =>
  ok<PaymentContext>(api.get(`/api/orders/${orderId}/payments/context`))

export async function findOrders(api: APIRequestContext, search: string) {
  return (await ok<{ results: Order[] }>(api.get('/api/orders', { params: { search, page_size: '100' } }))).results
}

export async function stock(api: APIRequestContext, productId: string) {
  const { results } = await ok<{ results: { quantity: string, reserved: string }[] }>(
    api.get('/api/inventory/stocks', { params: { productId, warehouseId: WAREHOUSE_MOSTRADOR } })
  )
  expect(results).toHaveLength(1)
  return { quantity: Number(results[0]!.quantity), reserved: Number(results[0]!.reserved) }
}

/**
 * Pedido a domicilio creado por API como preparación. Confirmado reserva
 * inventario; `borrador` es una cotización.
 */
export async function createDeliveryOrder(api: APIRequestContext, lines: { productId: string, quantity: number }[], statusKey: 'confirmado' | 'borrador' = 'confirmado') {
  const repartidores = await ok<{ id: string, esMostrador: boolean }[]>(api.get('/api/repartidores'))
  const repartidor = repartidores.find(item => !item.esMostrador)
  expect(repartidor, 'El seed no tiene un repartidor de reparto.').toBeTruthy()
  return ok<Order>(api.post('/api/orders', { data: {
    requestId: randomUUID(),
    customerId: CUSTOMER.id,
    repartidorId: repartidor!.id,
    statusKey,
    orderDate: today(),
    observations: `E2E ${randomUUID()}`,
    lines
  } }))
}

export function addPayment(api: APIRequestContext, orderId: string, amount: number, requestId: string = randomUUID()) {
  return api.post(`/api/orders/${orderId}/payments`, {
    data: { destination: 'local', requestId, paymentMethod: 'efectivo', amount, date: today() }
  })
}

/** Deja el pedido de prueba sin cobros ni reserva, para no acumular datos entre corridas. */
export async function cancelOrder(admin: APIRequestContext, orderId: string) {
  const order = await getOrder(admin, orderId)
  if (order.status.key === 'cancelado') return
  for (const payment of (await payments(admin, orderId)).payments.filter(item => !item.voidedAt)) {
    await ok(admin.post(`/api/orders/${orderId}/payments/${payment.id}/void`, { data: { reason: 'Limpieza E2E' } }))
  }
  const { version } = await getOrder(admin, orderId)
  await ok(admin.patch(`/api/orders/${orderId}/status`, { data: { statusKey: 'cancelado', note: 'Limpieza E2E', version } }))
}

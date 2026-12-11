import { notifyCvrSalesOrderChanged } from './cvr-integration'
import { usePrisma } from './prisma'

export interface CvrExpenseSyncRequest {
  orderId: string
  linkChanged: boolean
}

const ORDER_ROUTE = /^\/api\/orders\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/.*)?$/i
const ITEM_ROUTE = /^\/items\/[^/]+(\/(cantidad|precio))?$/

/**
 * CVR-23 · Qué respuestas de la API de pedidos deben avisar a CVR: solo las que cambian el total,
 * el estado o la orden de trabajo vinculada de un pedido. Devuelve el pedido o `null`.
 * `linkChanged`: cambió el vínculo. El pedido ya guardado no dice si antes tenía orden, así que se avisa siempre.
 */
export function cvrExpenseSyncRequest(method: string, path: string, body: unknown): CvrExpenseSyncRequest | null {
  const verb = method.toUpperCase()
  const pathname = path.split('?')[0]!.replace(/\/+$/, '')
  if (verb === 'POST' && pathname === '/api/orders') {
    const id = (body as { id?: unknown } | null)?.id
    return typeof id === 'string' ? { orderId: id, linkChanged: false } : null
  }
  const match = ORDER_ROUTE.exec(pathname)
  if (!match) return null
  const orderId = match[1]!
  const rest = match[2] ?? ''
  if (verb === 'PATCH' && rest === '/cvr-order') return { orderId, linkChanged: true }
  if (verb === 'PUT' && rest === '') return { orderId, linkChanged: false }
  if (verb === 'PATCH' && rest === '/status') return { orderId, linkChanged: false }
  const item = ITEM_ROUTE.exec(rest)
  if (item && ((verb === 'DELETE' && !item[1]) || (verb === 'PATCH' && item[1]))) return { orderId, linkChanged: false }
  return null
}

/** Avisa a CVR si cambió el vínculo, si el pedido tiene orden vinculada o si su cliente es Carrocería. */
export async function syncCvrOrderExpense({ orderId, linkChanged }: CvrExpenseSyncRequest) {
  if (linkChanged) return notifyCvrSalesOrderChanged(orderId)
  const order = await usePrisma().salesOrder.findUnique({
    where: { id: orderId },
    select: { cvrServiceOrderId: true, customer: { select: { cvrWorkshopSlug: true } } }
  })
  if (!order || (!order.cvrServiceOrderId && order.customer.cvrWorkshopSlug !== 'carroceria')) return false
  return notifyCvrSalesOrderChanged(orderId)
}

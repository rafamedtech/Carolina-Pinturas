import { notifyCvrSalesOrderChanged } from './cvr-integration'
import { usePrisma } from './prisma'

/**
 * CVR-23 · Qué respuestas de la API de pedidos deben avisar a CVR: solo las que cambian el total,
 * el estado o la orden de trabajo vinculada de un pedido. Devuelve el id del pedido o `null`.
 */
const ORDER_ROUTE = /^\/api\/orders\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/.*)?$/i
const ITEM_ROUTE = /^\/items\/[^/]+(\/(cantidad|precio))?$/

export function cvrExpenseSyncOrderId(method: string, path: string, body: unknown): string | null {
  const verb = method.toUpperCase()
  const pathname = path.split('?')[0]!.replace(/\/+$/, '')
  if (verb === 'POST' && pathname === '/api/orders') {
    const id = (body as { id?: unknown } | null)?.id
    return typeof id === 'string' ? id : null
  }
  const match = ORDER_ROUTE.exec(pathname)
  if (!match) return null
  const [, id, rest = ''] = match
  if (verb === 'PUT' && rest === '') return id!
  if (verb === 'PATCH' && (rest === '/status' || rest === '/cvr-order')) return id!
  const item = ITEM_ROUTE.exec(rest)
  if (item && ((verb === 'DELETE' && !item[1]) || (verb === 'PATCH' && item[1]))) return id!
  return null
}

/** Avisa a CVR solo si el pedido es (o fue) de Carrocería: tiene orden vinculada o su cliente es Carrocería. */
export async function syncCvrOrderExpense(orderId: string) {
  const order = await usePrisma().salesOrder.findUnique({
    where: { id: orderId },
    select: { cvrServiceOrderId: true, customer: { select: { cvrWorkshopSlug: true } } }
  })
  if (!order || (!order.cvrServiceOrderId && order.customer.cvrWorkshopSlug !== 'carroceria')) return false
  return notifyCvrSalesOrderChanged(orderId)
}

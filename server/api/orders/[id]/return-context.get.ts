import { requireRole } from '../../../utils/auth'
import { INVENTORY_WRITE_ROLES, assertOrderReturnable, orderReturnContext } from '../../../utils/inventory'
import { getOrder } from '../../../utils/orders'

export default eventHandler(async (event) => {
  const user = await requireRole(event, INVENTORY_WRITE_ROLES)
  const order = await getOrder(getRouterParam(event, 'id')!, user)
  assertOrderReturnable(order.status.key)
  return orderReturnContext(order.id)
})

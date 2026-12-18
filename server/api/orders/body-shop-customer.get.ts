import { ORDER_ENTRY_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../utils/auth'
import { getBodyShopCustomer } from '../../utils/body-shop-customer'

export default eventHandler(async (event) => {
  await requireRole(event, ORDER_ENTRY_ROLES)
  return getBodyShopCustomer()
})

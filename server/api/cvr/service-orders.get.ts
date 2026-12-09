import { CVR_SERVICE_ORDER_LINK_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../utils/auth'
import { cvrServiceOrderSearchSchema, searchCvrServiceOrders } from '../../utils/cvr-integration'

/** CVR-21: busca órdenes de Carrocería en CVR (solo lectura) para vincularlas a un pedido interno. */
export default eventHandler(async (event) => {
  await requireRole(event, CVR_SERVICE_ORDER_LINK_ROLES)
  const parsed = cvrServiceOrderSearchSchema.safeParse(getQuery(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'La búsqueda no es válida.' })
  }

  return searchCvrServiceOrders(parsed.data.search)
})

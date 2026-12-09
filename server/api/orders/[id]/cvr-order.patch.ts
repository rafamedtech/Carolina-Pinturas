import * as z from 'zod'
import { CVR_SERVICE_ORDER_LINK_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../../utils/auth'
import { updateOrderCvrServiceOrder } from '../../../utils/order-cvr-link'
import { updateOrderCvrServiceOrderSchema } from '../../../utils/order-validation'

export default eventHandler(async (event) => {
  const user = await requireRole(event, CVR_SERVICE_ORDER_LINK_ROLES)
  const id = getRouterParam(event, 'id')

  if (!id || !z.string().uuid().safeParse(id).success) {
    throw createError({ statusCode: 400, statusMessage: 'El identificador del pedido no es válido.' })
  }

  const parsed = updateOrderCvrServiceOrderSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Revisa la orden de CVR.',
      data: parsed.error.flatten()
    })
  }

  return updateOrderCvrServiceOrder(id, parsed.data, user)
})

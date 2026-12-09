import * as z from 'zod'
import { ORDER_LOGISTICS_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../../../utils/auth'
import { getOrder } from '../../../../utils/orders'
import { getOrderCreditContext } from '../../../../utils/receivables'

/** Crédito del pedido y datos para registrarlo (vencimiento de la factura PPD, entrega). */
export default eventHandler(async (event) => {
  const user = await requireRole(event, ORDER_LOGISTICS_ROLES)
  const id = z.uuid().safeParse(getRouterParam(event, 'id'))
  if (!id.success) throw createError({ statusCode: 400, statusMessage: 'El pedido no es válido.' })
  // Respeta la visibilidad del pedido por rol.
  await getOrder(id.data, user)
  const context = await getOrderCreditContext(id.data)
  if (user.role === 'admin' || user.role === 'consulta' || !context.credit) return context
  // Los demás roles ven vencimiento y responsables, no notas internas ni correos de auditoría.
  return { ...context, credit: { ...context.credit, notes: null, createdByEmail: '', updatedByEmail: '' } }
})

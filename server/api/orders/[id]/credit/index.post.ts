import * as z from 'zod'
import { requireRole } from '../../../../utils/auth'
import { orderCreditSchema, saveOrderCredit } from '../../../../utils/receivables'

/** Registra el crédito del pedido: autorizador, responsable del cobro y vencimiento (solo admin). */
export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  const id = z.uuid().safeParse(getRouterParam(event, 'id'))
  if (!id.success) throw createError({ statusCode: 400, statusMessage: 'El pedido no es válido.' })
  const input = orderCreditSchema.safeParse(await readBody(event))
  if (!input.success) throw createError({ statusCode: 400, statusMessage: input.error.issues[0]?.message ?? 'Revisa los datos del crédito.' })
  return saveOrderCredit(id.data, input.data, user, 'create')
})

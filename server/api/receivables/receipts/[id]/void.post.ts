import * as z from 'zod'
import { requireRole } from '../../../../utils/auth'
import { receiptVoidSchema, voidReceipt } from '../../../../utils/receivables'

/** Anula un cobro y sus aplicaciones con motivo (solo admin). */
export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  const id = z.uuid().safeParse(getRouterParam(event, 'id'))
  if (!id.success) throw createError({ statusCode: 400, statusMessage: 'El cobro no es válido.' })
  const input = receiptVoidSchema.safeParse(await readBody(event))
  if (!input.success) throw createError({ statusCode: 400, statusMessage: input.error.issues[0]?.message ?? 'Escribe el motivo de la anulación.' })
  return voidReceipt(id.data, input.data.reason, user)
})

import { requireRole } from '../../../utils/auth'
import { createReceipt, receiptSchema } from '../../../utils/receivables'

/** Cobro a uno o varios pedidos del mismo cliente y moneda (solo admin). Idempotente por `requestId`. */
export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  const input = receiptSchema.safeParse(await readBody(event))
  if (!input.success) throw createError({ statusCode: 400, statusMessage: input.error.issues[0]?.message ?? 'Revisa los datos del cobro.' })
  return createReceipt(input.data, user)
})

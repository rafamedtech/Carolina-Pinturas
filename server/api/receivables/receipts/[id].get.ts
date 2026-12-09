import * as z from 'zod'
import { requireRole } from '../../../utils/auth'
import { getReceipt } from '../../../utils/receivables'

export default eventHandler(async (event) => {
  await requireRole(event, ['admin'])
  const id = z.uuid().safeParse(getRouterParam(event, 'id'))
  if (!id.success) throw createError({ statusCode: 400, statusMessage: 'El cobro no es válido.' })
  return getReceipt(id.data)
})

import * as z from 'zod'
import { requireRole } from '../../../utils/auth'
import { getSupplierStatement } from '../../../utils/supplier-statements'

export default eventHandler(async (event) => {
  await requireRole(event, ['admin'])
  const id = z.uuid().safeParse(getRouterParam(event, 'id'))
  if (!id.success) throw createError({ statusCode: 404, statusMessage: 'Estado de cuenta no encontrado.' })
  return getSupplierStatement(id.data)
})

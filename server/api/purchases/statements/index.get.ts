import * as z from 'zod'
import { requireRole } from '../../../utils/auth'
import { listSupplierStatements } from '../../../utils/supplier-statements'

const filters = z.object({ providerId: z.uuid().optional() })
export default eventHandler(async (event) => {
  await requireRole(event, ['admin'])
  const parsed = filters.safeParse(getQuery(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Filtros inválidos.' })
  return { results: await listSupplierStatements(parsed.data) }
})

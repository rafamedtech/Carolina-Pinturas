import { requireRole } from '../../utils/auth'
import { listReceivables, receivablesQuerySchema } from '../../utils/receivables'

/** Cuentas por cobrar con saldo a una fecha (CVR-08.1). Admin; consulta solo lee. */
export default eventHandler(async (event) => {
  await requireRole(event, ['admin'])
  const query = receivablesQuerySchema.safeParse(getQuery(event))
  if (!query.success) throw createError({ statusCode: 400, statusMessage: query.error.issues[0]?.message ?? 'Revisa los filtros.' })
  return listReceivables(query.data)
})

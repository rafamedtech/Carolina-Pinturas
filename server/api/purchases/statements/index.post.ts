import { supplierStatementCreateSchema } from '#shared/schemas/payables'
import { requireRole } from '../../../utils/auth'
import { createSupplierStatement } from '../../../utils/supplier-statements'

export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  const input = supplierStatementCreateSchema.safeParse(await readBody(event))
  if (!input.success) throw createError({ statusCode: 400, statusMessage: input.error.issues[0]?.message ?? 'Revisa los datos del estado de cuenta.' })
  return createSupplierStatement(input.data, user)
})

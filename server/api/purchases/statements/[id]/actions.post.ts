import * as z from 'zod'
import { supplierStatementActionSchema } from '#shared/schemas/payables'
import { requireRole } from '../../../../utils/auth'
import { mutateSupplierStatement } from '../../../../utils/supplier-statements'

export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  const id = z.uuid().safeParse(getRouterParam(event, 'id'))
  const input = supplierStatementActionSchema.safeParse(await readBody(event))
  if (!id.success || !input.success) throw createError({ statusCode: 400, statusMessage: input.success ? 'Estado de cuenta no encontrado.' : input.error.issues[0]?.message ?? 'Revisa los datos.' })
  return mutateSupplierStatement(id.data, input.data, user)
})

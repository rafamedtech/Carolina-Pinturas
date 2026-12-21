import * as z from 'zod'
import { internalExpenseVoidSchema } from '#shared/schemas/internal-expense'
import { INTERNAL_EXPENSE_WRITE_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../../utils/auth'
import { internalExpenseForRole, voidInternalExpense } from '../../../utils/internal-expenses'

export default eventHandler(async (event) => {
  const user = await requireRole(event, INTERNAL_EXPENSE_WRITE_ROLES)
  const id = z.uuid().safeParse(getRouterParam(event, 'id'))
  if (!id.success) throw createError({ statusCode: 404, statusMessage: 'El gasto interno no existe.' })
  const parsed = internalExpenseVoidSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Revisa el motivo de la anulación.', data: parsed.error.flatten() })
  }
  return internalExpenseForRole(await voidInternalExpense(id.data, parsed.data, user), user.role)
})

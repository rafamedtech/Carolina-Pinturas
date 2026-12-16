import { internalExpenseCreateSchema } from '#shared/schemas/internal-expense'
import { ORDER_LOGISTICS_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../utils/auth'
import { createInternalExpense, internalExpenseForRole } from '../../utils/internal-expenses'

export default eventHandler(async (event) => {
  const user = await requireRole(event, ORDER_LOGISTICS_ROLES)
  const parsed = internalExpenseCreateSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: 'Revisa los datos del gasto interno.', data: parsed.error.flatten() })
  }
  const expense = await createInternalExpense(parsed.data, user)
  setResponseStatus(event, 201)
  return internalExpenseForRole(expense, user.role)
})

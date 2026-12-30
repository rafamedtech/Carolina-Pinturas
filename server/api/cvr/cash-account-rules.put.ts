import { cashAccountRulesSchema } from '#shared/schemas/cash-account-rules'
import { requireRole } from '../../utils/auth'
import { getCashAccountRules, saveCashAccountRules } from '../../utils/cash-account-rules'

/** Guarda los cambios de las reglas de cuenta. Solo admin; no mueve dinero. */
export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  const parsed = cashAccountRulesSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: parsed.error.issues[0]?.message ?? 'Revisa las cuentas seleccionadas.' })
  }
  await saveCashAccountRules(parsed.data, user)
  return getCashAccountRules()
})

import { requireRole } from '../../utils/auth'
import { getCashAccountRules } from '../../utils/cash-account-rules'

/** Reglas de cuenta por método de pago y cuentas de Tesorería de CVR. Solo admin. */
export default eventHandler(async (event) => {
  await requireRole(event, ['admin'])
  return getCashAccountRules()
})

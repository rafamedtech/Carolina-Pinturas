import { requireRole } from '../../utils/auth'
import { listPayableInvoices } from '../../utils/payables'

/** Cuentas por pagar (CVR-07): facturas vigentes de órdenes confirmadas y de apertura. */
export default eventHandler(async (event) => {
  await requireRole(event, ['admin'])
  return { results: await listPayableInvoices() }
})

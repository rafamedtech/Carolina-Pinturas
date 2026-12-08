import { openingInvoiceSchema } from '#shared/schemas/payables'
import { requireRole } from '../../../utils/auth'
import { createOpeningInvoice } from '../../../utils/payables'

/** Factura abierta al 31/12/2026 sin orden de compra (saldo inicial, CVR-07/CVR-18). */
export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  const input = openingInvoiceSchema.safeParse(await readBody(event))
  if (!input.success) throw createError({ statusCode: 400, statusMessage: input.error.issues[0]?.message ?? 'Revisa los datos de la factura.' })
  return createOpeningInvoice(input.data, user)
})

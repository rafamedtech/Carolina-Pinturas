import { payablePaymentSchema } from '#shared/schemas/payables'
import { requireRole } from '../../../utils/auth'
import { createPayablePayment } from '../../../utils/payables'

/** Abono a una o varias facturas del mismo proveedor y moneda; genera un solo gasto. */
export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  const input = payablePaymentSchema.safeParse(await readBody(event))
  if (!input.success) throw createError({ statusCode: 400, statusMessage: input.error.issues[0]?.message ?? 'Revisa los datos del abono.' })
  return createPayablePayment(input.data, user)
})

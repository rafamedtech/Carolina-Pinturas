import * as z from 'zod'
import { requireRole } from '../../../../../utils/auth'
import { voidOrderPayment, voidOrderPaymentSchema } from '../../../../../utils/order-payments'

/** Anula un pago del pedido con motivo (solo admin). Reemplaza el borrado físico. */
export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  const id = z.uuid().safeParse(getRouterParam(event, 'id'))
  const paymentId = z.uuid().safeParse(getRouterParam(event, 'paymentId'))
  if (!id.success || !paymentId.success) {
    throw createError({ statusCode: 400, statusMessage: 'El pedido o el pago no es válido.' })
  }
  const parsed = voidOrderPaymentSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, statusMessage: parsed.error.issues[0]?.message ?? 'Escribe el motivo de la anulación.' })
  }
  return voidOrderPayment(id.data, paymentId.data, parsed.data.reason, user)
})

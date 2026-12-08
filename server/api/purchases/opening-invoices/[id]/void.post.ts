import * as z from 'zod'
import { openingInvoiceVoidSchema } from '#shared/schemas/payables'
import { requireRole } from '../../../../utils/auth'
import { voidOpeningInvoice } from '../../../../utils/payables'

export default eventHandler(async (event) => {
  await requireRole(event, ['admin'])
  const id = z.uuid().safeParse(getRouterParam(event, 'id'))
  const input = openingInvoiceVoidSchema.safeParse(await readBody(event))
  if (!id.success || !input.success) throw createError({ statusCode: 400, statusMessage: 'Escribe el motivo de la anulación.' })
  return voidOpeningInvoice(id.data, input.data.reason)
})

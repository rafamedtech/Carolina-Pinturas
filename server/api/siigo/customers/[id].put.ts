import * as z from 'zod'
import { ORDER_ENTRY_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../../utils/auth'
import { createCustomerSchema, missingInvoiceFiscalData } from '../../../utils/customer-validation'
import { getLocalCustomerInternal } from '../../../utils/siigo-customer-repository'
import { updateSynchronizedSiigoCustomer } from '../../../utils/siigo-customer-sync'

const customerIdSchema = z.string().uuid()

export default eventHandler(async (event) => {
  const user = await requireRole(event, ORDER_ENTRY_ROLES)
  const id = customerIdSchema.safeParse(getRouterParam(event, 'id'))
  const body = createCustomerSchema.safeParse(await readBody(event))

  if (!id.success) {
    throw createError({ statusCode: 400, statusMessage: 'El identificador del cliente no es válido.' })
  }

  if (!body.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Revisa los datos del cliente.',
      data: body.error.flatten()
    })
  }

  // Un cliente solo puede quedar marcado como «requiere factura» si ya tiene
  // los datos fiscales que Siigo necesita (revisor-seguridad MEDIO-2).
  if (body.data.internal?.requiresInvoice) {
    const missing = missingInvoiceFiscalData(body.data)
    if (missing.length) {
      throw createError({
        statusCode: 400,
        statusMessage: `Para requerir factura faltan datos fiscales: ${missing.join(', ')}.`
      })
    }
  }

  const customer = await updateSynchronizedSiigoCustomer(id.data, body.data, user.email)

  // La respuesta alimenta el detalle del cliente: sin los datos internos
  // (tipología, factura, roles) la pantalla los perdería hasta recargar.
  const internal = await getLocalCustomerInternal(customer.id).catch(() => undefined)
  return internal ? { ...customer, internal } : customer
})

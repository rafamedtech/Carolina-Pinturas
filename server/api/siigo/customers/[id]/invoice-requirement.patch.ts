import * as z from 'zod'
import { ORDER_ENTRY_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../../../utils/auth'
import { normalizeSiigoCustomer } from '../../../../utils/siigo-customers'
import type { SiigoCustomerApiResponse } from '../../../../utils/siigo-customers'
import { siigoRequest } from '../../../../utils/siigo'
import { updateLocalCustomerInvoiceRequirement } from '../../../../utils/siigo-customer-repository'
import { missingInvoiceFiscalFields } from '~/utils/customerTypology'

const customerIdSchema = z.string().uuid()
const invoiceRequirementSchema = z.strictObject({ requiresInvoice: z.boolean() })

export default eventHandler(async (event) => {
  await requireRole(event, ORDER_ENTRY_ROLES)
  const id = customerIdSchema.safeParse(getRouterParam(event, 'id'))
  const body = invoiceRequirementSchema.safeParse(await readBody(event))

  if (!id.success) {
    throw createError({ statusCode: 400, statusMessage: 'El identificador del cliente no es válido.' })
  }
  if (!body.success) {
    throw createError({ statusCode: 400, statusMessage: 'Selecciona si el cliente requiere factura.' })
  }

  // Activar «Requiere factura» exige que el cliente ya tenga los datos fiscales
  // que Siigo necesita; se verifican contra el cliente vigente en Siigo
  // (revisor-seguridad MEDIO-2: el PATCH es la otra puerta de la bandera).
  if (body.data.requiresInvoice) {
    const path = `/v1/customers/${encodeURIComponent(id.data)}`
    const customer = normalizeSiigoCustomer(
      await siigoRequest<SiigoCustomerApiResponse>(path, { method: 'GET' })
    )
    const missing = missingInvoiceFiscalFields(customer)
    if (missing.length) {
      throw createError({
        statusCode: 400,
        statusMessage: `Para requerir factura faltan datos fiscales: ${missing.join(', ')}.`
      })
    }
  }

  try {
    return await updateLocalCustomerInvoiceRequirement(id.data, body.data.requiresInvoice)
  } catch (error: unknown) {
    if ((error as { code?: string }).code === 'P2025') {
      throw createError({ statusCode: 404, statusMessage: 'El cliente no existe en PostgreSQL.' })
    }
    throw error
  }
})

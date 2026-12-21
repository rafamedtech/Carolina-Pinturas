import * as z from 'zod'
import { isSupplierOnlyRoles } from '~/utils/customerTypology'
import { ORDER_ENTRY_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../../utils/auth'
import { assertCanClearInvoiceRequirement } from '../../../utils/customer-invoice-lock'
import { createCustomerSchema, missingInvoiceFiscalData } from '../../../utils/customer-validation'
import { getLocalCustomerInternal } from '../../../utils/siigo-customer-repository'
import { updateSynchronizedSiigoCustomer } from '../../../utils/siigo-customer-sync'

const SIIGO_MANAGED_MESSAGE = 'Los clientes con factura se editan en Siigo. Actualiza el catálogo para ver los cambios.'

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

  // Los clientes con factura (internos o «requiere factura») se gestionan solo en
  // Siigo: Siigo recorta la calle a 20 caracteres y cada PUT desde aquí
  // sobrescribiría el domicilio. Falla cerrado si no hay fila local. Los registros
  // solo-proveedor quedan fuera de esta guarda (seguimiento aparte).
  const local = await getLocalCustomerInternal(id.data)
  if (!local) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Actualiza el catálogo e inténtalo de nuevo.',
      data: { code: 'not_synced' }
    })
  }
  const supplierOnly = local.roles ? isSupplierOnlyRoles(local.roles) : false
  if (!supplierOnly && (local.internal_orders || local.requires_invoice || body.data.internal?.requiresInvoice)) {
    throw createError({ statusCode: 409, statusMessage: SIIGO_MANAGED_MESSAGE, data: { code: 'siigo_managed' } })
  }

  // Un solo-proveedor con «requiere factura» no deja de requerirla sin ser admin: el
  // cuerpo trae `internal` (la bandera llega false por omisión) y el valor local es
  // true. Sin `internal` la bandera no se toca. Los clientes ya salieron arriba.
  if (local.requires_invoice && body.data.internal && !body.data.internal.requiresInvoice) {
    assertCanClearInvoiceRequirement(user.role)
  }

  // Un proveedor solo puede quedar marcado como «requiere factura» si ya tiene
  // los datos fiscales que Siigo necesita (revisor-seguridad MEDIO-2). Los clientes
  // nunca llegan aquí con la bandera: se rechazaron arriba.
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

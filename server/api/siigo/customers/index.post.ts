import { ORDER_ENTRY_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../../utils/auth'
import { missingInvoiceFiscalData, parseCreateCustomerRequest } from '../../../utils/customer-validation'
import { getLocalCustomerInternal } from '../../../utils/siigo-customer-repository'
import { createBasicSiigoCustomer, createSynchronizedSiigoCustomer } from '../../../utils/siigo-customer-sync'

export default eventHandler(async (event) => {
  const user = await requireRole(event, ORDER_ENTRY_ROLES)
  const parsed = parseCreateCustomerRequest(await readBody(event))

  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Revisa los datos del cliente.',
      data: parsed.error.flatten()
    })
  }

  // Misma regla que PUT/PATCH: «requiere factura» exige datos fiscales reales
  // (RFC no genérico y correo no sintético), no solo que estén presentes.
  if (parsed.data.internal?.requiresInvoice) {
    const missing = missingInvoiceFiscalData(parsed.data)
    if (missing.length) {
      throw createError({
        statusCode: 400,
        statusMessage: `Para requerir factura faltan datos fiscales: ${missing.join(', ')}.`
      })
    }
  }

  // Alta básica (RFC genérico): Siigo no detecta duplicados, así que se deduplica,
  // se serializa y se limita por usuario antes de llamarlo.
  const basic = parsed.basic
    ? await createBasicSiigoCustomer(parsed.data, user.email, parsed.basic)
    : undefined
  const customer = basic?.customer ?? await createSynchronizedSiigoCustomer(parsed.data, user.email)

  // El cliente recién creado ya vive en PostgreSQL: se devuelve con sus datos
  // internos para que el pedido y el catálogo conozcan su tipología (factura)
  // sin recargar. Si la lectura falla, el alta en Siigo ya ocurrió y no se repite.
  const internal = await getLocalCustomerInternal(customer.id).catch(() => undefined)
  const withInternal = internal ? { ...customer, internal } : customer
  return basic?.existing ? { ...withInternal, existing: true } : withInternal
})

import { ORDER_ENTRY_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../../utils/auth'
import { parseCreateCustomerRequest } from '../../../utils/customer-validation'
import { getLocalCustomerInternal } from '../../../utils/siigo-customer-repository'
import { createSynchronizedSiigoCustomer } from '../../../utils/siigo-customer-sync'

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

  const customer = await createSynchronizedSiigoCustomer(parsed.data, user.email)

  // El cliente recién creado ya vive en PostgreSQL: se devuelve con sus datos
  // internos para que el pedido y el catálogo conozcan su tipología (factura)
  // sin recargar. Si la lectura falla, el alta en Siigo ya ocurrió y no se repite.
  const internal = await getLocalCustomerInternal(customer.id).catch(() => undefined)
  return internal ? { ...customer, internal } : customer
})

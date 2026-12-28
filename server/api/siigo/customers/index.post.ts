import { ORDER_ENTRY_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../../utils/auth'
import { parseCreateCustomerRequest } from '../../../utils/customer-validation'
import { getLocalCustomerInternal } from '../../../utils/siigo-customer-repository'
import { createBasicSiigoCustomer } from '../../../utils/siigo-customer-sync'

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

  // Los clientes con factura se crean solo en Siigo (Siigo recorta la calle a 20
  // caracteres y Pinturas no guarda el domicilio): `billingMode: 'invoice'` y el
  // contrato legado con RFC real ya no se aceptan. Solo queda el alta básica.
  if (parsed.siigoManaged) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Los clientes con factura se crean en Siigo; usa Actualizar para traerlos.',
      data: { code: 'siigo_managed' }
    })
  }

  // Alta básica (RFC genérico): Siigo no detecta duplicados, así que se deduplica,
  // se reserva el nombre y se limita por usuario antes de llamarlo. Repetir un alta que
  // quedó en conciliación pendiente la termina (existing: true) sin crear otro cliente.
  const basic = await createBasicSiigoCustomer(parsed.data, user.email, parsed.basic)
  const customer = basic.customer

  // El cliente recién creado ya vive en PostgreSQL: se devuelve con sus datos
  // internos para que el pedido y el catálogo conozcan su tipología (factura)
  // sin recargar. Si la lectura falla, el alta en Siigo ya ocurrió y no se repite.
  const internal = await getLocalCustomerInternal(customer.id).catch(() => undefined)
  const withInternal = internal ? { ...customer, internal } : customer
  return basic.existing ? { ...withInternal, existing: true } : withInternal
})

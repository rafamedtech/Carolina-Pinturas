import {
  canCreateOrderWithStatus,
  canManageOrderLogistics,
  ORDER_ENTRY_ROLES
} from '~/utils/roleAccess'
import { requireRole } from '../../utils/auth'
import { createOrder } from '../../utils/orders'
import { resolveNewOrderCvrLink } from '../../utils/order-cvr-link'
import { createOrderSchema } from '../../utils/order-validation'
import { usePrisma } from '../../utils/prisma'
import { getSiigoOrderCustomer } from '../../utils/siigo-order-customer'
import { getStoredProducts } from '../../utils/stored-products'

export default eventHandler(async (event) => {
  const user = await requireRole(event, ORDER_ENTRY_ROLES)
  const parsed = createOrderSchema.safeParse(await readBody(event))

  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Revisa los datos del pedido.',
      data: parsed.error.flatten()
    })
  }

  if (!canCreateOrderWithStatus(user.role, parsed.data.statusKey)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'No tienes permiso para crear un pedido con ese estado.'
    })
  }

  const productIds = [...new Set(parsed.data.lines.map(line => line.productId))]
  const repartidorId = parsed.data.repartidorId
  const [customer, repartidor, products] = await Promise.all([
    getSiigoOrderCustomer(parsed.data.customerId),
    repartidorId
      ? usePrisma().repartidor.findUnique({ where: { id: repartidorId } })
      : Promise.resolve(null),
    getStoredProducts(usePrisma(), productIds)
  ])
  const productsById = new Map(products.map(product => [product.id, product]))

  if (repartidorId && !repartidor) {
    throw createError({ statusCode: 422, statusMessage: 'El repartidor seleccionado no está disponible.' })
  }
  if (parsed.data.initialPayment) {
    if (!canManageOrderLogistics(user.role)) {
      throw createError({
        statusCode: 403,
        statusMessage: 'No tienes permiso para registrar pagos.'
      })
    }
  }

  // Antes de crear: si CVR rechaza la orden o no responde, no se crea el pedido.
  const cvrLink = parsed.data.cvrServiceOrderId
    ? await resolveNewOrderCvrLink(parsed.data.customerId, parsed.data.cvrServiceOrderId, user)
    : null

  return createOrder(parsed.data, user, customer, productsById, repartidor, cvrLink)
})

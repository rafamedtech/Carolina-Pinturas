import { canCreateInternalOrders, canLinkCvrServiceOrder, canLinkCvrServiceOrderOnDelivered } from '~/utils/roleAccess'
import type { AppUser } from '~/types/siigo'
import { getCvrServiceOrder } from './cvr-integration'
import { getOrder, orderVisibilityWhere } from './orders'
import type { UpdateOrderCvrServiceOrderInput } from './order-validation'
import { usePrisma } from './prisma'

export interface OrderCvrLink {
  cvrServiceOrderId: string
  cvrServiceOrderFolio: string
  cvrLinkedAt: Date
  cvrLinkedByEmail: string
}

/**
 * Pedido interno de Carrocería creado desde su página: valida la orden de trabajo antes de crear
 * el pedido para que el pedido y su vínculo se guarden juntos. Si CVR no responde, no se crea nada.
 */
export async function resolveNewOrderCvrLink(
  customerId: string,
  cvrServiceOrderId: string,
  user: AppUser
): Promise<OrderCvrLink> {
  if (!canCreateInternalOrders(user.role)) {
    throw createError({ statusCode: 403, statusMessage: 'No tienes permiso para crear pedidos internos de Carrocería.' })
  }

  const customer = await usePrisma().siigoCustomer.findUnique({
    where: { id: customerId },
    select: { cvrWorkshopSlug: true }
  })
  if (customer?.cvrWorkshopSlug !== 'carroceria') {
    throw createError({
      statusCode: 422,
      statusMessage: 'Solo los pedidos internos de Carrocería se vinculan con órdenes de CVR.'
    })
  }

  const serviceOrder = await getCvrServiceOrder(cvrServiceOrderId)
  if (!serviceOrder) {
    throw createError({ statusCode: 422, statusMessage: 'La orden no existe en CVR o no es de Carrocería.' })
  }
  if (serviceOrder.status === 'CANCELLED') {
    throw createError({ statusCode: 422, statusMessage: 'La orden de CVR está cancelada.' })
  }

  return {
    cvrServiceOrderId: serviceOrder.id,
    cvrServiceOrderFolio: serviceOrder.orderNumber,
    cvrLinkedAt: new Date(),
    cvrLinkedByEmail: user.email
  }
}

/**
 * CVR-21 · Vincula un pedido interno de Carrocería con una orden de trabajo de CVR.
 * Solo cambia las columnas del vínculo: no toca partidas, remisión, etiquetas, cobro ni inventario.
 * El vínculo se conserva si después cambia el cliente del pedido; solo se edita mientras el
 * cliente del pedido sea el que representa a Carrocería.
 */
export async function updateOrderCvrServiceOrder(
  id: string,
  input: UpdateOrderCvrServiceOrderInput,
  user: AppUser
) {
  if (!canLinkCvrServiceOrder(user.role)) {
    throw createError({ statusCode: 403, statusMessage: 'No tienes permiso para vincular órdenes de CVR.' })
  }

  const prisma = usePrisma()
  const order = await prisma.salesOrder.findFirst({
    where: { id, AND: [orderVisibilityWhere(user)] },
    select: { version: true, statusKey: true, cvrServiceOrderId: true, customer: { select: { cvrWorkshopSlug: true } } }
  })
  if (!order) {
    throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
  }
  if (order.version !== input.version) {
    throw createError({
      statusCode: 409,
      statusMessage: 'El pedido cambió desde que lo abriste. Actualiza la página e intenta de nuevo.'
    })
  }
  if (order.statusKey === 'cancelado') {
    throw createError({ statusCode: 422, statusMessage: 'No se puede cambiar el vínculo de un pedido cancelado.' })
  }
  if (order.statusKey === 'entregado' && !canLinkCvrServiceOrderOnDelivered(user.role)) {
    throw createError({ statusCode: 403, statusMessage: 'Solo administración o mostrador pueden cambiar el vínculo de un pedido entregado.' })
  }
  if (order.customer.cvrWorkshopSlug !== 'carroceria') {
    throw createError({
      statusCode: 422,
      statusMessage: 'Solo los pedidos internos de Carrocería se vinculan con órdenes de CVR.'
    })
  }
  if (input.cvrServiceOrderId === order.cvrServiceOrderId) return getOrder(id, user)

  let link: { cvrServiceOrderId: string | null, cvrServiceOrderFolio: string | null, cvrLinkedAt: Date | null, cvrLinkedByEmail: string | null }
  if (input.cvrServiceOrderId === null) {
    link = { cvrServiceOrderId: null, cvrServiceOrderFolio: null, cvrLinkedAt: null, cvrLinkedByEmail: null }
  } else {
    // El servidor de CVR confirma que la orden existe y es de Carrocería.
    const serviceOrder = await getCvrServiceOrder(input.cvrServiceOrderId)
    if (!serviceOrder) {
      throw createError({ statusCode: 422, statusMessage: 'La orden no existe en CVR o no es de Carrocería.' })
    }
    if (serviceOrder.status === 'CANCELLED') {
      throw createError({ statusCode: 422, statusMessage: 'La orden de CVR está cancelada.' })
    }
    link = {
      cvrServiceOrderId: serviceOrder.id,
      cvrServiceOrderFolio: serviceOrder.orderNumber,
      cvrLinkedAt: new Date(),
      cvrLinkedByEmail: user.email
    }
  }

  const result = await prisma.salesOrder.updateMany({
    where: { id, version: input.version },
    data: { ...link, updatedByEmail: user.email, version: { increment: 1 } }
  })
  if (result.count !== 1) {
    throw createError({
      statusCode: 409,
      statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
    })
  }

  return getOrder(id, user)
}

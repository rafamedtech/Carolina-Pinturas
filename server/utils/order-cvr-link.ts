import { canCreateInternalOrders, canLinkCvrServiceOrder, canLinkCvrServiceOrderOnDelivered, canChangeLinkedCvrServiceOrder } from '~/utils/roleAccess'
import type { AppUser } from '~/types/siigo'
import { getCvrServiceOrder, type CvrServiceOrder } from './cvr-integration'
import { getOrder, orderVisibilityWhere } from './orders'
import {
  assertCanOrderForCustomer,
  BODY_SHOP_ORDER_REQUIRES_SERVICE_ORDER,
  INTERNAL_CUSTOMER_FLAGS_SELECT,
  isBodyShopCustomer
} from './order-internal-customer'
import type { UpdateOrderCvrServiceOrderInput } from './order-validation'
import { recordOrderEvent } from './order-events'
import { usePrisma } from './prisma'

export interface OrderCvrLink {
  cvrServiceOrderId: string
  cvrServiceOrderFolio: string
  cvrLinkedAt: Date
  cvrLinkedByEmail: string
  cvrVehicle: string | null
  cvrVehicleUnit: string | null
  /** Solo histórico: un vínculo nuevo la deja en null para no conservar la placa de otra orden. */
  cvrVehiclePlate: null
  cvrCustomerName: string | null
}

/** Copia del trabajo del taller que se guarda con el vínculo (lista «Internos» sin consultar CVR). */
export function cvrServiceOrderSnapshot(serviceOrder: CvrServiceOrder) {
  const vehicle = [serviceOrder.vehicle.make, serviceOrder.vehicle.model, serviceOrder.vehicle.year]
    .map(part => String(part).trim())
    .filter(Boolean)
    .join(' ')
  return {
    cvrVehicle: vehicle.slice(0, 160) || null,
    cvrVehicleUnit: serviceOrder.vehicle.unitAlias?.trim().slice(0, 60) || null,
    cvrVehiclePlate: null,
    cvrCustomerName: serviceOrder.customerName.trim().slice(0, 200) || null
  }
}

/** CVR devuelve por id también las órdenes canceladas o liquidadas; aquí se rechazan con mensaje claro. */
function assertServiceOrderLinkable(serviceOrder: { status: string }) {
  if (serviceOrder.status === 'CANCELLED') {
    throw createError({ statusCode: 422, statusMessage: 'La orden de CVR está cancelada.' })
  }
  if (serviceOrder.status === 'LIQUIDATED') {
    throw createError({ statusCode: 422, statusMessage: 'La orden de CVR ya está liquidada.' })
  }
}

/**
 * Alta de un pedido: aplica las reglas de cliente interno y, para Carrocería, valida la orden de
 * trabajo antes de crear el pedido para que el pedido y su vínculo se guarden juntos.
 * - Solo admin y mostrador registran pedidos de clientes internos (incluido Carrocería).
 * - Un pedido de Carrocería (no cotización) exige orden de trabajo de CVR.
 * - Si CVR rechaza la orden o no responde, no se crea nada.
 */
export async function resolveNewOrderCvrLink(
  input: { customerId: string, cvrServiceOrderId?: string, statusKey: string },
  user: AppUser
): Promise<OrderCvrLink | null> {
  if (input.cvrServiceOrderId && !canCreateInternalOrders(user.role)) {
    throw createError({ statusCode: 403, statusMessage: 'No tienes permiso para crear pedidos internos de Carrocería.' })
  }

  const customer = await usePrisma().siigoCustomer.findUnique({
    where: { id: input.customerId },
    select: INTERNAL_CUSTOMER_FLAGS_SELECT
  })
  assertCanOrderForCustomer(customer, user.role)

  if (!input.cvrServiceOrderId) {
    if (isBodyShopCustomer(customer) && input.statusKey !== 'borrador') {
      throw createError({ statusCode: 422, statusMessage: BODY_SHOP_ORDER_REQUIRES_SERVICE_ORDER })
    }
    return null
  }
  if (!isBodyShopCustomer(customer)) {
    throw createError({
      statusCode: 422,
      statusMessage: 'Solo los pedidos internos de Carrocería se vinculan con órdenes de CVR.'
    })
  }

  const serviceOrder = await getCvrServiceOrder(input.cvrServiceOrderId)
  if (!serviceOrder) {
    throw createError({ statusCode: 422, statusMessage: 'La orden no existe en CVR o no es de Carrocería.' })
  }
  assertServiceOrderLinkable(serviceOrder)

  return {
    cvrServiceOrderId: serviceOrder.id,
    cvrServiceOrderFolio: serviceOrder.orderNumber,
    cvrLinkedAt: new Date(),
    cvrLinkedByEmail: user.email,
    ...cvrServiceOrderSnapshot(serviceOrder)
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
    select: { version: true, statusKey: true, cvrServiceOrderId: true, cvrServiceOrderFolio: true, customer: { select: { cvrWorkshopSlug: true } } }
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
  // Cambiar o quitar una OT ya vinculada (también en cotización) es solo de administración.
  if (order.cvrServiceOrderId && input.cvrServiceOrderId !== order.cvrServiceOrderId && !canChangeLinkedCvrServiceOrder(user.role)) {
    throw createError({ statusCode: 403, statusMessage: 'Solo administración puede cambiar o quitar la orden de trabajo vinculada.' })
  }
  if (input.cvrServiceOrderId === order.cvrServiceOrderId) return getOrder(id, user)

  let link: { [K in keyof OrderCvrLink]: OrderCvrLink[K] | null }
  if (input.cvrServiceOrderId === null) {
    link = {
      cvrServiceOrderId: null,
      cvrServiceOrderFolio: null,
      cvrLinkedAt: null,
      cvrLinkedByEmail: null,
      cvrVehicle: null,
      cvrVehicleUnit: null,
      cvrVehiclePlate: null,
      cvrCustomerName: null
    }
  } else {
    // El servidor de CVR confirma que la orden existe y es de Carrocería.
    const serviceOrder = await getCvrServiceOrder(input.cvrServiceOrderId)
    if (!serviceOrder) {
      throw createError({ statusCode: 422, statusMessage: 'La orden no existe en CVR o no es de Carrocería.' })
    }
    assertServiceOrderLinkable(serviceOrder)
    link = {
      cvrServiceOrderId: serviceOrder.id,
      cvrServiceOrderFolio: serviceOrder.orderNumber,
      cvrLinkedAt: new Date(),
      cvrLinkedByEmail: user.email,
      ...cvrServiceOrderSnapshot(serviceOrder)
    }
  }

  await prisma.$transaction(async (tx) => {
    const result = await tx.salesOrder.updateMany({
      where: { id, version: input.version },
      data: { ...link, updatedByEmail: user.email, version: { increment: 1 } }
    })
    if (result.count !== 1) {
      throw createError({
        statusCode: 409,
        statusMessage: 'El pedido cambió mientras se actualizaba. Intenta de nuevo.'
      })
    }
    await recordOrderEvent(tx, id, user, {
      type: 'orden_cvr',
      summary: link.cvrServiceOrderFolio
        ? (order.cvrServiceOrderId ? 'Orden de trabajo de CVR cambiada' : 'Orden de trabajo de CVR vinculada')
        : 'Orden de trabajo de CVR desvinculada',
      changes: [{ label: 'Orden de trabajo', before: order.cvrServiceOrderFolio, after: link.cvrServiceOrderFolio }]
    })
  })

  return getOrder(id, user)
}

import { createError } from 'h3'
import { canCreateInternalOrders } from '~/utils/roleAccess'
import type { UserRole } from '~/types/siigo'

/** Marcas de pedido interno del cliente (Configuración › Pedidos internos). */
export interface InternalCustomerFlags {
  isInternalOrderCustomer: boolean
  cvrWorkshopSlug: string | null
}

export const INTERNAL_CUSTOMER_FLAGS_SELECT = { isInternalOrderCustomer: true, cvrWorkshopSlug: true } as const

export const BODY_SHOP_ORDER_REQUIRES_SERVICE_ORDER = 'Elige la orden de trabajo de CVR del pedido de Carrocería.'

export function isBodyShopCustomer(customer: InternalCustomerFlags | null | undefined) {
  return customer?.cvrWorkshopSlug === 'carroceria'
}

export function isInternalCustomer(customer: InternalCustomerFlags | null | undefined) {
  return Boolean(customer && (customer.isInternalOrderCustomer || isBodyShopCustomer(customer)))
}

/**
 * Solo admin y mostrador registran pedidos para clientes internos, incluido Carrocería:
 * al crearlos, al cambiar el cliente de una cotización y al convertir una cotización en pedido.
 */
export function assertCanOrderForCustomer(customer: InternalCustomerFlags | null | undefined, role: UserRole) {
  if (isInternalCustomer(customer) && !canCreateInternalOrders(role)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Solo administración o mostrador registran pedidos de clientes internos.'
    })
  }
}

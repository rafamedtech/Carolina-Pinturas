import { createError } from 'h3'
import type { SiigoCustomer } from '~/types/siigo'
import { usePrisma } from './prisma'
import { getSiigoOrderCustomer } from './siigo-order-customer'
import { withLocalCustomerInternals } from './siigo-customer-repository'

export const BODY_SHOP_CUSTOMER_MISSING = 'No hay un cliente configurado como Carrocería. Pide a administración que lo marque en «Gestionar clientes» de pedidos internos.'

/**
 * Cliente interno marcado como Carrocería de CVR. Consulta dedicada: evita descargar el catálogo
 * completo de Siigo solo para encontrar un cliente.
 */
export async function getBodyShopCustomer(): Promise<SiigoCustomer> {
  const row = await usePrisma().siigoCustomer.findFirst({
    where: {
      // El invariante de `replaceInternalOrderCustomers` exige que Carrocería siga en la lista
      // de clientes internos; filtrar por la bandera también defiende contra un drift de datos.
      // Solo clientes activos (o sin `active` conocido, como los sincronizados antes de la
      // columna): si el marcado quedó desactivado en Siigo el flujo responde 422 con el aviso,
      // en lugar de ofrecer un cliente que el servidor rechazaría al guardar el pedido.
      isInternalOrderCustomer: true,
      cvrWorkshopSlug: 'carroceria',
      OR: [{ active: true }, { active: null }]
    },
    select: { id: true }
  })
  if (!row) throw createError({ statusCode: 422, statusMessage: BODY_SHOP_CUSTOMER_MISSING })

  const customer = await getSiigoOrderCustomer(row.id)
  const [withInternal] = await withLocalCustomerInternals([customer])
  return withInternal ?? customer
}

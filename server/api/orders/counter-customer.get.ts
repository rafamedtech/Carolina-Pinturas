import type { SiigoCustomer } from '~/types/siigo'
import { ORDER_ENTRY_ROLES } from '~/utils/roleAccess'
import { isCounterCustomer } from '~/utils/siigoCustomer'
import { requireRole } from '../../utils/auth'
import { getAllSiigoCustomers } from '../../utils/siigo-customer-catalog'

export default eventHandler(async (event) => {
  await requireRole(event, ORDER_ENTRY_ROLES)

  const catalog = await getAllSiigoCustomers()
  // Misma coincidencia que el editor (`isCounterCustomer`), para que ambos reconozcan
  // al cliente de mostrador con el mismo criterio de nombre.
  const customer = catalog.results.find(isCounterCustomer)

  if (!customer) {
    throw createError({
      statusCode: 422,
      statusMessage: 'No se encontró el cliente MOSTRADOR en Siigo.'
    })
  }

  return customer satisfies SiigoCustomer
})

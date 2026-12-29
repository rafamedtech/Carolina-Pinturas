import type { SiigoCustomer } from '~/types/siigo'
import { BASIC_NAME_PLACEHOLDER } from './customerTypology'

export type SiigoCustomerCatalogType = 'Customer' | 'Supplier'

// El servidor persiste este mismo nombre (`customerDisplayName` en `siigo-persistence.ts`).
// El marcador `.` de apellido vacío no se muestra, como en `basicCustomerName`.
export function siigoCustomerName(customer: SiigoCustomer | null | undefined) {
  if (!customer) return null

  return customer.name?.filter(part => typeof part === 'string' && part.trim() && part.trim() !== BASIC_NAME_PLACEHOLDER).join(' ')
    || customer.commercial_name?.trim()
    || customer.rfc_id
    || customer.identification
    || null
}

/** Cliente especial de Siigo para ventas de mostrador, con o sin el marcador «.». */
export function isCounterCustomerName(name: string | null | undefined) {
  const normalized = name?.trim().replace(/\s+/g, ' ').toUpperCase()
  return normalized === 'MOSTRADOR' || normalized === 'MOSTRADOR .'
}

export function isCounterCustomer(customer: SiigoCustomer | null | undefined) {
  return isCounterCustomerName(siigoCustomerName(customer))
}

/** Nombre visible de un snapshot de pedido; los históricos «MOSTRADOR .» no se reescriben en BD. */
export function orderCustomerDisplayName(snapshot: string) {
  return isCounterCustomerName(snapshot) ? 'MOSTRADOR' : snapshot
}

export function siigoCustomerPhone(customer: SiigoCustomer | null | undefined) {
  if (!customer) return null

  return customer.phones?.map(item => item.number).filter(Boolean).join(', ')
    || customer.contacts?.[0]?.phone?.number
    || null
}

export function siigoCustomerAddress(customer: SiigoCustomer | null | undefined) {
  const value = customer?.address
  if (!value) return null

  return [
    [value.street, value.exterior_number, value.interior_number].filter(Boolean).join(' '),
    value.colony,
    value.locality,
    value.city?.city_name,
    value.city?.state_name,
    value.postal_code
  ].filter(Boolean).join(', ') || null
}

import { filterBySearchText } from '@rafamedtech/nuxt-shared/utils'
import type { SiigoCustomer, SiigoListResponse } from '~/types/siigo'

export const customerCatalogTabs = [
  { label: 'Todos', value: 'all', icon: 'i-lucide-list' },
  { label: 'Clientes', value: 'clientes', icon: 'i-lucide-users' },
  { label: 'Proveedores', value: 'proveedores', icon: 'i-lucide-truck' },
  { label: 'Requieren factura', value: 'requieren_factura', icon: 'i-lucide-receipt-text' }
]

export function customerCatalogRoles(customer: SiigoCustomer) {
  return customer.internal?.roles ?? {
    customer: customer.type === 'Customer',
    supplier: customer.type === 'Supplier'
  }
}

export function filterCustomerCatalog(customers: SiigoCustomer[], view: string, search = '') {
  const matchingView = customers.filter((customer) => {
    const roles = customerCatalogRoles(customer)
    if (view === 'clientes' && !roles.customer) return false
    if (view === 'proveedores' && !roles.supplier) return false
    if (view === 'requieren_factura' && customer.internal?.requires_invoice !== true) return false
    return true
  })

  return filterBySearchText(matchingView, search, (customer) => {
    const name = customer.name?.filter(Boolean).join(' ') || ''
    const email = customer.contacts?.[0]?.email || ''
    return [`${customer.rfc_id || ''} ${name} ${customer.commercial_name || ''} ${email}`]
  })
}

export function customerCatalogRoleLabel(customer: SiigoCustomer) {
  const roles = customerCatalogRoles(customer)
  return [roles.customer && 'Cliente', roles.supplier && 'Proveedor'].filter(Boolean).join(' y ') || 'Sin clasificar'
}

// Suma un cliente recién creado al catálogo en memoria (al inicio, para que
// sea visible de inmediato) sin esperar una recarga completa desde Siigo.
export function addCustomerToCatalog(
  catalog: SiigoListResponse<SiigoCustomer> | null,
  customer: SiigoCustomer
): SiigoListResponse<SiigoCustomer> {
  if (!catalog) {
    return {
      results: [customer],
      pagination: { total_results: 1, page: 1, page_size: 1 }
    }
  }

  // Devuelve un catálogo nuevo: `useFetch` guarda `data` en un shallowRef y una
  // mutación en sitio no repinta la lista.
  return {
    ...catalog,
    results: [customer, ...catalog.results],
    pagination: catalog.pagination?.total_results != null
      ? { ...catalog.pagination, total_results: catalog.pagination.total_results + 1 }
      : catalog.pagination
  }
}

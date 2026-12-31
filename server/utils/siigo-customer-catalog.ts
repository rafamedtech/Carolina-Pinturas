import { fetchSiigoCustomerPage as fetchCustomerPage } from '@rafamedtech/nuxt-shared/siigo-mexico'
import { cachedSiigoCatalog, collectSiigoCatalog } from './siigo-catalog'
import { siigoRequest } from './siigo'

export function fetchSiigoCustomerPage(query: Record<string, string | undefined>) {
  return fetchCustomerPage(siigoRequest, query)
}

export function getAllSiigoCustomers() {
  return cachedSiigoCatalog('customers', () => collectSiigoCatalog((page, pageSize) => (
    fetchSiigoCustomerPage({ page: String(page), page_size: String(pageSize) })
  )))
}

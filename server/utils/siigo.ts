import { createSiigoClient, type SiigoFetchOptions, type SiigoRequestOptions } from '@rafamedtech/nuxt-shared/siigo-mexico'
import type { H3Event } from 'h3'

// El token, los reintentos y los errores viven en la capa; aquí queda la configuración de la app.
const client = createSiigoClient({
  config: () => useRuntimeConfig().siigo,
  // Sin los tipos de las rutas propias de Nitro: la dirección es externa.
  fetch: (url, options) => ($fetch as unknown as (url: string, options: SiigoFetchOptions) => Promise<unknown>)(url, options)
})

export function siigoConfigured() {
  return client.configured()
}

export function siigoRequest<T>(path: string, options?: SiigoRequestOptions): Promise<T> {
  return client.request<T>(path, options)
}

export function listQuery(event: H3Event) {
  const query = getQuery(event)
  const page = typeof query.page === 'string' ? query.page : '1'
  const pageSize = typeof query.page_size === 'string' ? query.page_size : '25'

  return {
    page,
    page_size: pageSize,
    created_start: typeof query.created_start === 'string' ? query.created_start : undefined,
    created_end: typeof query.created_end === 'string' ? query.created_end : undefined
  }
}

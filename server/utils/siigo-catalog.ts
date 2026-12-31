import type { SiigoListResponse } from '~/types/siigo'

export { SIIGO_FULL_CATALOG_PAGE_SIZE, collectSiigoCatalog } from '@rafamedtech/nuxt-shared/siigo-mexico'

export const SIIGO_CATALOG_CACHE_TTL_MS = 5 * 60 * 1000

interface CatalogCacheEntry<T> {
  value: SiigoListResponse<T>
  expiresAt: number
}

const catalogCache = new Map<string, CatalogCacheEntry<unknown>>()
const catalogRequests = new Map<string, Promise<SiigoListResponse<unknown>>>()
const catalogVersions = new Map<string, number>()

function isTemporaryCatalogError(error: unknown) {
  const statusCode = (error as { statusCode?: number })?.statusCode
  return statusCode === 429 || Boolean(statusCode && statusCode >= 500)
}

export async function cachedSiigoCatalog<T>(
  key: string,
  loader: () => Promise<SiigoListResponse<T>>,
  options: { ttlMs?: number, now?: () => number } = {}
): Promise<SiigoListResponse<T>> {
  const now = options.now || Date.now
  const ttlMs = options.ttlMs ?? SIIGO_CATALOG_CACHE_TTL_MS
  const version = catalogVersions.get(key) || 0
  const cached = catalogCache.get(key) as CatalogCacheEntry<T> | undefined

  if (cached && cached.expiresAt > now()) return cached.value

  const pending = catalogRequests.get(key) as Promise<SiigoListResponse<T>> | undefined
  if (pending) return pending

  const request = loader()
    .then((value) => {
      if ((catalogVersions.get(key) || 0) === version) {
        catalogCache.set(key, { value, expiresAt: now() + ttlMs })
      }
      return value
    })
    .catch((error: unknown) => {
      if (cached && isTemporaryCatalogError(error)) return cached.value
      throw error
    })
    .finally(() => {
      if (catalogRequests.get(key) === request) catalogRequests.delete(key)
    })

  catalogRequests.set(key, request as Promise<SiigoListResponse<unknown>>)
  return request
}

export function clearSiigoCatalogCache() {
  catalogCache.clear()
  catalogRequests.clear()
  catalogVersions.clear()
}

export function invalidateSiigoCatalog(key: string) {
  catalogVersions.set(key, (catalogVersions.get(key) || 0) + 1)
  catalogCache.delete(key)
  catalogRequests.delete(key)
}

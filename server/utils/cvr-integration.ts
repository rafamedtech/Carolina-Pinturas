import * as z from 'zod'
import type { CvrCashAccount } from '#shared/schemas/cash-account-rules'

/**
 * Cliente hacia CVR (CVR-21): órdenes de trabajo de Carrocería y cuentas de Tesorería (solo lectura) y, desde CVR-23,
 * el aviso de que un pedido de Carrocería cambió para que CVR ajuste el gasto de la orden.
 * URL y tokens viven solo en el servidor: `NUXT_CVR_INTEGRATION_URL`, `NUXT_CVR_INTEGRATION_TOKEN`
 * (consulta) y `NUXT_CVR_SYNC_TOKEN` (aviso, que modifica gastos en CVR; CVR-23.1).
 * La URL base es fija; el usuario solo aporta el texto de búsqueda (query) y un UUID validado.
 */

const CVR_TIMEOUT_MS = 10_000
const SEARCH_PATH = '/api/integrations/carolina/service-orders'
const CASH_ACCOUNTS_PATH = '/api/integrations/carolina/cash-accounts'
const SALES_ORDER_SYNC_PATH = '/api/integrations/carolina/sales-orders'
const CVR_NOTIFY_TIMEOUT_MS = 5_000

export const cvrServiceOrderSchema = z.object({
  id: z.string().uuid(),
  orderNumber: z.string().min(1).max(64),
  status: z.string().min(1).max(32),
  createdAt: z.string(),
  workshop: z.object({ slug: z.string(), name: z.string() }),
  customerName: z.string(),
  vehicle: z.object({
    make: z.string(),
    model: z.string(),
    year: z.number().int(),
    unitAlias: z.string().max(60).nullable()
  })
})

export type CvrServiceOrder = z.output<typeof cvrServiceOrderSchema>

const cvrCashAccountSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  kind: z.enum(['CASH', 'BANK']),
  currency: z.enum(['MXN', 'USD'])
})

export const cvrServiceOrderSearchSchema = z.object({
  search: z.string().trim().max(60).optional().default('')
})

function isLocalHttp(url: URL) {
  return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
}

/** URL base de CVR, común a la consulta y al aviso. Cada uno exige además su propio token. */
function cvrBaseUrl() {
  return String(useRuntimeConfig().cvrIntegration?.url ?? '').trim().replace(/\/+$/, '')
}

function notConfigured(): never {
  throw createError({ statusCode: 503, statusMessage: 'La integración con CVR no está configurada.' })
}

function requireCvrUrl() {
  const url = cvrBaseUrl()
  if (!url) return notConfigured()
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'La URL de CVR no es válida.' })
  }
  // El token viaja en la cabecera: solo HTTPS, salvo CVR local.
  if (parsed.protocol !== 'https:' && !isLocalHttp(parsed)) {
    throw createError({ statusCode: 503, statusMessage: 'La URL de CVR debe usar HTTPS.' })
  }
  return url
}

/** La consulta de CVR tiene URL y token; sin ellos la integración está apagada. */
export function cvrQueryConfigured() {
  return Boolean(cvrBaseUrl() && String(useRuntimeConfig().cvrIntegration?.token ?? '').trim())
}

/** Configuración de las consultas (solo lectura): URL y token de consulta. */
function requireCvrQueryConfig() {
  const token = String(useRuntimeConfig().cvrIntegration?.token ?? '').trim()
  if (!token) return notConfigured()
  return { url: requireCvrUrl(), token }
}

function statusOf(error: unknown) {
  const value = error as { statusCode?: number, status?: number, response?: { status?: number } }
  return value?.response?.status ?? value?.statusCode ?? value?.status
}

function unavailable(): never {
  throw createError({
    statusCode: 502,
    statusMessage: 'No fue posible consultar CVR. El pedido y sus vínculos no cambiaron; intenta de nuevo.'
  })
}

async function cvrGet({ url, token }: { url: string, token: string }, path: string, query?: Record<string, string>) {
  return $fetch<unknown>(path, {
    baseURL: url,
    query,
    headers: { Authorization: `Bearer ${token}` },
    timeout: CVR_TIMEOUT_MS,
    retry: 0,
    redirect: 'manual'
  })
}

export async function searchCvrServiceOrders(search: string): Promise<CvrServiceOrder[]> {
  const config = requireCvrQueryConfig()
  let response: unknown
  try {
    response = await cvrGet(config, SEARCH_PATH, search ? { search } : undefined)
  } catch (error) {
    if (statusOf(error) === 401) {
      throw createError({ statusCode: 503, statusMessage: 'CVR rechazó la credencial de integración. Revisa la configuración en ambas apps.' })
    }
    return unavailable()
  }
  const parsed = z.array(cvrServiceOrderSchema).safeParse(response)
  if (!parsed.success) return unavailable()
  // Defensa en profundidad: CVR ya excluye CANCELLED y LIQUIDATED de la búsqueda; el filtro
  // se repite aquí para que el selector nunca ofrezca una orden que el vínculo rechazará.
  return parsed.data.filter(order => order.status !== 'CANCELLED' && order.status !== 'LIQUIDATED')
}

/** Devuelve la orden de Carrocería o `null` si CVR no la encuentra (no existe o es de otro negocio). */
export async function getCvrServiceOrder(id: string): Promise<CvrServiceOrder | null> {
  const parsedId = z.string().uuid().safeParse(id)
  if (!parsedId.success) return null
  const config = requireCvrQueryConfig()
  let response: unknown
  try {
    response = await cvrGet(config, `${SEARCH_PATH}/${encodeURIComponent(parsedId.data)}`)
  } catch (error) {
    if (statusOf(error) === 404) return null
    return unavailable()
  }
  const parsed = cvrServiceOrderSchema.safeParse(response)
  if (!parsed.success) return unavailable()
  // Defensa adicional: la respuesta debe ser la orden pedida y de Carrocería.
  if (parsed.data.id !== parsedId.data || parsed.data.workshop.slug !== 'carroceria') return null
  return parsed.data
}

/** Cuentas activas de Tesorería de CVR que pueden recibir cobros o gastos de Carolina. */
export async function listCvrCashAccounts(): Promise<CvrCashAccount[]> {
  const config = requireCvrQueryConfig()
  let response: unknown
  try {
    response = await cvrGet(config, CASH_ACCOUNTS_PATH)
  } catch (error) {
    if (statusOf(error) === 401) {
      throw createError({ statusCode: 503, statusMessage: 'CVR rechazó la credencial de integración. Revisa la configuración en ambas apps.' })
    }
    throw createError({ statusCode: 502, statusMessage: 'No fue posible consultar las cuentas de CVR. Intenta de nuevo.' })
  }
  const parsed = z.array(cvrCashAccountSchema).safeParse(response)
  if (!parsed.success) {
    throw createError({ statusCode: 502, statusMessage: 'CVR devolvió cuentas con un formato inesperado.' })
  }
  return parsed.data
}

/**
 * CVR-23 · Avisa a CVR que un pedido cambió. CVR relee el pedido en la base de Carolina y crea,
 * actualiza o quita el gasto de la orden de trabajo. No envía importes.
 * Nunca falla: si CVR no responde, el pedido ya está guardado y la reconciliación diaria de CVR
 * corrige el gasto. Devuelve si CVR confirmó el aviso.
 */
export async function notifyCvrSalesOrderChanged(orderId: string): Promise<boolean> {
  const parsedId = z.string().uuid().safeParse(orderId)
  // Sin URL la integración está apagada (opcional en desarrollo): no hay a quién avisar.
  if (!parsedId.success || !cvrBaseUrl()) return false
  // CVR-23.2: el aviso modifica gastos; nunca usa el token de consulta como respaldo.
  const token = String(useRuntimeConfig().cvrSyncToken ?? '').trim()
  if (!token) {
    console.warn(`[cvr-gastos] Falta NUXT_CVR_SYNC_TOKEN: no se avisó a CVR del pedido ${parsedId.data}. La reconciliación diaria lo corrige.`)
    return false
  }
  try {
    const url = requireCvrUrl()
    await $fetch(`${SALES_ORDER_SYNC_PATH}/${encodeURIComponent(parsedId.data)}/sync`, {
      baseURL: url,
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      timeout: CVR_NOTIFY_TIMEOUT_MS,
      retry: 0,
      redirect: 'manual'
    })
    return true
  } catch (error) {
    console.warn(`[cvr-gastos] CVR no confirmó el aviso del pedido ${parsedId.data} (estado ${statusOf(error) ?? 'sin respuesta'}). La reconciliación diaria lo corrige.`)
    return false
  }
}

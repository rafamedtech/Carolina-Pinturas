import { createError, isError } from 'h3'
import type { Prisma, PrismaClient } from '../../generated/prisma/client'
import type { SiigoCustomer } from '~/types/siigo'
import type { CreateCustomerInput } from './customer-validation'
import { invalidateSiigoCatalog } from './siigo-catalog'
import {
  buildSiigoCustomerPayload,
  buildSiigoCustomerUpdatePayload,
  normalizeSiigoCustomer,
  type SiigoCustomerApiResponse,
  type SiigoCustomerCreateRequest,
  type SiigoCustomerUpdateRequest
} from './siigo-customers'
import {
  basicCustomerDedupName,
  findBasicDuplicate,
  type BasicDuplicateResult
} from './siigo-customer-dedup'
import { upsertSiigoCustomer } from './siigo-persistence'
import { usePrisma } from './prisma'
import { siigoRequest } from './siigo'
import { isSiigoOutcomeUnknown } from './siigo-errors'

/** Altas básicas (sin factura) permitidas por usuario en `BASIC_CREATE_WINDOW_MS`. */
export const BASIC_CREATE_LIMIT = 30
const BASIC_CREATE_WINDOW_MS = 60 * 60 * 1000
// La transacción que sostiene los candados espera la respuesta de Siigo (timeout 15 s).
// Los candados son `try`: nunca esperan turno, así que este tope no incluye colas.
const BASIC_CREATE_TRANSACTION_TIMEOUT_MS = 60_000
// Si el pool (max 3 en producción) está agotado, falla pronto en vez de encolar.
const BASIC_CREATE_POOL_WAIT_MS = 5_000
// Altas básicas en vuelo por instancia: deja libres 2 de las 3 conexiones del pool.
const MAX_BASIC_CREATIONS_IN_FLIGHT = 1
let basicCreationsInFlight = 0

// Intentos fallidos contra Siigo (rechazo, timeout, red, 5xx) por usuario. No suman
// al tope por hora (ese cuenta solo altas guardadas) pero cada uno puede retener el
// único hueco de alta hasta 15 s, así que se limitan aparte. Vive en memoria de la
// instancia, igual que el semáforo: no requiere migración y se reinicia con la instancia.
export const BASIC_CREATE_FAILURE_LIMIT = 5
export const BASIC_CREATE_FAILURE_WINDOW_MS = 10 * 60 * 1000
const MAX_TRACKED_FAILURE_USERS = 500
const basicCreateFailures = new Map<string, number[]>()

type SyncClient = Prisma.TransactionClient | PrismaClient

interface CustomerSyncDependencies {
  assertInternalCodeAvailable: (code: string | undefined, customerId?: string) => Promise<void>
  request: (
    path: string,
    options: {
      method: 'GET' | 'POST' | 'PUT'
      body?: SiigoCustomerCreateRequest | SiigoCustomerUpdateRequest
    }
  ) => Promise<SiigoCustomerApiResponse>
  persist: (
    customer: SiigoCustomer,
    input: CreateCustomerInput,
    updatedByEmail: string,
    rawPayload: SiigoCustomerApiResponse
  ) => Promise<unknown>
  invalidate: () => void
  /** Duplicado probable de un alta básica (mismo nombre; fuerte si coincide el teléfono). */
  findBasicDuplicate: (input: CreateCustomerInput) => Promise<BasicDuplicateResult>
  /** Altas básicas del usuario desde `since` (para el tope por hora). */
  countRecentBasicCreations: (email: string, since: Date) => Promise<number>
  /**
   * Abre la transacción que sostiene los candados de comprobación + alta. `run`
   * recibe las dependencias ligadas a esa transacción (misma conexión).
   */
  withBasicCreationTransaction: <T>(
    run: (scoped: CustomerSyncDependencies) => Promise<T>
  ) => Promise<T>
  /**
   * Candado de transacción sin espera (`pg_try_advisory_xact_lock`): `false` si
   * otra alta lo tiene. Solo vale dentro de `withBasicCreationTransaction`.
   */
  tryBasicCreationLock: (key: string) => Promise<boolean>
}

function buildDependencies(db: SyncClient | undefined): CustomerSyncDependencies {
  const client = () => db ?? usePrisma()

  return {
    async assertInternalCodeAvailable(code, customerId) {
      if (!code) return

      const existing = await client().siigoCustomer.findUnique({
        where: { internalCode: code },
        select: { id: true }
      })

      if (existing && existing.id !== customerId) {
        throw createError({
          statusCode: 409,
          statusMessage: 'El código interno ya pertenece a otro cliente.'
        })
      }
    },
    request: (path, options) => siigoRequest<SiigoCustomerApiResponse>(path, options),
    persist: (customer, input, updatedByEmail, rawPayload) => {
      const save = (tx: SyncClient) => upsertSiigoCustomer(tx, customer, {
        internal: input.internal,
        updatedByEmail,
        rawPayload
      })
      // Dentro de la transacción del candado se reutiliza esa conexión.
      return db ? save(db) : usePrisma().$transaction(tx => save(tx))
    },
    invalidate: () => invalidateSiigoCatalog('customers'),
    findBasicDuplicate: input => findBasicDuplicate(input, client()),
    // `lower(...) = lower(...)` (no `ILIKE` de Prisma) para usar el índice
    // `siigo_customers_created_by_hour_idx`; misma semántica sin distinguir mayúsculas.
    async countRecentBasicCreations(email, since) {
      const rows = await client().$queryRaw<Array<{ count: bigint | number }>>`
        SELECT count(*) AS count
        FROM siigo_customers
        WHERE lower(created_by_email) = lower(${email})
          AND requires_invoice = false
          AND created_at >= ${since}
      `
      return Number(rows[0]?.count ?? 0)
    },
    withBasicCreationTransaction: run => usePrisma().$transaction(
      tx => run(buildDependencies(tx)),
      { timeout: BASIC_CREATE_TRANSACTION_TIMEOUT_MS, maxWait: BASIC_CREATE_POOL_WAIT_MS }
    ),
    async tryBasicCreationLock(key) {
      const rows = await client().$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${key}::text, 0)) AS locked
      `
      return rows[0]?.locked === true
    }
  }
}

function defaultDependencies(): CustomerSyncDependencies {
  return buildDependencies(undefined)
}

// Después del POST/PUT Siigo ya cambió: una respuesta ilegible no debe filtrar el
// cuerpo crudo de Siigo y sí debe indicar que se concilie antes de reintentar.
function readCustomerAfterWrite(raw: SiigoCustomerApiResponse) {
  try {
    return normalizeSiigoCustomer(raw)
  } catch {
    throw unreadableSiigoResponseError(typeof raw?.id === 'string' ? raw.id : undefined)
  }
}

async function synchronizeCustomer(
  input: CreateCustomerInput,
  updatedByEmail: string,
  customerId: string | undefined,
  dependencies: CustomerSyncDependencies
) {
  await dependencies.assertInternalCodeAvailable(input.internal?.code, customerId)

  const path = customerId
    ? `/v1/customers/${encodeURIComponent(customerId)}`
    : '/v1/customers'
  let payload: SiigoCustomerCreateRequest | SiigoCustomerUpdateRequest
    = buildSiigoCustomerPayload(input)

  if (customerId) {
    const currentResponse = await dependencies.request(path, { method: 'GET' })
    const currentCustomer = normalizeSiigoCustomer(currentResponse)

    if (currentCustomer.id !== customerId) {
      throw createError({
        statusCode: 502,
        statusMessage: 'Siigo devolvió un identificador distinto al consultar el cliente actual.'
      })
    }

    payload = buildSiigoCustomerUpdatePayload(input, currentCustomer)
  }

  const response = await dependencies.request(
    path,
    {
      method: customerId ? 'PUT' : 'POST',
      body: payload
    }
  )

  // Siigo ya cambió en este punto, incluso si la normalización o PostgreSQL
  // fallan. El catálogo debe renovarse y la mutación externa no se reintenta.
  dependencies.invalidate()
  let externalResponse = response
  let externalCustomer = readCustomerAfterWrite(response)

  if (customerId && externalCustomer.id !== customerId) {
    throw createError({
      statusCode: 502,
      statusMessage: 'Siigo devolvió un identificador distinto al cliente actualizado.'
    })
  }

  if (customerId) {
    externalResponse = await dependencies.request(path, { method: 'GET' })
    externalCustomer = readCustomerAfterWrite(externalResponse)

    if (externalCustomer.id !== customerId) {
      throw createError({
        statusCode: 502,
        statusMessage: 'Siigo devolvió un identificador distinto al verificar el cliente actualizado.'
      })
    }
  }

  // El GET posterior es la representación que se muestra al usuario. No se
  // completan faltantes con PostgreSQL ni con el payload enviado.
  const customer = externalCustomer

  try {
    await dependencies.persist(customer, input, updatedByEmail, externalResponse)
  } catch {
    throw pendingSynchronizationError(customer.id)
  }

  return customer
}

export function createSynchronizedSiigoCustomer(
  input: CreateCustomerInput,
  updatedByEmail: string,
  dependencies: CustomerSyncDependencies = defaultDependencies()
) {
  return synchronizeCustomer(input, updatedByEmail, undefined, dependencies)
}

export function updateSynchronizedSiigoCustomer(
  customerId: string,
  input: CreateCustomerInput,
  updatedByEmail: string,
  dependencies: CustomerSyncDependencies = defaultDependencies()
) {
  return synchronizeCustomer(input, updatedByEmail, customerId, dependencies)
}

export interface BasicCustomerCreation {
  customer: SiigoCustomer
  /** `true` cuando se reutilizó un cliente ya registrado: no se llamó a Siigo. */
  existing: boolean
}

function failureKey(email: string) {
  return email.trim().toLowerCase()
}

function recentFailures(key: string, now: number) {
  const recent = (basicCreateFailures.get(key) ?? []).filter(at => now - at < BASIC_CREATE_FAILURE_WINDOW_MS)
  if (recent.length) basicCreateFailures.set(key, recent)
  else basicCreateFailures.delete(key)
  return recent
}

function recordBasicCreationFailure(email: string) {
  const now = Date.now()
  const key = failureKey(email)

  if (!basicCreateFailures.has(key) && basicCreateFailures.size >= MAX_TRACKED_FAILURE_USERS) {
    for (const tracked of [...basicCreateFailures.keys()]) recentFailures(tracked, now)
    // Sin entradas vencidas que podar, cede el lugar al usuario más antiguo.
    if (basicCreateFailures.size >= MAX_TRACKED_FAILURE_USERS) {
      const oldest = basicCreateFailures.keys().next().value
      if (oldest !== undefined) basicCreateFailures.delete(oldest)
    }
  }

  basicCreateFailures.set(key, [...recentFailures(key, now), now])
}

function clearBasicCreationFailures(email: string) {
  basicCreateFailures.delete(failureKey(email))
}

/** Solo para pruebas: reinicia el conteo de intentos fallidos. */
export function resetBasicCreationFailures() {
  basicCreateFailures.clear()
}

/** Rechaza sin tocar el semáforo ni la base si el usuario acumuló demasiados fallos seguidos. */
function assertBasicCreationFailuresBelowLimit(email: string) {
  const now = Date.now()
  const recent = recentFailures(failureKey(email), now)
  if (recent.length < BASIC_CREATE_FAILURE_LIMIT) return

  // El hueco vuelve cuando vence el fallo que deja al usuario por debajo del límite.
  const releasedAt = recent[recent.length - BASIC_CREATE_FAILURE_LIMIT]! + BASIC_CREATE_FAILURE_WINDOW_MS
  const retryAfterSeconds = Math.max(1, Math.ceil((releasedAt - now) / 1000))
  const minutes = Math.ceil(retryAfterSeconds / 60)

  throw createError({
    statusCode: 429,
    statusMessage: `Hubo ${BASIC_CREATE_FAILURE_LIMIT} intentos fallidos seguidos al crear clientes. Revisa los datos, confirma en Siigo si algún cliente ya se creó y vuelve a intentar en ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`,
    data: { code: 'failed_attempts', limit: BASIC_CREATE_FAILURE_LIMIT, retryAfterSeconds }
  })
}

function busy(statusCode: 409 | 429 | 503, message: string) {
  return createError({ statusCode, statusMessage: message, data: { code: 'busy' } })
}

function pendingSynchronizationError(siigoCustomerId: string | undefined) {
  return createError({
    statusCode: 500,
    statusMessage: 'Siigo guardó el cliente, pero PostgreSQL no pudo guardar sus preferencias internas. No repitas la operación; concilia el cliente por su ID de Siigo.',
    data: { siigoCustomerId, synchronization: 'pending' }
  })
}

function unreadableSiigoResponseError(siigoCustomerId: string | undefined) {
  return createError({
    statusCode: 502,
    statusMessage: 'Siigo respondió, pero la respuesta del cliente no se pudo leer. Verifica en Siigo si el cliente ya existe y concilia por ID antes de reintentar.',
    data: { siigoCustomerId, synchronization: 'pending' }
  })
}

function siigoUnconfirmedError(error: unknown) {
  const statusCode = (error as { statusCode?: unknown } | null)?.statusCode === 504 ? 504 : 502
  return createError({
    statusCode,
    statusMessage: 'Siigo no confirmó el alta del cliente. Antes de reintentar, verifica en Siigo si ya se creó (búscalo por nombre); si existe, usa Actualizar para traerlo y no lo vuelvas a crear.',
    data: { code: 'siigo_unconfirmed' },
    cause: error
  })
}

const SIIGO_CREDENTIAL_STATUSES = new Set([401, 403])

function errorStatus(error: unknown) {
  const status = (error as { statusCode?: unknown } | null)?.statusCode
  return typeof status === 'number' ? status : undefined
}

/**
 * ¿Cuenta como intento fallido del usuario? Sí: un rechazo de Siigo (4xx) o un POST
 * sin confirmar (timeout, red, 5xx). No: credenciales o permisos de Siigo (401/403),
 * ni la autenticación o la configuración (502/503 sin marcar), que no dependen de lo capturado.
 */
function countsAsUserFailure(error: unknown) {
  if (isSiigoOutcomeUnknown(error)) return true
  const status = errorStatus(error)
  return isSiigoRejection(error) && !SIIGO_CREDENTIAL_STATUSES.has(status!)
}

function isSiigoRejection(error: unknown) {
  const status = errorStatus(error)
  return isError(error) && status !== undefined && status >= 400 && status < 500
}

/** Rechazo de Siigo (4xx) sin la respuesta cruda: solo el mensaje ya depurado. */
function siigoRejectedError(error: unknown) {
  const status = errorStatus(error)
  if (status !== undefined && SIIGO_CREDENTIAL_STATUSES.has(status)) {
    return createError({
      statusCode: 502,
      statusMessage: 'Siigo no aceptó la solicitud (credenciales o permisos). Avisa al administrador.',
      data: { code: 'siigo_rejected' }
    })
  }

  return createError({
    statusCode: status ?? 502,
    statusMessage: (error as { statusMessage?: string }).statusMessage || 'Siigo rechazó el alta del cliente.',
    data: { code: 'siigo_rejected' }
  })
}

/**
 * Alta básica (sin factura) idempotente. Con RFC genérico Siigo no rechaza
 * duplicados, así que aquí se evitan, sin esperar turno (la transacción retiene
 * una conexión del pool mientras Siigo responde):
 *
 * 0. Tras demasiados intentos fallidos contra Siigo se rechaza sin ocupar el semáforo.
 * 1. Un semáforo en proceso permite una sola alta básica en vuelo por instancia.
 * 2. Candado `try` por usuario → tope por usuario y hora (429).
 * 3. Candado `try` por nombre → busca un cliente igual: nombre + teléfono se
 *    reutiliza; solo nombre → 409 hasta que el usuario confirme.
 * 4. Alta en Siigo y guardado local en la misma transacción.
 *
 * Si Siigo ya creó el cliente y la transacción falla después (expiración, conexión
 * perdida, COMMIT), se informa conciliación pendiente en vez del error crudo.
 */
export async function createBasicSiigoCustomer(
  input: CreateCustomerInput,
  updatedByEmail: string,
  options: { confirmDuplicate?: boolean } = {},
  dependencies: CustomerSyncDependencies = defaultDependencies()
): Promise<BasicCustomerCreation> {
  const nameKey = basicCustomerDedupName(input.name)
  if (!nameKey) {
    throw createError({ statusCode: 400, statusMessage: 'Escribe el nombre del cliente.' })
  }

  assertBasicCreationFailuresBelowLimit(updatedByEmail)

  if (basicCreationsInFlight >= MAX_BASIC_CREATIONS_IN_FLIGHT) {
    throw busy(429, 'Hay otra alta en curso, intenta en unos segundos.')
  }
  basicCreationsInFlight += 1

  let postedSiigoCustomerId: string | undefined
  let attempted = false
  let posted = false

  try {
    const result = await dependencies.withBasicCreationTransaction(async (scoped) => {
      if (!await scoped.tryBasicCreationLock(`siigo-basic-customer:user:${updatedByEmail.trim().toLowerCase()}`)) {
        throw busy(429, 'Hay otra alta en curso, intenta en unos segundos.')
      }

      const recent = await scoped.countRecentBasicCreations(
        updatedByEmail,
        new Date(Date.now() - BASIC_CREATE_WINDOW_MS)
      )
      if (recent >= BASIC_CREATE_LIMIT) {
        throw createError({
          statusCode: 429,
          statusMessage: `Alcanzaste el límite de ${BASIC_CREATE_LIMIT} clientes nuevos por hora. Intenta más tarde.`,
          data: { code: 'rate_limited', limit: BASIC_CREATE_LIMIT }
        })
      }

      if (!await scoped.tryBasicCreationLock(`siigo-basic-customer:name:${nameKey}`)) {
        throw busy(409, 'Hay otra alta con ese nombre en curso, intenta en unos segundos.')
      }

      const duplicate = await scoped.findBasicDuplicate(input)

      if (duplicate.kind === 'strong') return { customer: duplicate.customer, existing: true }

      if (duplicate.kind === 'weak' && !options.confirmDuplicate) {
        throw createError({
          statusCode: 409,
          statusMessage: 'Ya hay clientes con ese nombre. Revisa si es el mismo antes de crear otro.',
          data: { code: 'possible_duplicate', candidates: duplicate.candidates }
        })
      }

      // Desde que Siigo responde el cliente ya existe allá: cualquier fallo no
      // controlado de la transacción debe reportarse como conciliación pendiente.
      const tracked: CustomerSyncDependencies = {
        ...scoped,
        request: async (path, requestOptions) => {
          attempted = true
          const response = await scoped.request(path, requestOptions)
          posted = true
          postedSiigoCustomerId = typeof response.id === 'string' ? response.id : undefined
          return response
        }
      }
      const customer = await synchronizeCustomer(input, updatedByEmail, undefined, tracked)
      return { customer, existing: false }
    })
    // Un alta nueva confirmada cierra la racha de fallos; reutilizar un cliente no.
    if (!result.existing) clearBasicCreationFailures(updatedByEmail)
    return result
  } catch (error) {
    // Un POST que Siigo rechazó o que no respondió ocupó el hueco sin sumar al tope.
    if (attempted && !posted && countsAsUserFailure(error)) recordBasicCreationFailure(updatedByEmail)
    if (attempted && !posted && isSiigoOutcomeUnknown(error)) throw siigoUnconfirmedError(error)
    // `data` de un rechazo de Siigo trae su respuesta completa: al navegador solo va el mensaje.
    if (attempted && !posted && isSiigoRejection(error)) throw siigoRejectedError(error)

    // Los errores de la aplicación (createError) ya llevan su mensaje; lo demás
    // (P2028, conexión perdida, COMMIT) tras el POST deja a Siigo adelantado.
    if (posted && !isError(error)) throw pendingSynchronizationError(postedSiigoCustomerId)
    // Pool agotado o transacción vencida antes del POST: nada se creó en Siigo.
    if (!posted && !isError(error) && (error as { code?: unknown } | null)?.code === 'P2028') {
      throw busy(503, 'El sistema está ocupado, intenta en unos segundos.')
    }
    throw error
  } finally {
    basicCreationsInFlight -= 1
  }
}

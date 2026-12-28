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
import {
  confirmReservation,
  countUserBasicCreations,
  expireReservation,
  findBlockingReservation,
  isReservationExpired,
  isSameCreation,
  markReservationPosted,
  releaseReservation,
  reservationUserKey,
  reserveBasicCustomerCreation,
  reservedCustomerInput,
  type CustomerReservation
} from './siigo-customer-reservations'
import { upsertSiigoCustomer } from './siigo-persistence'
import { usePrisma } from './prisma'
import { siigoRequest } from './siigo'
import { isSiigoOutcomeUnknown } from './siigo-errors'

/** Altas básicas (sin factura) permitidas por usuario en `BASIC_CREATE_WINDOW_MS`. */
export const BASIC_CREATE_LIMIT = 30
const BASIC_CREATE_WINDOW_MS = 60 * 60 * 1000
// Transacciones cortas (reservar y confirmar): Siigo nunca responde dentro de ellas.
const BASIC_CREATE_TRANSACTION_TIMEOUT_MS = 10_000
// Si el pool (max 3 en producción) está agotado, falla pronto en vez de encolar.
const BASIC_CREATE_POOL_WAIT_MS = 5_000
// Reserva → conciliar o esperar a otra alta → volver a reservar. Acota el ciclo.
const MAX_RESERVATION_ATTEMPTS = 3

// Intentos fallidos contra Siigo (rechazo, timeout, red, 5xx) por usuario. No suman
// al tope por hora (ese cuenta solo altas guardadas), así que se limitan aparte. Vive en
// memoria de la instancia: no requiere consultas y se reinicia con la instancia.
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
    input: Pick<CreateCustomerInput, 'internal'>,
    updatedByEmail: string,
    rawPayload: SiigoCustomerApiResponse
  ) => Promise<unknown>
  invalidate: () => void
  /** Duplicado probable de un alta básica (mismo nombre; fuerte si coincide el teléfono). */
  findBasicDuplicate: (input: CreateCustomerInput) => Promise<BasicDuplicateResult>
  /** Altas básicas del usuario desde `since` (para el tope por hora). */
  countRecentBasicCreations: (email: string, since: Date) => Promise<number>
  /** ¿El cliente ya está en `siigo_customers`? */
  customerExists: (id: string) => Promise<boolean>
  /**
   * Transacción corta para reservar o confirmar. `run` recibe las dependencias ligadas
   * a esa transacción (misma conexión). Nunca se llama a Siigo dentro de ella.
   */
  withBasicCreationTransaction: <T>(
    run: (scoped: CustomerSyncDependencies) => Promise<T>
  ) => Promise<T>
  /** Reservas del alta básica (`siigo-customer-reservations.ts`). */
  reservations: {
    reserve: (request: { nameKey: string, email: string, input: CreateCustomerInput }) => Promise<CustomerReservation | null>
    findBlocking: (request: { nameKey: string, email: string }) => Promise<CustomerReservation | null>
    markPosted: (id: string, siigoCustomerId: string) => Promise<boolean>
    confirm: (id: string, siigoCustomerId: string) => Promise<boolean>
    release: (id: string, state: 'released' | 'failed') => Promise<void>
    expire: (id: string) => Promise<boolean>
  }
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
      // Dentro de una transacción abierta se reutiliza esa conexión.
      return db ? save(db) : usePrisma().$transaction(tx => save(tx))
    },
    invalidate: () => invalidateSiigoCatalog('customers'),
    findBasicDuplicate: input => findBasicDuplicate(input, client()),
    // `lower(...) = lower(...)` (no `ILIKE` de Prisma) para usar el índice
    // `siigo_customers_created_by_hour_idx`; misma semántica sin distinguir mayúsculas.
    // Las reservas en vuelo (`pending`/`posted`) del usuario completan el conteo: ver
    // `countUserBasicCreations` en `siigo-customer-reservations.ts`.
    countRecentBasicCreations: (email, since) => countUserBasicCreations(client(), email, since),
    async customerExists(id) {
      return Boolean(await client().siigoCustomer.findUnique({ where: { id }, select: { id: true } }))
    },
    withBasicCreationTransaction: run => usePrisma().$transaction(
      tx => run(buildDependencies(tx)),
      { timeout: BASIC_CREATE_TRANSACTION_TIMEOUT_MS, maxWait: BASIC_CREATE_POOL_WAIT_MS }
    ),
    reservations: {
      reserve: request => reserveBasicCustomerCreation(client(), request),
      findBlocking: request => findBlockingReservation(client(), request),
      markPosted: (id, siigoCustomerId) => markReservationPosted(client(), id, siigoCustomerId),
      confirm: (id, siigoCustomerId) => confirmReservation(client(), id, siigoCustomerId),
      release: (id, state) => releaseReservation(client(), id, state),
      expire: id => expireReservation(client(), id)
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

/** Rechaza sin tocar la base si el usuario acumuló demasiados fallos seguidos. */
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

/** Una alta anterior venció sin saberse si Siigo creó el cliente: se avisa una vez antes de permitir otra. */
function expiredReservationError(nameKey: string) {
  return createError({
    statusCode: 409,
    statusMessage: `Un alta anterior de «${nameKey}» quedó sin confirmar. Verifica en Siigo si ya se creó (búscalo por nombre); si existe, usa Actualizar para traerlo; si no, vuelve a intentar.`,
    data: { code: 'siigo_unconfirmed' }
  })
}

/** El cliente de una reserva `posted` ya no existe en Siigo: se avisa una vez y el reintento lo crea de nuevo. */
function missingSiigoCustomerError() {
  return createError({
    statusCode: 409,
    statusMessage: 'El cliente que se estaba terminando de guardar ya no existe en Siigo. Vuelve a intentar para crearlo de nuevo.',
    data: { code: 'siigo_unconfirmed' }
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

/** Cerrar o avanzar la reserva nunca oculta el resultado del alta: si falla, queda en el log y vence sola. */
async function settleReservation(reservationId: string, action: string, run: () => Promise<unknown>) {
  try {
    await run()
    return true
  } catch (error) {
    console.error(`[siigo-customers] reservation ${action} failed`, {
      reservationId,
      code: (error as { code?: unknown } | null)?.code
    })
    return false
  }
}

/**
 * Termina un alta que Siigo ya creó (`posted`) y que no se guardó aquí: lee el cliente
 * por su ID (nunca repite el POST), lo guarda y confirma la reserva. Lanza si el cliente
 * ya no existe en Siigo (`409`, tras liberar la reserva) o si sigue sin poder guardarse.
 */
async function reconcilePostedReservation(
  reservation: CustomerReservation,
  currentInput: CreateCustomerInput,
  dependencies: CustomerSyncDependencies
): Promise<SiigoCustomer> {
  const siigoCustomerId = reservation.siigoCustomerId!
  let raw: SiigoCustomerApiResponse
  let customer: SiigoCustomer

  try {
    raw = await dependencies.request(`/v1/customers/${encodeURIComponent(siigoCustomerId)}`, { method: 'GET' })
    customer = normalizeSiigoCustomer(raw)
    if (customer.id !== siigoCustomerId) throw new Error('Siigo devolvió otro identificador de cliente.')
  } catch (error) {
    if (errorStatus(error) === 404) {
      // El cliente ya no existe en Siigo: liberar y seguir con otro POST en esta misma
      // solicitud podría duplicarlo si el 404 fuera erróneo. Se avisa una vez; el
      // siguiente intento parte de cero, igual que una reserva vencida.
      await dependencies.reservations.release(reservation.id, 'failed')
      throw missingSiigoCustomerError()
    }
    throw pendingSynchronizationError(siigoCustomerId)
  }

  try {
    await dependencies.withBasicCreationTransaction(async (scoped) => {
      // El código interno lo decide quien reintentó: si el capturado chocaba con otro
      // cliente, corregirlo en el formulario desbloquea la reserva. Va antes de confirmar
      // para que un rechazo deje la reserva `posted` y se pueda reintentar.
      await scoped.assertInternalCodeAvailable(currentInput.internal?.code, siigoCustomerId)
      if (!await scoped.reservations.confirm(reservation.id, siigoCustomerId)) return
      // «Actualizar» pudo traerlo y alguien pudo editar sus datos internos: no se pisan.
      if (await scoped.customerExists(siigoCustomerId)) return
      await scoped.persist(customer, { internal: currentInput.internal ?? reservedCustomerInput(reservation).internal }, reservation.userEmail, raw)
    })
  } catch (error) {
    // Un rechazo controlado (p. ej. código interno duplicado) llega tal cual al usuario.
    throw isError(error) ? error : pendingSynchronizationError(siigoCustomerId)
  }

  dependencies.invalidate()
  return customer
}

/**
 * Transacción corta: reserva, comprueba el tope por hora y busca duplicados. Todo
 * ocurre DESPUÉS de reservar para que ninguna otra alta del mismo nombre o usuario se
 * cuele entre la comprobación y el POST. Un error revierte también la reserva.
 */
function openReservation(
  input: CreateCustomerInput,
  email: string,
  nameKey: string,
  confirmDuplicate: boolean,
  dependencies: CustomerSyncDependencies
) {
  return dependencies.withBasicCreationTransaction(async (scoped) => {
    const reservation = await scoped.reservations.reserve({ nameKey, email, input })
    if (!reservation) {
      return { blocking: await scoped.reservations.findBlocking({ nameKey, email }) }
    }

    const recent = await scoped.countRecentBasicCreations(email, new Date(Date.now() - BASIC_CREATE_WINDOW_MS))
    if (recent >= BASIC_CREATE_LIMIT) {
      throw createError({
        statusCode: 429,
        statusMessage: `Alcanzaste el límite de ${BASIC_CREATE_LIMIT} clientes nuevos por hora. Intenta más tarde.`,
        data: { code: 'rate_limited', limit: BASIC_CREATE_LIMIT }
      })
    }

    const duplicate = await scoped.findBasicDuplicate(input)

    if (duplicate.kind === 'strong') {
      await scoped.reservations.release(reservation.id, 'released')
      return { existing: duplicate.customer }
    }

    if (duplicate.kind === 'weak' && !confirmDuplicate) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Ya hay clientes con ese nombre. Revisa si es el mismo antes de crear otro.',
        data: { code: 'possible_duplicate', candidates: duplicate.candidates }
      })
    }

    return { reservation }
  })
}

/** Reserva el alta o devuelve el cliente que ya la resuelve; concilia o cierra lo que la bloquea. */
async function acquireReservation(
  input: CreateCustomerInput,
  email: string,
  nameKey: string,
  confirmDuplicate: boolean,
  dependencies: CustomerSyncDependencies
): Promise<{ reservation: CustomerReservation } | { existing: SiigoCustomer }> {
  for (let attempt = 0; attempt < MAX_RESERVATION_ATTEMPTS; attempt++) {
    const outcome = await openReservation(input, email, nameKey, confirmDuplicate, dependencies)
    if (outcome.reservation) return { reservation: outcome.reservation }
    if (outcome.existing) return { existing: outcome.existing }

    const blocking = outcome.blocking
    // La otra alta terminó entre el conflicto y la consulta: se vuelve a reservar.
    if (!blocking) continue

    if (blocking.state === 'posted') {
      const customer = await reconcilePostedReservation(blocking, input, dependencies)
      // Reintento de la misma alta: ese es su cliente. Si no, decide la búsqueda de duplicados.
      if (customer.active !== false && isSameCreation(blocking, email, input)) {
        return { existing: customer }
      }
      continue
    }

    if (isReservationExpired(blocking)) {
      if (await dependencies.reservations.expire(blocking.id)) throw expiredReservationError(blocking.nameKey)
      continue
    }

    if (blocking.userEmail === reservationUserKey(email)) {
      throw busy(429, 'Hay otra alta en curso, intenta en unos segundos.')
    }
    break
  }

  throw busy(409, 'Hay otra alta con ese nombre en curso, intenta en unos segundos.')
}

/**
 * Alta básica (sin factura) idempotente. Con RFC genérico Siigo no rechaza
 * duplicados, así que aquí se evitan con una reserva persistida (outbox); ninguna
 * conexión queda retenida mientras Siigo responde:
 *
 * 0. Tras demasiados intentos fallidos contra Siigo se rechaza sin tocar la base.
 * 1. Transacción corta: reserva única por nombre y por usuario, tope por hora (429) y
 *    duplicados (nombre + teléfono se reutiliza; solo nombre → 409 hasta confirmar).
 * 2. POST a Siigo fuera de toda transacción; al responder, la reserva pasa a `posted`.
 * 3. Transacción corta: cliente local + reserva `confirmed`.
 *
 * Si el paso 3 falla se informa conciliación pendiente y la reserva sigue `posted`:
 * bloquea el nombre y el siguiente intento la concilia por ID, sin otro POST.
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

  let acquired: Awaited<ReturnType<typeof acquireReservation>>
  try {
    acquired = await acquireReservation(input, updatedByEmail, nameKey, options.confirmDuplicate === true, dependencies)
  } catch (error) {
    // Pool agotado o transacción vencida antes del POST: nada se creó en Siigo.
    if (!isError(error) && (error as { code?: unknown } | null)?.code === 'P2028') {
      throw busy(503, 'El sistema está ocupado, intenta en unos segundos.')
    }
    throw error
  }
  if ('existing' in acquired) return { customer: acquired.existing, existing: true }

  const { reservation } = acquired
  let attempted = false
  let posted = false
  let siigoCustomerId: string | undefined
  let marked = false
  /** La reserva debe quedar `posted` con el ID: sin él, repetir el alta enviaría otro POST a Siigo. */
  const markPosted = async (id: string) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        // `false`: la reserva ya no está `pending` (venció u otra alta la cerró): nada que registrar.
        if (await dependencies.reservations.markPosted(reservation.id, id)) marked = true
        return
      } catch (error) {
        // Un fallo de PostgreSQL no anula el alta: se reintenta y, si persiste, el
        // intento final lo registra; la reserva vence sola y queda el aviso al usuario.
        console.error(`[siigo-customers] reservation post failed (intento ${attempt}/3)`, {
          reservationId: reservation.id,
          code: (error as { code?: unknown } | null)?.code
        })
        if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 200))
      }
    }
  }

  try {
    const customer = await synchronizeCustomer(input, updatedByEmail, undefined, {
      ...dependencies,
      request: async (path, requestOptions) => {
        attempted = true
        const response = await dependencies.request(path, requestOptions)
        // Desde aquí el cliente existe en Siigo: la reserva guarda su ID antes que nada más.
        posted = true
        siigoCustomerId = typeof response?.id === 'string' && response.id ? response.id : undefined
        if (siigoCustomerId) await markPosted(siigoCustomerId)
        return response
      },
      persist: (created, createdInput, email, rawPayload) => dependencies.withBasicCreationTransaction(async (scoped) => {
        // `false`: una conciliación simultánea ya guardó este mismo cliente.
        if (await scoped.reservations.confirm(reservation.id, created.id)) {
          await scoped.persist(created, createdInput, email, rawPayload)
        }
      })
    })
    // Un alta nueva confirmada cierra la racha de fallos; reutilizar un cliente no.
    clearBasicCreationFailures(updatedByEmail)
    return { customer, existing: false }
  } catch (error) {
    if (posted) {
      // Con ID la reserva queda `posted` y se concilia después; sin ID no hay qué conciliar.
      if (siigoCustomerId && !marked) await markPosted(siigoCustomerId)
      if (!siigoCustomerId) {
        await settleReservation(reservation.id, 'release', () => dependencies.reservations.release(reservation.id, 'failed'))
      }
      console.error('[siigo-customers] customer created in Siigo but not stored', { reservationId: reservation.id, siigoCustomerId })
      throw error
    }

    const unknown = attempted && isSiigoOutcomeUnknown(error)
    await settleReservation(reservation.id, 'release', () =>
      dependencies.reservations.release(reservation.id, unknown ? 'failed' : 'released'))

    // Un POST que Siigo rechazó o que no respondió no suma al tope por hora.
    if (attempted && countsAsUserFailure(error)) recordBasicCreationFailure(updatedByEmail)
    if (unknown) throw siigoUnconfirmedError(error)
    // `data` de un rechazo de Siigo trae su respuesta completa: al navegador solo va el mensaje.
    if (attempted && isSiigoRejection(error)) throw siigoRejectedError(error)
    throw error
  }
}

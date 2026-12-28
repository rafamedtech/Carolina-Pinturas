import type { Prisma, PrismaClient, SiigoCustomerCreationReservation } from '../../generated/prisma/client'
import type { CreateCustomerInput } from './customer-validation'
import { normalizePhoneDigits } from './siigo-customer-dedup'
import { siigoJson } from './siigo-persistence'

/**
 * Reservas (outbox) del alta básica de clientes. La reserva sustituye a los candados
 * de transacción: los índices únicos parciales de `siigo_customer_creation_reservations`
 * permiten una sola alta abierta por nombre y una en curso por usuario en TODAS las
 * instancias, sin retener una conexión mientras Siigo responde.
 *
 * pending → posted → confirmed. Salidas: `released` (nada se creó en Siigo) y `failed`
 * (resultado sin confirmar: hay que verificar en Siigo).
 */
type ReservationClient = Prisma.TransactionClient | PrismaClient

export type CustomerReservation = Pick<
  SiigoCustomerCreationReservation,
  'id' | 'nameKey' | 'userEmail' | 'state' | 'siigoCustomerId' | 'input' | 'expiresAt'
>

/** Muy por encima de lo que puede tardar un alta (token 15 s + POST 15 s + guardado). */
export const RESERVATION_TTL_MS = 5 * 60 * 1000

export function reservationUserKey(email: string) {
  return email.trim().toLowerCase()
}

/** Lo capturado sin el domicilio, que no forma parte de los datos locales del cliente. */
function reservationInput(input: CreateCustomerInput) {
  const { address: _address, ...stored } = input
  return siigoJson(stored)
}

/**
 * Reserva el nombre y el turno del usuario. `null` si otra alta abierta lo impide
 * (`ON CONFLICT DO NOTHING`: la transacción sigue utilizable). Si la otra reserva aún no
 * hizo COMMIT, PostgreSQL espera a que termine, así que después de reservar ya se ven
 * los clientes que esa alta haya guardado.
 */
export async function reserveBasicCustomerCreation(
  db: ReservationClient,
  request: { nameKey: string, email: string, input: CreateCustomerInput }
): Promise<CustomerReservation | null> {
  const created = await db.siigoCustomerCreationReservation.createManyAndReturn({
    data: [{
      nameKey: request.nameKey,
      userEmail: reservationUserKey(request.email),
      input: reservationInput(request.input),
      expiresAt: new Date(Date.now() + RESERVATION_TTL_MS)
    }],
    skipDuplicates: true
  })
  return created[0] ?? null
}

/** La reserva abierta que impide el alta: primero la del propio usuario, después la del nombre. */
export async function findBlockingReservation(
  db: ReservationClient,
  request: { nameKey: string, email: string }
): Promise<CustomerReservation | null> {
  const userEmail = reservationUserKey(request.email)
  const open = await db.siigoCustomerCreationReservation.findMany({
    where: {
      OR: [
        { userEmail, state: 'pending' },
        { nameKey: request.nameKey, state: { in: ['pending', 'posted'] } }
      ]
    }
  })
  return open.find(row => row.state === 'pending' && row.userEmail === userEmail) ?? open[0] ?? null
}

/** Siigo ya creó el cliente. `false` si la reserva ya no estaba en curso (venció y otra alta la cerró). */
export async function markReservationPosted(db: ReservationClient, id: string, siigoCustomerId: string) {
  const { count } = await db.siigoCustomerCreationReservation.updateMany({
    where: { id, state: 'pending' },
    data: { state: 'posted', siigoCustomerId }
  })
  return count === 1
}

/**
 * Cierra la reserva como guardada. Va ANTES de guardar el cliente y en la misma
 * transacción: el UPDATE bloquea la fila, así que el alta original y una conciliación
 * simultánea no guardan dos veces. `false` si la otra ya terminó.
 */
export async function confirmReservation(db: ReservationClient, id: string, siigoCustomerId: string) {
  const { count } = await db.siigoCustomerCreationReservation.updateMany({
    where: { id, state: { not: 'confirmed' } },
    data: { state: 'confirmed', siigoCustomerId }
  })
  return count === 1
}

/** Libera el nombre y el usuario sin cliente: `released` o `failed` (ver arriba). */
export async function releaseReservation(db: ReservationClient, id: string, state: 'released' | 'failed') {
  await db.siigoCustomerCreationReservation.updateMany({
    where: { id, state: { in: ['pending', 'posted'] } },
    data: { state }
  })
}

export function isReservationExpired(reservation: CustomerReservation, now = Date.now()) {
  return reservation.state === 'pending' && reservation.expiresAt.getTime() <= now
}

/** Cierra una reserva vencida sin respuesta de Siigo. `false` si otra solicitud ya la cerró. */
export async function expireReservation(db: ReservationClient, id: string) {
  const { count } = await db.siigoCustomerCreationReservation.updateMany({
    where: { id, state: 'pending', expiresAt: { lte: new Date() } },
    data: { state: 'failed' }
  })
  return count === 1
}

export function reservedCustomerInput(reservation: CustomerReservation) {
  return reservation.input as unknown as Omit<CreateCustomerInput, 'address'>
}

/** ¿Es el mismo usuario repitiendo la misma alta (nombre reservado y teléfono)? */
export function isSameCreation(reservation: CustomerReservation, email: string, input: CreateCustomerInput) {
  return reservation.userEmail === reservationUserKey(email)
    && normalizePhoneDigits(reservedCustomerInput(reservation).phone) === normalizePhoneDigits(input.phone)
}

/**
 * Altas básicas del usuario en la ventana del tope por hora: guardadas (`siigo_customers`,
 * con `lower(created_by_email) = lower(?)` para el índice) + reservas en vuelo
 * (`pending`/`posted`). El cliente de una `posted` todavía no está en `siigo_customers`;
 * sin sumarlas, dos instancias con 29 altas guardadas podrían terminar en 31. Las
 * `confirmed` no se suman: su cliente ya entró en `siigo_customers` en la misma transacción.
 */
export async function countUserBasicCreations(
  client: Prisma.TransactionClient | PrismaClient,
  email: string,
  since: Date
) {
  const rows = await client.$queryRaw<Array<{ count: bigint | number }>>`
    SELECT count(*) AS count
    FROM siigo_customers
    WHERE lower(created_by_email) = lower(${email})
      AND requires_invoice = false
      AND created_at >= ${since}
  `
  const inFlight = await client.siigoCustomerCreationReservation.count({
    where: {
      userEmail: reservationUserKey(email),
      state: { in: ['pending', 'posted'] },
      createdAt: { gte: since }
    }
  })
  return Number(rows[0]?.count ?? 0) + inFlight
}

import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiigoCustomer } from '../../app/types/siigo'
import type { CreateCustomerInput } from '../../server/utils/customer-validation'
import { basicCustomerDedupName, normalizePhoneDigits, type BasicDuplicateResult } from '../../server/utils/siigo-customer-dedup'
import * as reservations from '../../server/utils/siigo-customer-reservations'
import { createBasicSiigoCustomer, resetBasicCreationFailures } from '../../server/utils/siigo-customer-sync'
import { memoryReservations } from '../support/customer-reservations'

vi.mock('../../server/utils/prisma', () => ({ usePrisma: vi.fn() }))

function input(overrides: Partial<CreateCustomerInput> = {}): CreateCustomerInput {
  return {
    personType: 'Physical',
    name: ['MARÍA', 'LÓPEZ'],
    rfcId: 'XAXX010101000',
    phone: '6641234567',
    internal: { tags: [], requiresInvoice: false },
    address: { street: 'Calle 10 #123', city: { countryCode: 'Mx', stateCode: '02', cityCode: '004' } },
    ...overrides
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** Siigo + PostgreSQL compartidos por todas las «instancias» de una prueba. */
function world() {
  const store = memoryReservations()
  const siigo = new Map<string, { id: string, name: string[], rfc_id: string, phones: Array<{ number: string }> }>()
  const local = new Map<string, SiigoCustomer & { createdBy: string }>()
  const posts = vi.fn()

  /** Cada instancia de Vercel tiene sus propias dependencias; solo comparte Siigo y la base. */
  function instance() {
    const deps = {
      assertInternalCodeAvailable: vi.fn().mockResolvedValue(undefined),
      request: vi.fn(async (path: string, options: { method: string, body?: unknown }) => {
        if (options.method === 'GET') {
          const found = siigo.get(path.split('/').at(-1)!)
          if (!found) throw createError({ statusCode: 404, statusMessage: 'No existe el registro.' })
          return found
        }
        const body = options.body as { name: string[], rfc_id: string, phones?: Array<{ number: string }> }
        posts(body)
        await new Promise(resolve => setTimeout(resolve, 5))
        const created = { id: randomUUID(), name: body.name, rfc_id: body.rfc_id, phones: body.phones ?? [] }
        siigo.set(created.id, created)
        return created
      }),
      persist: vi.fn(async (customer: SiigoCustomer, _input: unknown, email: string) => {
        local.set(customer.id, { ...customer, createdBy: email })
      }),
      invalidate: vi.fn(),
      findBasicDuplicate: vi.fn(async (wanted: CreateCustomerInput): Promise<BasicDuplicateResult> => {
        const same = [...local.values()].filter(row => basicCustomerDedupName(row.name!) === basicCustomerDedupName(wanted.name))
        if (!same.length) return { kind: 'none' }
        const phone = normalizePhoneDigits(wanted.phone)
        const strong = same.find(row => phone && row.phones?.some(item => normalizePhoneDigits(item.number) === phone))
        return strong
          ? { kind: 'strong', customer: strong }
          : { kind: 'weak', candidates: same.map(row => ({ id: row.id, name: row.name!.join(' '), commercialName: null, phone: null })) }
      }),
      countRecentBasicCreations: vi.fn().mockResolvedValue(0),
      customerExists: vi.fn(async (id: string) => local.has(id)),
      withBasicCreationTransaction: vi.fn(),
      reservations: {
        reserve: vi.fn((request: Parameters<typeof reservations.reserveBasicCustomerCreation>[1]) => reservations.reserveBasicCustomerCreation(store.db, request)),
        findBlocking: vi.fn((request: { nameKey: string, email: string }) => reservations.findBlockingReservation(store.db, request)),
        markPosted: vi.fn((id: string, siigoId: string) => reservations.markReservationPosted(store.db, id, siigoId)),
        confirm: vi.fn((id: string, siigoId: string) => reservations.confirmReservation(store.db, id, siigoId)),
        release: vi.fn((id: string, state: 'released' | 'failed') => reservations.releaseReservation(store.db, id, state)),
        expire: vi.fn((id: string) => reservations.expireReservation(store.db, id))
      }
    }
    deps.withBasicCreationTransaction.mockImplementation((run: (scoped: typeof deps) => Promise<unknown>) =>
      store.transaction(() => run(deps)))
    return deps
  }

  return { store, siigo, local, posts, instance }
}

beforeEach(() => {
  resetBasicCreationFailures()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('altas concurrentes en instancias distintas', () => {
  it('altas concurrentes con el mismo nombre: un solo cliente en Siigo y una sola reserva abierta', async () => {
    const { store, siigo, posts, instance } = world()
    const openDuringPost: number[] = []
    posts.mockImplementation(() => openDuringPost.push(store.open().length))

    const settled = await Promise.allSettled([
      createBasicSiigoCustomer(input(), 'ventas@example.com', {}, instance()),
      createBasicSiigoCustomer(input({ name: ['maria', 'lopez'] }), 'otro@example.com', {}, instance())
    ])

    expect(openDuringPost).toEqual([1])
    expect(settled.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect((settled[1] as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409, data: { code: 'busy' } })
    expect(posts).toHaveBeenCalledOnce()
    expect(siigo.size).toBe(1)
    expect(store.open()).toHaveLength(0)

    // Al reintentar, la segunda obtiene el cliente ya creado.
    await expect(createBasicSiigoCustomer(input(), 'otro@example.com', {}, instance())).resolves.toMatchObject({ existing: true })
    expect(posts).toHaveBeenCalledOnce()
  })

  it('altas concurrentes: tampoco se duplica mientras Siigo ya respondió y falta guardar el cliente', async () => {
    const { store, siigo, posts, instance } = world()
    const slow = instance()
    const reached = deferred()
    const resume = deferred()
    const confirm = slow.withBasicCreationTransaction.getMockImplementation()!
    slow.withBasicCreationTransaction
      .mockImplementationOnce(confirm)
      .mockImplementationOnce(async (run) => {
        reached.resolve()
        await resume.promise
        return confirm(run)
      })

    const first = createBasicSiigoCustomer(input(), 'ventas@example.com', {}, slow)
    await reached.promise
    expect(store.open()).toMatchObject([{ state: 'posted' }])

    const second = await createBasicSiigoCustomer(input(), 'otro@example.com', {}, instance())
    resume.resolve()

    expect(second.existing).toBe(true)
    expect((await first).customer.id).toBe(second.customer.id)
    expect(posts).toHaveBeenCalledOnce()
    expect(siigo.size).toBe(1)
    // La conciliación ya lo guardó: el alta original no lo guarda otra vez.
    expect(slow.persist).not.toHaveBeenCalled()
  })

  it('altas concurrentes del mismo usuario con nombres distintos: una a la vez (429 busy)', async () => {
    const { posts, instance } = world()
    const settled = await Promise.allSettled([
      createBasicSiigoCustomer(input(), 'ventas@example.com', {}, instance()),
      createBasicSiigoCustomer(input({ name: ['PEDRO', 'RUIZ'] }), 'Ventas@Example.com', {}, instance())
    ])

    expect((settled[1] as PromiseRejectedResult).reason).toMatchObject({ statusCode: 429, data: { code: 'busy' } })
    expect(posts).toHaveBeenCalledOnce()
  })

  it('usuarios y nombres distintos no se estorban', async () => {
    const { posts, instance } = world()
    const deps = instance()
    await Promise.all([
      createBasicSiigoCustomer(input(), 'ventas@example.com', {}, deps),
      createBasicSiigoCustomer(input({ name: ['PEDRO', 'RUIZ'] }), 'otro@example.com', {}, deps)
    ])
    expect(posts).toHaveBeenCalledTimes(2)
  })
})

describe('reserva huérfana: Siigo creó el cliente y no se guardó aquí', () => {
  async function orphan(overrides: Partial<CreateCustomerInput> = {}) {
    const shared = world()
    const broken = shared.instance()
    broken.persist.mockRejectedValue(new Error('Connection terminated'))
    const error = await createBasicSiigoCustomer(input(overrides), 'ventas@example.com', {}, broken).catch(e => e)
    const id = [...shared.siigo.keys()][0]!
    expect(error).toMatchObject({ statusCode: 500, data: { siigoCustomerId: id, synchronization: 'pending' } })
    expect(shared.store.open()).toMatchObject([{ state: 'posted', siigoCustomerId: id }])
    return { ...shared, id }
  }

  it('huérfana: repetir el alta recupera el ID, guarda el cliente y no lo duplica en Siigo', async () => {
    const { store, siigo, local, posts, instance, id } = await orphan()
    const deps = instance()

    const result = await createBasicSiigoCustomer(input(), 'ventas@example.com', {}, deps)

    expect(result).toMatchObject({ existing: true, customer: { id } })
    expect(deps.request.mock.calls.map(call => [call[0], call[1].method])).toEqual([[`/v1/customers/${id}`, 'GET']])
    expect(local.get(id)).toMatchObject({ createdBy: 'ventas@example.com' })
    expect(posts).toHaveBeenCalledOnce()
    expect(siigo.size).toBe(1)
    expect(store.rows).toMatchObject([{ state: 'confirmed', siigoCustomerId: id }])
  })

  it('huérfana sin teléfono: el mismo usuario recibe su cliente, no la advertencia de duplicado', async () => {
    const { posts, instance, id } = await orphan({ phone: undefined })

    await expect(createBasicSiigoCustomer(input({ phone: undefined }), 'ventas@example.com', {}, instance()))
      .resolves.toMatchObject({ existing: true, customer: { id } })
    expect(posts).toHaveBeenCalledOnce()
  })

  it('huérfana de otro usuario con otro teléfono: se guarda y la nueva alta pide confirmar el duplicado', async () => {
    const { local, posts, instance, id } = await orphan()

    await expect(createBasicSiigoCustomer(input({ phone: '6649999999' }), 'otro@example.com', {}, instance()))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'possible_duplicate', candidates: [{ id }] } })
    expect(local.get(id)?.createdBy).toBe('ventas@example.com')
    expect(posts).toHaveBeenCalledOnce()
  })

  it('huérfana que «Actualizar» ya trajo: solo se cierra, sin pisar sus datos internos', async () => {
    const { store, siigo, local, instance, id } = await orphan()
    local.set(id, { ...siigo.get(id)!, createdBy: 'sincronización' } as never)
    const deps = instance()

    await expect(createBasicSiigoCustomer(input(), 'ventas@example.com', {}, deps)).resolves.toMatchObject({ customer: { id } })
    expect(deps.persist).not.toHaveBeenCalled()
    expect(store.open()).toHaveLength(0)
  })

  it('huérfana que ya no existe en Siigo: avisa una vez y el reintento la crea de nuevo', async () => {
    const { store, siigo, posts, instance, id } = await orphan()
    siigo.delete(id)

    // Un 404 no reenvía el POST en la misma solicitud: podría duplicar si fuera erróneo.
    await expect(createBasicSiigoCustomer(input(), 'ventas@example.com', {}, instance()))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'siigo_unconfirmed' } })
    expect(posts).toHaveBeenCalledOnce()
    expect(store.rows.map(row => row.state)).toEqual(['failed'])

    // El siguiente intento ya parte de cero y crea el cliente.
    await expect(createBasicSiigoCustomer(input(), 'ventas@example.com', {}, instance()))
      .resolves.toMatchObject({ existing: false })
    expect(posts).toHaveBeenCalledTimes(2)
  })

  it('huérfana con Siigo caído: sigue pendiente de conciliar y no se envía otro POST', async () => {
    const { store, posts, instance, id } = await orphan()
    const deps = instance()
    deps.request.mockRejectedValue(createError({ statusCode: 502, statusMessage: 'Siigo no pudo completar la consulta.' }))

    await expect(createBasicSiigoCustomer(input(), 'ventas@example.com', {}, deps))
      .rejects.toMatchObject({ statusCode: 500, data: { siigoCustomerId: id, synchronization: 'pending' } })
    expect(store.open()).toMatchObject([{ state: 'posted' }])
    expect(posts).toHaveBeenCalledOnce()
  })

  it('huérfana: no impide al usuario crear otros clientes', async () => {
    const { instance } = await orphan()

    await expect(createBasicSiigoCustomer(input({ name: ['PEDRO', 'RUIZ'] }), 'ventas@example.com', {}, instance()))
      .resolves.toMatchObject({ existing: false })
  })

  it('huérfana del mismo usuario con otro nombre cuenta para el tope por hora (carrera entre instancias)', async () => {
    const { store, posts } = await orphan()

    // El conteo real: 29 guardadas + la reserva `posted` en vuelo = 30.
    const client = {
      $queryRaw: vi.fn(async () => [{ count: 29 }]),
      siigoCustomerCreationReservation: {
        count: vi.fn(async ({ where }: { where: { userEmail: string, state: { in: string[] } } }) =>
          store.rows.filter(row => row.userEmail === where.userEmail && where.state.in.includes(row.state)).length)
      }
    } as never

    // Sin sumar la reserva en vuelo, dos instancias con 29 altas guardadas
    // podrían terminar en 31 clientes.
    await expect(reservations.countUserBasicCreations(client, 'Ventas@Example.com', new Date(Date.now() - 60 * 60 * 1000)))
      .resolves.toBe(30)
    expect(posts).toHaveBeenCalledOnce()
  })

  it('huérfana con código interno en conflicto: un 409 la deja conciliable y corregirlo la termina', async () => {
    const { store, posts, instance, id } = await orphan()
    const first = instance()
    first.assertInternalCodeAvailable.mockImplementation(async (code?: string) => {
      if (code === 'X') throw createError({ statusCode: 409, statusMessage: 'El código interno ya pertenece a otro cliente.' })
    })

    // El 409 sale tal cual al usuario y la reserva sigue `posted` (no se pierde el ID).
    await expect(createBasicSiigoCustomer(
      input({ internal: { code: 'X', tags: [], requiresInvoice: false } }),
      'ventas@example.com',
      {},
      first
    )).rejects.toMatchObject({ statusCode: 409, statusMessage: 'El código interno ya pertenece a otro cliente.' })
    expect(posts).toHaveBeenCalledOnce()
    expect(store.open()).toMatchObject([{ state: 'posted', siigoCustomerId: id }])

    // Reintentar con el código corregido termina la conciliación.
    await expect(createBasicSiigoCustomer(
      input({ internal: { code: 'Y', tags: [], requiresInvoice: false } }),
      'ventas@example.com',
      {},
      instance()
    )).resolves.toMatchObject({ existing: true, customer: { id } })
    expect(store.open()).toHaveLength(0)
  })
})

describe('reserva vencida sin respuesta (la instancia murió durante el alta)', () => {
  async function abandoned(ageMs: number) {
    const shared = world()
    await reservations.reserveBasicCustomerCreation(shared.store.db, { nameKey: 'MARIA LOPEZ', email: 'ventas@example.com', input: input() })
    shared.store.rows[0]!.expiresAt = new Date(Date.now() + reservations.RESERVATION_TTL_MS - ageMs)
    return shared
  }

  it('vencida: avisa una vez que hay que verificar en Siigo y después permite el alta', async () => {
    const { store, posts, instance } = await abandoned(reservations.RESERVATION_TTL_MS)

    const error = await createBasicSiigoCustomer(input(), 'otro@example.com', {}, instance()).catch(e => e)
    expect(error).toMatchObject({ statusCode: 409, data: { code: 'siigo_unconfirmed' } })
    expect(error.statusMessage).toContain('MARIA LOPEZ')
    expect(posts).not.toHaveBeenCalled()
    expect(store.rows).toMatchObject([{ state: 'failed' }])

    await expect(createBasicSiigoCustomer(input(), 'otro@example.com', {}, instance())).resolves.toMatchObject({ existing: false })
  })

  it('aún vigente: responde busy y no la cierra', async () => {
    const { store, posts, instance } = await abandoned(0)

    await expect(createBasicSiigoCustomer(input(), 'otro@example.com', {}, instance()))
      .rejects.toMatchObject({ statusCode: 409, data: { code: 'busy' } })
    expect(store.rows).toMatchObject([{ state: 'pending' }])
    expect(posts).not.toHaveBeenCalled()
  })
})

describe('datos de la reserva', () => {
  it('no guarda el domicilio y normaliza el correo', async () => {
    const store = memoryReservations()
    const reservation = await reservations.reserveBasicCustomerCreation(store.db, { nameKey: 'MARIA LOPEZ', email: ' Ventas@Example.com ', input: input() })

    expect(reservation).toMatchObject({ userEmail: 'ventas@example.com', state: 'pending' })
    expect(JSON.stringify(reservation!.input)).not.toContain('Calle 10')
    expect(reservation!.input).toMatchObject({ phone: '6641234567', internal: { requiresInvoice: false } })
  })
})

describe('registrar `posted` con fallos de PostgreSQL', () => {
  it('fallos transitorios se reintentan: el ID se conserva y el alta termina confirmada', async () => {
    const { store, posts, instance } = world()
    const deps = instance()
    const realMarkPosted = deps.reservations.markPosted.getMockImplementation()!
    let attempts = 0
    deps.reservations.markPosted.mockImplementation(async (id: string, siigoId: string) => {
      attempts += 1
      if (attempts <= 2) throw new Error('conexión perdida')
      return realMarkPosted(id, siigoId)
    })

    await expect(createBasicSiigoCustomer(input(), 'ventas@example.com', {}, deps))
      .resolves.toMatchObject({ existing: false })
    expect(posts).toHaveBeenCalledOnce()
    expect(attempts).toBe(3)
    expect(store.rows).toMatchObject([{ state: 'confirmed' }])
  })
})

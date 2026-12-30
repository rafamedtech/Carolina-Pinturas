import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '../../generated/prisma/client'
import type { CreateCustomerInput } from '../../server/utils/customer-validation'

const { PrismaPg } = createRequire(import.meta.url)('@prisma/adapter-pg') as typeof import('@prisma/adapter-pg')

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), siigo: vi.fn() }))
const currentClient = new AsyncLocalStorage<PrismaClient>()
vi.mock('../../server/utils/prisma', () => ({ usePrisma: mocks.getPrisma }))
vi.mock('../../server/utils/siigo', () => ({ siigoRequest: mocks.siigo }))
vi.mock('../../server/utils/siigo-catalog', () => ({ invalidateSiigoCatalog: vi.fn() }))

// Opcional y solo local: no lee DATABASE_URL ni credenciales de Siigo.
//   CUSTOMER_RESERVATIONS_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres bun run test:customer-reservations-db
const url = process.env.CUSTOMER_RESERVATIONS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('reservas del alta básica: PostgreSQL real con Siigo simulado', () => {
  const run = randomUUID().slice(0, 8).toUpperCase()
  const users = [`ventas-${run}@example.test`, `otro-${run}@example.test`].map(email => email.toLowerCase())
  const clients: PrismaClient[] = []
  const siigo = new Map<string, Record<string, unknown>>()
  let posts = 0
  let testNumber = 0
  let name: string[]
  let nameKey: string

  /** Cada instancia de Vercel: módulos propios (sin memoria compartida) y su propio pool de 3 conexiones. */
  async function instance(index: number) {
    vi.resetModules()
    const { createBasicSiigoCustomer } = await import('../../server/utils/siigo-customer-sync')
    return (email: string, input: CreateCustomerInput, options = {}) =>
      currentClient.run(clients[index]!, () => createBasicSiigoCustomer(input, email, options))
  }

  function input(phone: string | undefined = '6641234567'): CreateCustomerInput {
    return {
      personType: 'Physical',
      name,
      rfcId: 'XAXX010101000',
      email: 'xaxx010101000@sincorreo.mx',
      phone,
      internal: { tags: [], requiresInvoice: false },
      address: { street: 'Calle 10 #123', city: { countryCode: 'Mx', stateCode: '02', cityCode: '004' } }
    }
  }

  const rows = () => clients[0]!.siigoCustomerCreationReservation.findMany({ where: { nameKey }, orderBy: { createdAt: 'asc' } })
  const stored = () => clients[0]!.siigoCustomer.findMany({ where: { displayName: name.join(' ') } })

  beforeAll(async () => {
    const target = new URL(url!)
    if (!['127.0.0.1', 'localhost'].includes(target.hostname) || target.port !== '55322') {
      throw new Error('Usa el Supabase local de Pinturas (127.0.0.1:55322).')
    }
    for (let i = 0; i < 2; i++) {
      clients.push(new PrismaClient({ adapter: new PrismaPg({ connectionString: url!, max: 3 }) }))
    }
  })

  beforeEach(() => {
    testNumber += 1
    name = ['MARÍA', `PRUEBA ${run} ${testNumber}`]
    nameKey = `MARIA PRUEBA ${run} ${testNumber}`
    posts = 0
    siigo.clear()
    mocks.getPrisma.mockImplementation(() => currentClient.getStore())
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.siigo.mockImplementation(async (path: string, options: { method: string, body?: Record<string, unknown> }) => {
      if (options.method === 'GET') {
        const found = siigo.get(path.split('/').at(-1)!)
        if (!found) throw createError({ statusCode: 404, statusMessage: 'No existe el registro.' })
        return found
      }
      posts += 1
      await new Promise(resolve => setTimeout(resolve, 150))
      const id = randomUUID()
      siigo.set(id, { type: 'Customer', active: true, ...options.body, id })
      return siigo.get(id)
    })
  })

  afterAll(async () => {
    const [db] = clients
    if (!db) return
    // Solo lo creado por esta ejecución (correos y nombres con su identificador).
    await db.siigoCustomer.deleteMany({ where: { displayName: { contains: `PRUEBA ${run}` } } })
    await db.siigoCustomerCreationReservation.deleteMany({ where: { userEmail: { in: users } } })
    await Promise.all(clients.map(client => client.$disconnect()))
  })

  it('concurrentes: dos instancias con el mismo nombre crean un solo cliente y una sola reserva abierta', async () => {
    const [a, b] = [await instance(0), await instance(1)]
    const settling = Promise.allSettled([a(users[0]!, input()), b(users[1]!, input())])
    await vi.waitFor(() => expect(posts).toBe(1))
    expect((await rows()).filter(row => ['pending', 'posted'].includes(row.state))).toHaveLength(1)

    const settled = await settling
    expect(settled.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(settled.find(result => result.status === 'rejected')).toMatchObject({ reason: { statusCode: 409, data: { code: 'busy' } } })
    expect(posts).toBe(1)
    expect(await stored()).toHaveLength(1)
    expect(await rows()).toMatchObject([{ state: 'confirmed' }])
  })

  it('concurrentes: diez reservas simultáneas del mismo nombre dejan una sola abierta', async () => {
    const { reserveBasicCustomerCreation } = await import('../../server/utils/siigo-customer-reservations')
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      clients[i % 2]!.$transaction(tx => reserveBasicCustomerCreation(tx, { nameKey, email: `${i}-${users[0]}`, input: input() }))))

    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await rows()).toHaveLength(1)
    await clients[0]!.siigoCustomerCreationReservation.deleteMany({ where: { nameKey } })
  })

  it('la base rechaza una segunda reserva abierta y un `posted` sin ID aunque el código falle', async () => {
    const db = clients[0]!
    const data = { nameKey, input: {}, expiresAt: new Date(Date.now() + 60_000) }
    const first = await db.siigoCustomerCreationReservation.create({ data: { ...data, userEmail: users[0]! } })
    await expect(db.siigoCustomerCreationReservation.update({ where: { id: first.id }, data: { state: 'posted' } })).rejects.toThrow()
    await db.siigoCustomerCreationReservation.update({ where: { id: first.id }, data: { state: 'posted', siigoCustomerId: randomUUID() } })
    await expect(db.siigoCustomerCreationReservation.create({ data: { ...data, userEmail: users[1]! } })).rejects.toMatchObject({ code: 'P2002' })
    await db.siigoCustomerCreationReservation.update({ where: { id: first.id }, data: { state: 'released' } })
  })

  it('no retiene conexiones mientras Siigo responde', async () => {
    const create = await instance(0)
    const creating = create(users[0]!, input())
    await vi.waitFor(() => expect(posts).toBe(1))
    const open = await clients[1]!.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) AS count FROM pg_stat_activity
      WHERE datname = current_database() AND state LIKE 'idle in transaction%'
        AND query ILIKE '%siigo_customer%'`
    expect(Number(open[0]!.count)).toBe(0)
    await creating
  })

  it('huérfana: tras fallar el guardado, repetir el alta la concilia por ID sin otro POST', async () => {
    const create = await instance(0)
    const db = clients[0]!
    // Falla real de PostgreSQL en la transacción de confirmación (no en la reserva).
    await db.$executeRawUnsafe(`ALTER TABLE siigo_customers ADD CONSTRAINT prueba_reservas_${run.toLowerCase()} CHECK (display_name <> '${name.join(' ')}') NOT VALID`)
    try {
      await expect(create(users[0]!, input(undefined))).rejects.toMatchObject({ statusCode: 500, data: { synchronization: 'pending' } })
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE siigo_customers DROP CONSTRAINT prueba_reservas_${run.toLowerCase()}`)
    }
    const [id] = [...siigo.keys()]
    expect(await rows()).toMatchObject([{ state: 'posted', siigoCustomerId: id }])
    expect(await stored()).toHaveLength(0)

    await expect(create(users[0]!, input(undefined))).resolves.toMatchObject({ existing: true, customer: { id } })
    expect(posts).toBe(1)
    expect(await stored()).toMatchObject([{ id, requiresInvoice: false, createdByEmail: users[0] }])
    expect(await rows()).toMatchObject([{ state: 'confirmed' }])
  })

  it('coincidencia débil revierte la reserva y no bloquea el nombre', async () => {
    const create = await instance(0)
    await create(users[0]!, input())
    await expect(create(users[0]!, input('6649999999'))).rejects.toMatchObject({ data: { code: 'possible_duplicate' } })
    await expect(create(users[0]!, input('6649999999'), { confirmDuplicate: true })).resolves.toMatchObject({ existing: false })
    expect((await rows()).map(row => row.state)).toEqual(['confirmed', 'confirmed'])
  })
})

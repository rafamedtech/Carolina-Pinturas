import { createError } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreateCustomerInput } from '../../server/utils/customer-validation'
import {
  BASIC_CREATE_FAILURE_LIMIT,
  BASIC_CREATE_FAILURE_WINDOW_MS,
  BASIC_CREATE_LIMIT,
  createBasicSiigoCustomer,
  createSynchronizedSiigoCustomer,
  resetBasicCreationFailures,
  updateSynchronizedSiigoCustomer
} from '../../server/utils/siigo-customer-sync'
import { markSiigoOutcomeUnknown } from '../../server/utils/siigo-errors'
import type { BasicDuplicateResult } from '../../server/utils/siigo-customer-dedup'
import type { CustomerReservation } from '../../server/utils/siigo-customer-reservations'
import { usePrisma } from '../../server/utils/prisma'

vi.mock('../../server/utils/prisma', () => ({ usePrisma: vi.fn() }))

const customerId = '6b6ceb28-b2eb-4b98-b3dd-26648a933c81'

function input(): CreateCustomerInput {
  return {
    personType: 'Moral',
    name: ['Pinturas Industriales SA de CV'],
    rfcId: 'PIN900101AB1',
    commercialName: 'Pinturas Industriales',
    active: true,
    internal: { code: 'CLI-001', notes: 'Cuenta de mayoreo', tags: ['mayoreo'] },
    address: {
      street: 'Calle 5',
      city: { countryCode: 'MX', stateCode: '02', cityCode: '001' }
    }
  }
}

const reservationId = '0b0d2f0e-3f0b-4c55-9a55-7b2f4a3f1c11'

function reservation(overrides: { nameKey?: string, email?: string, state?: string } = {}): CustomerReservation {
  return {
    id: reservationId,
    nameKey: overrides.nameKey ?? 'MARIA LOPEZ',
    userEmail: (overrides.email ?? 'ventas@example.com').toLowerCase(),
    state: overrides.state ?? 'pending',
    siigoCustomerId: null,
    input: {},
    expiresAt: new Date(Date.now() + 60_000)
  }
}

/** Otra alta abierta impide reservar. */
function blockedBy(deps: ReturnType<typeof dependencies>, blocking: CustomerReservation) {
  deps.reservations.reserve.mockResolvedValue(null)
  deps.reservations.findBlocking.mockResolvedValue(blocking)
}

function dependencies() {
  const deps = {
    assertInternalCodeAvailable: vi.fn().mockResolvedValue(undefined),
    request: vi.fn().mockResolvedValue({
      id: customerId,
      name: 'Pinturas Industriales SA de CV',
      rfc_id: 'PIN900101AB1'
    }),
    persist: vi.fn().mockResolvedValue(undefined),
    invalidate: vi.fn(),
    findBasicDuplicate: vi.fn<() => Promise<BasicDuplicateResult>>().mockResolvedValue({ kind: 'none' }),
    countRecentBasicCreations: vi.fn().mockResolvedValue(0),
    customerExists: vi.fn().mockResolvedValue(false),
    withBasicCreationTransaction: vi.fn(),
    reservations: {
      reserve: vi.fn(async (request: { nameKey: string, email: string }): Promise<CustomerReservation | null> => reservation(request)),
      findBlocking: vi.fn<() => Promise<CustomerReservation | null>>().mockResolvedValue(null),
      markPosted: vi.fn().mockResolvedValue(true),
      confirm: vi.fn().mockResolvedValue(true),
      release: vi.fn().mockResolvedValue(undefined),
      expire: vi.fn().mockResolvedValue(true)
    }
  }
  // La transacción real es corta (reservar o confirmar); en la prueba solo ejecuta `run` con las mismas dependencias.
  deps.withBasicCreationTransaction.mockImplementation((run: (scoped: typeof deps) => unknown) => run(deps))
  return deps
}

function basicInput(): CreateCustomerInput {
  return {
    personType: 'Physical',
    name: ['MARÍA', 'LÓPEZ'],
    rfcId: 'XAXX010101000',
    email: 'xaxx010101000@sincorreo.mx',
    phone: '6641234567',
    internal: { tags: [], requiresInvoice: false },
    address: {
      street: 'Calle 10 #123',
      city: { countryCode: 'Mx', stateCode: '02', cityCode: '004' }
    }
  }
}

describe('sincronización de clientes Siigo/PostgreSQL', () => {
  beforeEach(() => {
    resetBasicCreationFailures()
    vi.restoreAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  it('crea primero en Siigo y confirma el mismo cliente en PostgreSQL', async () => {
    const deps = dependencies()

    const customer = await createSynchronizedSiigoCustomer(input(), 'admin@example.com', deps)

    expect(deps.assertInternalCodeAvailable).toHaveBeenCalledWith('CLI-001', undefined)
    expect(deps.request).toHaveBeenCalledWith('/v1/customers', {
      method: 'POST',
      body: expect.objectContaining({
        person_type: 'Moral',
        rfc_id: 'PIN900101AB1',
        commercial_name: 'Pinturas Industriales'
      })
    })
    expect(deps.invalidate).toHaveBeenCalledOnce()
    expect(deps.persist).toHaveBeenCalledWith(
      expect.objectContaining({ id: customerId, name: ['Pinturas Industriales SA de CV'] }),
      input(),
      'admin@example.com',
      expect.objectContaining({ id: customerId })
    )
    expect(customer.id).toBe(customerId)
  })

  it('actualiza con PUT y el payload completo antes de persistir localmente', async () => {
    const deps = dependencies()
    deps.request
      .mockResolvedValueOnce({
        id: customerId,
        name: 'Pinturas Industriales SA de CV',
        person_type: 'Moral',
        address: {
          city: { country_code: 'US', state_code: '5', city_code: '2' }
        }
      })
      .mockResolvedValueOnce({
        id: customerId,
        name: 'Pinturas Industriales SA de CV',
        rfc_id: 'PIN900101AB1',
        address: {
          street: 'Calle 5',
          city: { country_code: 'Mx', state_code: '02', city_code: '001' }
        }
      })
      .mockResolvedValueOnce({
        id: customerId,
        name: 'Pinturas Industriales SA de CV',
        rfc_id: 'PIN900101AB1',
        address: {
          street: 'Calle 5',
          city: { country_code: 'Mx', state_code: '02', city_code: '001' }
        }
      })

    await updateSynchronizedSiigoCustomer(customerId, input(), 'admin@example.com', deps)

    expect(deps.assertInternalCodeAvailable).toHaveBeenCalledWith('CLI-001', customerId)
    expect(deps.request).toHaveBeenNthCalledWith(1, `/v1/customers/${customerId}`, {
      method: 'GET'
    })
    expect(deps.request).toHaveBeenCalledWith(`/v1/customers/${customerId}`, {
      method: 'PUT',
      body: expect.objectContaining({
        person_type: 'Moral',
        rfc_id: 'PIN900101AB1',
        name: 'Pinturas Industriales SA de CV',
        address: expect.objectContaining({
          address: 'Calle 5',
          street: 'Calle 5',
          city: { country_code: 'Mx', state_code: '02', city_code: '001' }
        })
      })
    })
    expect(deps.request).toHaveBeenNthCalledWith(3, `/v1/customers/${customerId}`, {
      method: 'GET'
    })
    expect(deps.persist).toHaveBeenCalledOnce()
  })

  it('envía dirección con Mx al PUT de un Supplier existente que no tiene país', async () => {
    const deps = dependencies()
    deps.request
      .mockResolvedValueOnce({
        id: customerId,
        name: ['Rafael', 'Amed Valenzuela González'],
        type: 'Supplier',
        person_type: 'Physical',
        address: {
          city: { city_code: '4', city_name: 'Tijuana' }
        }
      })
      .mockResolvedValueOnce({
        id: customerId,
        name: ['Rafael', 'Amed Valenzuela González'],
        type: 'Supplier',
        person_type: 'Physical',
        address: {
          street: 'Calle 5',
          city: { country_code: 'Mx', state_code: '02', city_code: '001' }
        }
      })
      .mockResolvedValueOnce({
        id: customerId,
        name: ['Rafael', 'Amed Valenzuela González'],
        type: 'Supplier',
        person_type: 'Physical',
        address: {
          street: 'Calle 5',
          city: { country_code: 'Mx', state_code: '02', city_code: '001' }
        }
      })

    const physicalInput = {
      ...input(),
      personType: 'Physical' as const,
      name: ['Rafael', 'Amed Valenzuela González'],
      rfcId: 'VAGR8902073DA'
    }

    await updateSynchronizedSiigoCustomer(customerId, physicalInput, 'admin@example.com', deps)

    const putCall = deps.request.mock.calls[1]
    expect(putCall?.[1]).toMatchObject({
      method: 'PUT',
      body: {
        type: 'Supplier',
        person_type: 'Physical'
      }
    })
    expect(putCall?.[1].body).toMatchObject({
      address: {
        address: 'Calle 5',
        street: 'Calle 5',
        city: { country_code: 'Mx', state_code: '02', city_code: '001' }
      }
    })
    expect(putCall?.[1].body).not.toHaveProperty('contacts')
  })

  it.each([21, 100, 256])('el PUT con una calle de %i caracteres nunca supera los 20 de Siigo y se muestra lo que Siigo guardó', async (length) => {
    const deps = dependencies()
    const longStreet = 'CALLE DE LOS INSURGENTES NORTE '.repeat(9).slice(0, length).trim()
    const siigoStreet = 'CALLE INSURGENTES'
    const siigoCustomer = {
      id: customerId,
      name: 'Pinturas Industriales SA de CV',
      address: { street: siigoStreet, city: { country_code: 'Mx', state_code: '02', city_code: '001' } }
    }
    deps.request
      .mockResolvedValueOnce({ id: customerId, name: 'Pinturas Industriales SA de CV', person_type: 'Moral' })
      .mockResolvedValueOnce(siigoCustomer)
      .mockResolvedValueOnce(siigoCustomer)

    const result = await updateSynchronizedSiigoCustomer(customerId, {
      ...input(),
      address: { ...input().address, street: longStreet }
    }, 'admin@example.com', deps)

    const body = deps.request.mock.calls[1]?.[1].body as { address: { address: string, street: string } }
    expect(body.address.street.length).toBeLessThanOrEqual(20)
    expect(body.address.address).toBe(longStreet)
    // Lo mostrado es el GET posterior de Siigo, nunca el texto largo escrito.
    expect(result.address?.street).toBe(siigoStreet)
  })

  it('abrevia una calle larga para el PUT y responde con el valor vigente de Siigo (no el escrito)', async () => {
    const deps = dependencies()
    const customerWithFullAddress = {
      ...input(),
      address: {
        ...input().address,
        street: 'BOULEVARD (BLVD.) MANUEL J. CLOUTHIER',
        exteriorNumber: '22216',
        colony: 'Ampliación Guaycura',
        postalCode: '22214'
      }
    }

    deps.request
      .mockResolvedValueOnce({
        id: customerId,
        name: 'Pinturas Industriales SA de CV',
        person_type: 'Moral'
      })
      .mockResolvedValueOnce({
        id: customerId,
        name: 'Pinturas Industriales SA de CV',
        address: {
          street: 'BLVD MAN. CLOUTHIER',
          exterior_number: '22216',
          colony: 'Ampliación Guaycura',
          postal_code: '22214',
          city: { country_code: 'Mx', state_code: '02', city_code: '001' }
        }
      })
      .mockResolvedValueOnce({
        id: customerId,
        name: 'Pinturas Industriales SA de CV',
        address: {
          street: 'BLVD MAN. CLOUTHIER',
          exterior_number: '22216',
          colony: 'Ampliación Guaycura',
          postal_code: '22214',
          city: { country_code: 'Mx', state_code: '02', city_code: '001' }
        }
      })

    await expect(updateSynchronizedSiigoCustomer(
      customerId,
      customerWithFullAddress,
      'admin@example.com',
      deps
    )).resolves.toMatchObject({
      address: { street: 'BLVD MAN. CLOUTHIER' }
    })

    expect(deps.request).toHaveBeenCalledTimes(3)
    expect(deps.request.mock.calls[1]?.[1].body).toMatchObject({
      address: {
        address: 'BOULEVARD (BLVD.) MANUEL J. CLOUTHIER',
        street: 'BLVD MAN. CLOUTHIER'
      }
    })
    expect(deps.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        address: expect.objectContaining({
          street: 'BLVD MAN. CLOUTHIER'
        })
      }),
      customerWithFullAddress,
      'admin@example.com',
      expect.any(Object)
    )
  })

  it('usa y persiste la representación devuelta por Siigo sin mezclar el domicilio local', async () => {
    const deps = dependencies()
    deps.request
      .mockResolvedValueOnce({
        id: customerId,
        name: 'Pinturas Industriales SA de CV',
        person_type: 'Moral'
      })
      .mockResolvedValueOnce({
        id: customerId,
        name: 'Pinturas Industriales SA de CV',
        address: {
          street: 'Calle 5',
          city: { country_code: 'Mx', state_code: '02', city_code: '001' }
        }
      })
      .mockResolvedValueOnce({
        id: customerId,
        name: 'Pinturas Industriales SA de CV',
        address: {
          street: 'Otra calle',
          city: { country_code: 'Mx', state_code: '2', city_code: '1' }
        }
      })

    await expect(updateSynchronizedSiigoCustomer(
      customerId,
      input(),
      'admin@example.com',
      deps
    )).resolves.toMatchObject({
      address: { street: 'Otra calle' }
    })

    expect(deps.request).toHaveBeenCalledTimes(3)
    expect(deps.persist).toHaveBeenCalledWith(
      expect.objectContaining({ address: expect.objectContaining({ street: 'Otra calle' }) }),
      input(),
      'admin@example.com',
      expect.any(Object)
    )
  })

  it('no toca PostgreSQL cuando Siigo rechaza la mutación', async () => {
    const deps = dependencies()
    deps.request.mockRejectedValueOnce(new Error('Siigo rechazó el cliente'))

    await expect(createSynchronizedSiigoCustomer(input(), 'admin@example.com', deps))
      .rejects.toThrow('Siigo rechazó el cliente')
    expect(deps.persist).not.toHaveBeenCalled()
    expect(deps.invalidate).not.toHaveBeenCalled()
  })

  it('no ejecuta el PUT si no puede consultar primero el cliente vigente', async () => {
    const deps = dependencies()
    deps.request.mockRejectedValueOnce(new Error('No se pudo consultar el cliente'))

    await expect(updateSynchronizedSiigoCustomer(customerId, input(), 'admin@example.com', deps))
      .rejects.toThrow('No se pudo consultar el cliente')

    expect(deps.request).toHaveBeenCalledOnce()
    expect(deps.request).toHaveBeenCalledWith(`/v1/customers/${customerId}`, { method: 'GET' })
    expect(deps.persist).not.toHaveBeenCalled()
    expect(deps.invalidate).not.toHaveBeenCalled()
  })

  it('reporta conciliación pendiente y no reintenta Siigo si PostgreSQL falla', async () => {
    const deps = dependencies()
    deps.persist.mockRejectedValueOnce(new Error('database unavailable'))

    await expect(createSynchronizedSiigoCustomer(input(), 'admin@example.com', deps))
      .rejects.toMatchObject({
        statusCode: 500,
        data: { siigoCustomerId: customerId, synchronization: 'pending' }
      })
    expect(deps.request).toHaveBeenCalledOnce()
  })

  it('detiene un código interno duplicado antes de llamar a Siigo', async () => {
    const deps = dependencies()
    deps.assertInternalCodeAvailable.mockRejectedValueOnce(new Error('duplicate internal code'))

    await expect(createSynchronizedSiigoCustomer(input(), 'admin@example.com', deps))
      .rejects.toThrow('duplicate internal code')
    expect(deps.request).not.toHaveBeenCalled()
    expect(deps.persist).not.toHaveBeenCalled()
  })

  describe('alta básica idempotente', () => {
    it('crea en Siigo cuando no hay coincidencias: reserva por usuario y nombre, publica y confirma', async () => {
      const deps = dependencies()

      const result = await createBasicSiigoCustomer(basicInput(), 'Ventas@Example.com', {}, deps)

      expect(result.existing).toBe(false)
      expect(result.customer.id).toBe(customerId)
      expect(deps.reservations.reserve).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ nameKey: 'MARIA LOPEZ', email: 'Ventas@Example.com' })
      )
      expect(deps.request).toHaveBeenCalledOnce()
      expect(deps.reservations.markPosted).toHaveBeenCalledExactlyOnceWith(reservationId, customerId)
      expect(deps.reservations.confirm).toHaveBeenCalledExactlyOnceWith(reservationId, customerId)
      expect(deps.persist).toHaveBeenCalledOnce()
      expect(deps.reservations.release).not.toHaveBeenCalled()
    })

    it('el POST a Siigo ocurre fuera de la transacción: entre la reserva y la confirmación', async () => {
      const deps = dependencies()
      const events: string[] = []
      let open = 0
      deps.withBasicCreationTransaction.mockImplementation(async (run: (scoped: typeof deps) => Promise<unknown>) => {
        open += 1
        events.push('abre')
        try {
          return await run(deps)
        } finally {
          open -= 1
          events.push('cierra')
        }
      })
      deps.request.mockImplementation(async (path: string, options: { method: string }) => {
        events.push(`${options.method} ${path} (transacciones abiertas: ${open})`)
        return { id: customerId, name: ['MARÍA', 'LÓPEZ'], rfc_id: 'XAXX010101000' }
      })
      deps.persist.mockImplementation(async () => {
        events.push(`guarda (transacciones abiertas: ${open})`)
      })

      await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps)

      expect(events).toEqual([
        'abre', 'cierra',
        'POST /v1/customers (transacciones abiertas: 0)',
        'abre', 'guarda (transacciones abiertas: 1)', 'cierra'
      ])
    })

    it('reserva antes de contar el tope y de buscar duplicados (nadie se cuela entre comprobar y crear)', async () => {
      const deps = dependencies()

      await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps)

      const [reserve] = deps.reservations.reserve.mock.invocationCallOrder
      const [count] = deps.countRecentBasicCreations.mock.invocationCallOrder
      const [dedup] = deps.findBasicDuplicate.mock.invocationCallOrder
      expect(reserve!).toBeLessThan(count!)
      expect(count!).toBeLessThan(dedup!)
    })

    it('coincidencia fuerte: devuelve el cliente existente y no llama a Siigo', async () => {
      const deps = dependencies()
      deps.findBasicDuplicate.mockResolvedValue({
        kind: 'strong',
        customer: { id: 'ya-existe', name: ['MARÍA', 'LÓPEZ'] }
      })

      const result = await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps)

      expect(result).toEqual({ customer: { id: 'ya-existe', name: ['MARÍA', 'LÓPEZ'] }, existing: true })
      expect(deps.reservations.release).toHaveBeenCalledExactlyOnceWith(reservationId, 'released')
      expect(deps.request).not.toHaveBeenCalled()
      expect(deps.persist).not.toHaveBeenCalled()
    })

    it('coincidencia débil sin confirmar: 409 possible_duplicate con candidatos y sin llamar a Siigo', async () => {
      const deps = dependencies()
      const candidates = [{ id: 'otro', name: 'MARÍA LÓPEZ', commercialName: null, phone: '6649999999' }]
      deps.findBasicDuplicate.mockResolvedValue({ kind: 'weak', candidates })

      await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
        .rejects.toMatchObject({ statusCode: 409, data: { code: 'possible_duplicate', candidates } })
      expect(deps.request).not.toHaveBeenCalled()
    })

    it('coincidencia débil con confirmDuplicate: crea el cliente', async () => {
      const deps = dependencies()
      deps.findBasicDuplicate.mockResolvedValue({ kind: 'weak', candidates: [] })

      const result = await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', { confirmDuplicate: true }, deps)

      expect(result.existing).toBe(false)
      expect(deps.request).toHaveBeenCalledOnce()
    })

    it('tope por usuario y hora: 429 rate_limited sin buscar duplicados ni llamar a Siigo', async () => {
      const deps = dependencies()
      deps.countRecentBasicCreations.mockResolvedValue(BASIC_CREATE_LIMIT)

      await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
        .rejects.toMatchObject({ statusCode: 429, data: { code: 'rate_limited' } })
      expect(deps.countRecentBasicCreations).toHaveBeenCalledWith('ventas@example.com', expect.any(Date))
      expect(deps.findBasicDuplicate).not.toHaveBeenCalled()
      expect(deps.request).not.toHaveBeenCalled()
    })

    it('el conteo real usa lower(created_by_email) = lower(?) (apto para índice, sin ILIKE) y suma reservas en vuelo', async () => {
      const queries: Array<{ sql: string, values: unknown[] }> = []
      const reservationCount = vi.fn(async () => 1)
      const tx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = strings.join('?')
          queries.push({ sql, values })
          return [{ count: BigInt(BASIC_CREATE_LIMIT) }]
        }),
        siigoCustomerCreationReservation: { createManyAndReturn: vi.fn(async () => [reservation()]), count: reservationCount }
      }
      vi.mocked(usePrisma).mockReturnValue({
        $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx)
      } as never)

      await expect(createBasicSiigoCustomer(basicInput(), 'Ventas@Example.com'))
        .rejects.toMatchObject({ statusCode: 429, data: { code: 'rate_limited' } })

      const count = queries.find(query => query.sql.includes('count(*)'))!
      expect(count.sql).toContain('lower(created_by_email) = lower(?)')
      expect(count.sql).toContain('requires_invoice = false')
      expect(count.sql).toContain('created_at >= ?')
      expect(count.sql).not.toMatch(/ilike/i)
      expect(count.values[0]).toBe('Ventas@Example.com')
      expect(count.values[1]).toBeInstanceOf(Date)
      // Las reservas `pending`/`posted` del usuario completan el tope por hora.
      expect(reservationCount).toHaveBeenCalledWith({
        where: {
          userEmail: 'ventas@example.com',
          state: { in: ['pending', 'posted'] },
          createdAt: { gte: expect.any(Date) }
        }
      })
    })

    it('el tope se cuenta sobre la última hora', async () => {
      const deps = dependencies()
      const before = Date.now()

      await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps)

      const since = deps.countRecentBasicCreations.mock.calls[0]![1] as Date
      expect(before - since.getTime()).toBeGreaterThanOrEqual(60 * 60 * 1000 - 5)
      expect(before - since.getTime()).toBeLessThan(60 * 60 * 1000 + 5000)
    })

    it('otra alta en curso del mismo usuario: 429 busy inmediato, sin contar ni llamar a Siigo', async () => {
      const deps = dependencies()
      blockedBy(deps, reservation({ nameKey: 'OTRO NOMBRE' }))

      await expect(createBasicSiigoCustomer(basicInput(), 'Ventas@example.com', {}, deps))
        .rejects.toMatchObject({ statusCode: 429, data: { code: 'busy' } })
      expect(deps.countRecentBasicCreations).not.toHaveBeenCalled()
      expect(deps.request).not.toHaveBeenCalled()
    })

    it('nombre reservado por otro usuario: 409 busy inmediato, sin buscar duplicados ni llamar a Siigo', async () => {
      const deps = dependencies()
      blockedBy(deps, reservation({ email: 'otro@example.com' }))

      await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
        .rejects.toMatchObject({ statusCode: 409, data: { code: 'busy' } })
      expect(deps.findBasicDuplicate).not.toHaveBeenCalled()
      expect(deps.request).not.toHaveBeenCalled()
    })

    it('si la otra alta termina entre el conflicto y la consulta, vuelve a reservar', async () => {
      const deps = dependencies()
      deps.reservations.reserve.mockResolvedValueOnce(null)

      await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps)).resolves.toMatchObject({ existing: false })
      expect(deps.reservations.reserve).toHaveBeenCalledTimes(2)
    })

    it('nombre sin contenido comparable: 400 antes de abrir la transacción', async () => {
      const deps = dependencies()

      await expect(createBasicSiigoCustomer({ ...basicInput(), name: ['.', '.'] }, 'ventas@example.com', {}, deps))
        .rejects.toMatchObject({ statusCode: 400 })
      expect(deps.withBasicCreationTransaction).not.toHaveBeenCalled()
    })

    it('sin semáforo por instancia: dos usuarios con nombres distintos crean a la vez', async () => {
      const deps = dependencies()
      const releases: Array<() => void> = []
      deps.request.mockImplementation(() => new Promise((resolve) => {
        releases.push(() => resolve({ id: customerId, name: ['MARÍA', 'LÓPEZ'], rfc_id: 'XAXX010101000' }))
      }))

      const both = Promise.all([
        createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps),
        createBasicSiigoCustomer({ ...basicInput(), name: ['PEDRO', 'RUIZ'] }, 'otro@example.com', {}, deps)
      ])
      await vi.waitFor(() => expect(releases).toHaveLength(2))
      for (const release of releases) release()

      await expect(both).resolves.toHaveLength(2)
    })

    it.each([
      ['Siigo rechaza el alta', createError({ statusCode: 400, statusMessage: 'Dato inválido' }), 'released'],
      ['Siigo no confirma el resultado', markSiigoOutcomeUnknown(createError({ statusCode: 504, statusMessage: 'Tardó demasiado' })), 'failed']
    ])('libera la reserva si %s', async (_name, error, state) => {
      const deps = dependencies()
      deps.request.mockRejectedValue(error)

      await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps)).rejects.toBeDefined()
      expect(deps.reservations.release).toHaveBeenCalledExactlyOnceWith(reservationId, state)
      expect(deps.reservations.markPosted).not.toHaveBeenCalled()
    })

    it('si liberar la reserva falla, el usuario recibe el error original (la reserva vence sola)', async () => {
      vi.spyOn(console, 'error').mockImplementationOnce(() => undefined)
      const deps = dependencies()
      deps.request.mockRejectedValue(createError({ statusCode: 400, statusMessage: 'Dato inválido' }))
      deps.reservations.release.mockRejectedValue(new Error('Connection terminated'))

      await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
        .rejects.toMatchObject({ statusCode: 400, statusMessage: 'Dato inválido' })
    })

    describe('intentos fallidos contra Siigo', () => {
      const user = 'ventas@example.com'

      function rejection() {
        return createError({ statusCode: 400, statusMessage: 'Siigo rechazó el cliente', data: { Errors: [{ Code: 'invalid_value' }] } })
      }

      function timeout() {
        return markSiigoOutcomeUnknown(createError({
          statusCode: 504,
          statusMessage: 'Siigo tardó demasiado en responder. Intenta actualizar de nuevo.'
        }))
      }

      async function failTimes(deps: ReturnType<typeof dependencies>, times: number, email = user) {
        for (let i = 0; i < times; i++) {
          await expect(createBasicSiigoCustomer(basicInput(), email, {}, deps)).rejects.toBeDefined()
        }
      }

      it('tras el límite de rechazos seguidos responde 429 failed_attempts sin abrir transacción', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(rejection())
        await failTimes(deps, BASIC_CREATE_FAILURE_LIMIT)
        deps.withBasicCreationTransaction.mockClear()
        deps.request.mockClear()

        const error = await createBasicSiigoCustomer(basicInput(), user, {}, deps).catch(e => e)

        expect(error).toMatchObject({ statusCode: 429, data: { code: 'failed_attempts', limit: BASIC_CREATE_FAILURE_LIMIT } })
        expect(error.data.retryAfterSeconds).toBeGreaterThan(0)
        expect(error.statusMessage).toContain('intentos fallidos')
        expect(deps.withBasicCreationTransaction).not.toHaveBeenCalled()
        expect(deps.request).not.toHaveBeenCalled()
      })

      it('un usuario bloqueado no ocupa el hueco: otro usuario puede dar de alta', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(rejection())
        await failTimes(deps, BASIC_CREATE_FAILURE_LIMIT)
        deps.request.mockResolvedValue({ id: customerId, name: ['MARÍA', 'LÓPEZ'], rfc_id: 'XAXX010101000' })

        await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps)).rejects.toMatchObject({ data: { code: 'failed_attempts' } })
        await expect(createBasicSiigoCustomer(basicInput(), 'otro@example.com', {}, deps)).resolves.toMatchObject({ existing: false })
      })

      it('el conteo no distingue mayúsculas del correo', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(rejection())
        await failTimes(deps, BASIC_CREATE_FAILURE_LIMIT - 1)
        await failTimes(deps, 1, 'Ventas@Example.com')

        await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps))
          .rejects.toMatchObject({ data: { code: 'failed_attempts' } })
      })

      it('un alta exitosa limpia la racha de fallos', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(rejection())
        await failTimes(deps, BASIC_CREATE_FAILURE_LIMIT - 1)
        deps.request.mockResolvedValue({ id: customerId, name: ['MARÍA', 'LÓPEZ'], rfc_id: 'XAXX010101000' })
        await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps)).resolves.toMatchObject({ existing: false })

        deps.request.mockRejectedValue(rejection())
        await failTimes(deps, BASIC_CREATE_FAILURE_LIMIT - 1)
        // Aún no alcanza el límite: la racha anterior se limpió.
        deps.request.mockResolvedValue({ id: customerId, name: ['MARÍA', 'LÓPEZ'], rfc_id: 'XAXX010101000' })
        await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps)).resolves.toMatchObject({ existing: false })
      })

      it('reutilizar un cliente existente no limpia la racha', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(rejection())
        await failTimes(deps, BASIC_CREATE_FAILURE_LIMIT - 1)
        deps.findBasicDuplicate.mockResolvedValue({ kind: 'strong', customer: { id: 'ya-existe', name: ['MARÍA', 'LÓPEZ'] } })
        await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps)).resolves.toMatchObject({ existing: true })

        deps.findBasicDuplicate.mockResolvedValue({ kind: 'none' })
        await failTimes(deps, 1)
        await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps))
          .rejects.toMatchObject({ data: { code: 'failed_attempts' } })
      })

      it('la ventana vence: pasado el tiempo el usuario vuelve a poder intentar', async () => {
        vi.useFakeTimers()
        try {
          const deps = dependencies()
          deps.request.mockRejectedValue(rejection())
          await failTimes(deps, BASIC_CREATE_FAILURE_LIMIT)
          await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps))
            .rejects.toMatchObject({ data: { code: 'failed_attempts' } })

          vi.advanceTimersByTime(BASIC_CREATE_FAILURE_WINDOW_MS + 1000)
          deps.request.mockResolvedValue({ id: customerId, name: ['MARÍA', 'LÓPEZ'], rfc_id: 'XAXX010101000' })

          await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps)).resolves.toMatchObject({ existing: false })
        } finally {
          vi.useRealTimers()
        }
      })

      it('un timeout cuenta como fallo igual que un rechazo', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(timeout())
        await failTimes(deps, BASIC_CREATE_FAILURE_LIMIT)

        await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps))
          .rejects.toMatchObject({ data: { code: 'failed_attempts' } })
      })

      it.each([
        ['validación local (400)', async (deps: ReturnType<typeof dependencies>) => createBasicSiigoCustomer({ ...basicInput(), name: ['.', '.'] }, user, {}, deps)],
        ['duplicado probable (409)', async (deps: ReturnType<typeof dependencies>) => {
          deps.findBasicDuplicate.mockResolvedValue({ kind: 'weak', candidates: [] })
          return createBasicSiigoCustomer(basicInput(), user, {}, deps)
        }],
        ['otra alta del usuario en curso (429 busy)', async (deps: ReturnType<typeof dependencies>) => {
          blockedBy(deps, reservation())
          return createBasicSiigoCustomer(basicInput(), user, {}, deps)
        }],
        ['tope por hora (429 rate_limited)', async (deps: ReturnType<typeof dependencies>) => {
          deps.countRecentBasicCreations.mockResolvedValue(BASIC_CREATE_LIMIT)
          return createBasicSiigoCustomer(basicInput(), user, {}, deps)
        }]
      ])('no cuenta como fallo: %s', async (_name, attempt) => {
        const deps = dependencies()
        for (let i = 0; i < BASIC_CREATE_FAILURE_LIMIT + 2; i++) {
          await expect(attempt(deps)).rejects.toBeDefined()
        }
        const next = dependencies()

        await expect(createBasicSiigoCustomer(basicInput(), user, {}, next)).resolves.toMatchObject({ existing: false })
      })

      it('un fallo tras el POST (Siigo ya creó el cliente) no cuenta como intento fallido', async () => {
        const deps = dependencies()
        deps.persist.mockRejectedValue(new Error('Connection terminated'))
        for (let i = 0; i < BASIC_CREATE_FAILURE_LIMIT + 1; i++) {
          await expect(createBasicSiigoCustomer(basicInput(), user, {}, deps)).rejects.toMatchObject({ data: { synchronization: 'pending' } })
        }
      })

      it('el mapa de usuarios sigue acotado: muchos usuarios no bloquean ni rompen el conteo', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(rejection())
        for (let i = 0; i < 520; i++) await failTimes(deps, 1, `usuario${i}@example.com`)

        // El último usuario conserva su fallo; el sistema sigue respondiendo.
        await failTimes(deps, BASIC_CREATE_FAILURE_LIMIT - 1, 'usuario519@example.com')
        await expect(createBasicSiigoCustomer(basicInput(), 'usuario519@example.com', {}, deps))
          .rejects.toMatchObject({ data: { code: 'failed_attempts' } })
      })
    })

    describe('resultado desconocido del POST: verificar en Siigo antes de reintentar', () => {
      it('un timeout del POST responde 504 siigo_unconfirmed con el mensaje de verificar en Siigo', async () => {
        const deps = dependencies()
        const original = markSiigoOutcomeUnknown(createError({ statusCode: 504, statusMessage: 'Siigo tardó demasiado en responder. Intenta actualizar de nuevo.' }))
        deps.request.mockRejectedValue(original)

        const error = await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps).catch(e => e)

        expect(error).toMatchObject({ statusCode: 504, data: { code: 'siigo_unconfirmed' } })
        expect(error.statusMessage).toContain('verifica en Siigo')
        expect(error.statusMessage).not.toContain('actualizar')
        expect(deps.persist).not.toHaveBeenCalled()
      })

      it('un fallo de red o 5xx (502 marcado) también pide verificar en Siigo y conserva el 502', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(markSiigoOutcomeUnknown(createError({ statusCode: 502, statusMessage: 'Siigo no pudo completar la consulta.' })))

        await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
          .rejects.toMatchObject({ statusCode: 502, data: { code: 'siigo_unconfirmed' } })
      })

      it('un rechazo 4xx de Siigo conserva su mensaje pero no devuelve su respuesta cruda: es seguro reintentar tras corregir', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(createError({
          statusCode: 400,
          statusMessage: 'El campo name es obligatorio',
          data: { Errors: [{ Code: 'invalid_value' }], secreto: 'respuesta cruda de Siigo' }
        }))

        const error = await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps).catch(e => e)

        expect(error).toMatchObject({ statusCode: 400, statusMessage: 'El campo name es obligatorio', data: { code: 'siigo_rejected' } })
        expect(JSON.stringify(error.data)).not.toContain('respuesta cruda')
      })

      it.each([401, 403])('un %s de Siigo (credenciales o permisos) responde 502 sin el estado de Siigo y no cuenta como fallo del usuario', async (status) => {
        const deps = dependencies()
        deps.request.mockRejectedValue(createError({ statusCode: status, statusMessage: 'Token inválido', data: { raw: 'secreto' } }))

        for (let i = 0; i < BASIC_CREATE_FAILURE_LIMIT + 1; i++) {
          const error = await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps).catch(e => e)
          expect(error).toMatchObject({ statusCode: 502, data: { code: 'siigo_rejected' } })
          expect(JSON.stringify(error.data)).not.toContain('secreto')
        }
      })

      it('el fallo de autenticación o configuración (502/503 sin marcar) no cuenta como fallo del usuario', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(createError({ statusCode: 502, statusMessage: 'No se pudo autenticar con Siigo.' }))

        for (let i = 0; i < BASIC_CREATE_FAILURE_LIMIT + 1; i++) {
          await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
            .rejects.toMatchObject({ statusCode: 502, statusMessage: 'No se pudo autenticar con Siigo.' })
        }
      })

      it('una respuesta ilegible tras el POST responde 502 «concilia por ID» sin la respuesta cruda', async () => {
        const deps = dependencies()
        deps.request.mockResolvedValue({ id: customerId, secreto: 'respuesta cruda de Siigo' })

        const error = await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps).catch(e => e)

        expect(error).toMatchObject({
          statusCode: 502,
          data: { siigoCustomerId: customerId, synchronization: 'pending' }
        })
        expect(error.statusMessage).toContain('concilia por ID')
        expect(JSON.stringify(error.data)).not.toContain('respuesta cruda')
        expect(deps.persist).not.toHaveBeenCalled()
        expect(deps.invalidate).toHaveBeenCalledOnce()
      })

      it('una respuesta sin id tras el POST también queda pendiente, sin ID que conciliar', async () => {
        const deps = dependencies()
        deps.request.mockResolvedValue({ name: ['MARÍA', 'LÓPEZ'] })

        await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
          .rejects.toMatchObject({ statusCode: 502, data: { siigoCustomerId: undefined, synchronization: 'pending' } })
        expect(deps.reservations.release).toHaveBeenCalledExactlyOnceWith(reservationId, 'failed')
      })

      it('la actualización con respuesta ilegible tras el PUT también indica conciliar', async () => {
        const deps = dependencies()
        deps.request
          .mockResolvedValueOnce({ id: customerId, name: 'Actual', rfc_id: 'PIN900101AB1' })
          .mockResolvedValueOnce({ id: customerId })

        await expect(updateSynchronizedSiigoCustomer(customerId, input(), 'admin@example.com', deps))
          .rejects.toMatchObject({ statusCode: 502, data: { synchronization: 'pending' } })
      })
    })

    describe('huérfanos: Siigo ya creó el cliente y la transacción falla', () => {
      it('un fallo del COMMIT tras el POST informa conciliación pendiente con el ID de Siigo', async () => {
        const deps = dependencies()
        deps.withBasicCreationTransaction
          .mockImplementationOnce((run: (scoped: typeof deps) => Promise<unknown>) => run(deps))
          .mockImplementationOnce(async (run: (scoped: typeof deps) => Promise<unknown>) => {
            await run(deps)
            throw Object.assign(new Error('Transaction already closed: P2028'), { code: 'P2028' })
          })

        await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
          .rejects.toMatchObject({
            statusCode: 500,
            statusMessage: expect.stringContaining('No repitas la operación'),
            data: { siigoCustomerId: customerId, synchronization: 'pending' }
          })
      })

      it('una conexión perdida a mitad del guardado local también queda pendiente', async () => {
        const deps = dependencies()
        deps.persist.mockRejectedValue(new Error('Connection terminated'))

        await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
          .rejects.toMatchObject({ statusCode: 500, data: { siigoCustomerId: customerId, synchronization: 'pending' } })
        // La reserva conserva el ID y sigue abierta para conciliar.
        expect(deps.reservations.markPosted).toHaveBeenCalledWith(reservationId, customerId)
        expect(deps.reservations.release).not.toHaveBeenCalled()
      })

      it('si no se pudo registrar el ID al responder Siigo, se vuelve a intentar al fallar el guardado', async () => {
        const deps = dependencies()
        deps.reservations.markPosted.mockRejectedValueOnce(new Error('Connection terminated'))
        deps.persist.mockRejectedValue(new Error('Connection terminated'))

        await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
          .rejects.toMatchObject({ statusCode: 500, data: { synchronization: 'pending' } })
        expect(deps.reservations.markPosted).toHaveBeenCalledTimes(2)
      })

      it('un fallo de la transacción ANTES del POST no usa el mensaje de conciliación', async () => {
        const deps = dependencies()
        deps.withBasicCreationTransaction.mockRejectedValue(new Error('Timed out fetching a new connection'))

        const error = await createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps).catch(e => e)

        expect(error).toBeInstanceOf(Error)
        expect(error.message).toBe('Timed out fetching a new connection')
        expect(error.data).toBeUndefined()
        expect(deps.request).not.toHaveBeenCalled()
      })

      it('P2028 ANTES del POST (pool agotado) responde 503 busy sin mensaje de conciliación', async () => {
        const deps = dependencies()
        deps.withBasicCreationTransaction.mockRejectedValue(
          Object.assign(new Error('Unable to start a transaction in the given time'), { code: 'P2028' })
        )

        await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
          .rejects.toMatchObject({ statusCode: 503, data: { code: 'busy' } })
        expect(deps.request).not.toHaveBeenCalled()
      })

      it('si Siigo rechaza el POST no se informa conciliación pendiente', async () => {
        const deps = dependencies()
        deps.request.mockRejectedValue(new Error('Siigo rechazó el cliente'))

        await expect(createBasicSiigoCustomer(basicInput(), 'ventas@example.com', {}, deps))
          .rejects.toThrow('Siigo rechazó el cliente')
      })
    })
  })
})

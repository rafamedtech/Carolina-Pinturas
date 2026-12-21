import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'

const mocks = vi.hoisted(() => ({
  basic: vi.fn(),
  regular: vi.fn(),
  internal: vi.fn()
}))

vi.mock('../../server/utils/auth', () => ({
  requireRole: async () => ({ email: 'ventas@example.com', role: 'mostrador' })
}))
vi.mock('../../server/utils/siigo-customer-sync', () => ({
  createBasicSiigoCustomer: mocks.basic,
  createSynchronizedSiigoCustomer: mocks.regular
}))
vi.mock('../../server/utils/siigo-customer-repository', () => ({
  getLocalCustomerInternal: mocks.internal
}))
vi.stubGlobal('eventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)

const handler = (await import('../../server/api/siigo/customers/index.post')).default
const call = (body: unknown) => handler({ body } as Parameters<typeof handler>[0])

const created = { id: 'nuevo', name: ['MARÍA', 'LÓPEZ'] }
const internal = { requires_invoice: false }

const basicBody = {
  billingMode: 'basic',
  name: 'María López',
  phone: '6641234567',
  domicilio: 'Calle 10'
}

const physical = {
  personType: 'Physical',
  name: ['María', 'López'],
  rfcId: 'LOMA850101AB1',
  address: { street: 'Av. Reforma 123', city: { countryCode: 'MX', stateCode: '9', cityCode: '1' } }
}

const invoiceBody = {
  ...physical,
  billingMode: 'invoice',
  fiscalRegime: '616',
  email: 'contacto@pinturascentro.mx',
  address: { ...physical.address, postalCode: '22000' }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.basic.mockResolvedValue({ customer: created, existing: false })
  mocks.regular.mockResolvedValue(created)
  mocks.internal.mockResolvedValue(internal)
})

describe('POST /api/siigo/customers', () => {
  it('modo básico: pasa por el alta idempotente y responde el cliente nuevo sin marca existing', async () => {
    const response = await call(basicBody)

    expect(mocks.basic).toHaveBeenCalledWith(
      expect.objectContaining({ rfcId: 'XAXX010101000' }),
      'ventas@example.com',
      { confirmDuplicate: false }
    )
    expect(mocks.regular).not.toHaveBeenCalled()
    expect(response).toEqual({ ...created, internal })
  })

  it('modo básico: un cliente reutilizado responde existing: true', async () => {
    mocks.basic.mockResolvedValue({ customer: created, existing: true })

    expect(await call(basicBody)).toEqual({ ...created, internal, existing: true })
  })

  it('modo básico: confirmDuplicate llega al alta idempotente', async () => {
    await call({ ...basicBody, confirmDuplicate: true })

    expect(mocks.basic.mock.calls[0]![2]).toEqual({ confirmDuplicate: true })
  })

  it('sin billingMode y con RFC genérico: mismo dedup, candado y tope que el modo básico', async () => {
    await call({ ...physical, rfcId: 'xaxx010101000', internal: { requiresInvoice: true } })

    expect(mocks.basic).toHaveBeenCalledOnce()
    expect(mocks.basic.mock.calls[0]![0]).toMatchObject({
      rfcId: 'XAXX010101000',
      internal: { requiresInvoice: false }
    })
    expect(mocks.regular).not.toHaveBeenCalled()
  })

  it('sin billingMode y con RFC real: 409 siigo_managed sin llamar a Siigo', async () => {
    await expect(call(physical)).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: 'Los clientes con factura se crean en Siigo; usa Actualizar para traerlos.',
      data: { code: 'siigo_managed' }
    })
    expect(mocks.regular).not.toHaveBeenCalled()
    expect(mocks.basic).not.toHaveBeenCalled()
  })

  it('billingMode invoice: 409 siigo_managed sin llamar a Siigo ni leer datos internos', async () => {
    await expect(call(invoiceBody)).rejects.toMatchObject({
      statusCode: 409,
      data: { code: 'siigo_managed' }
    })
    expect(mocks.regular).not.toHaveBeenCalled()
    expect(mocks.basic).not.toHaveBeenCalled()
    expect(mocks.internal).not.toHaveBeenCalled()
  })

  it('billingMode invoice incompleto también responde 409, no 400', async () => {
    await expect(call({ ...invoiceBody, rfcId: 'XAXX010101000', email: 'x@sincorreo.mx' })).rejects.toMatchObject({
      statusCode: 409
    })
    await expect(call({ billingMode: 'invoice' })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('rechaza cuerpos inválidos con 400 antes de tocar el alta', async () => {
    await expect(call({ billingMode: 'basic' })).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.basic).not.toHaveBeenCalled()
  })

  it('si falla la lectura de los datos internos responde el cliente sin ellos', async () => {
    mocks.internal.mockRejectedValue(new Error('db'))

    expect(await call(basicBody)).toEqual(created)
  })
})

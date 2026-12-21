import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { ORDER_ENTRY_ROLES } from '../../app/utils/roleAccess'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  internal: vi.fn(),
  requireRole: vi.fn()
}))

vi.mock('../../server/utils/auth', () => ({
  requireRole: mocks.requireRole
}))
vi.mock('../../server/utils/siigo-customer-sync', () => ({
  updateSynchronizedSiigoCustomer: mocks.update
}))
vi.mock('../../server/utils/siigo-customer-repository', () => ({
  getLocalCustomerInternal: mocks.internal
}))
vi.stubGlobal('eventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
vi.stubGlobal('getRouterParam', (event: { id: string }) => event.id)

const handler = (await import('../../server/api/siigo/customers/[id].put')).default
const ID = '5b5f3c9e-3c1a-4a7b-9a53-1f1f2d6c7a10'
const call = (body: unknown, id = ID) => handler({ id, body } as unknown as Parameters<typeof handler>[0])

const body = {
  personType: 'Physical',
  name: ['MARÍA', 'LÓPEZ'],
  rfcId: 'XAXX010101000',
  email: 'xaxx010101000@sincorreo.mx',
  address: { street: 'Calle 10', city: { countryCode: 'Mx', stateCode: '02', cityCode: '004' } }
}
const fiscalBody = {
  ...body,
  rfcId: 'LOMA850101AB1',
  email: 'contacto@pinturascentro.mx',
  fiscalRegime: '616',
  address: { ...body.address, postalCode: '22000' }
}

const customerRoles = { customer: true, supplier: false }
const basicInternal = { requires_invoice: false, internal_orders: false, roles: customerRoles }
const managedMessage = 'Los clientes con factura se editan en Siigo. Actualiza el catálogo para ver los cambios.'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireRole.mockResolvedValue({ email: 'ventas@example.com', role: 'mostrador' })
  mocks.update.mockResolvedValue({ id: ID, name: ['MARÍA', 'LÓPEZ'] })
  mocks.internal.mockResolvedValue(basicInternal)
})

describe('PUT /api/siigo/customers/[id]', () => {
  it('cliente sin factura: actualiza en Siigo y responde con los datos internos', async () => {
    const response = await call(body)

    expect(mocks.update).toHaveBeenCalledOnce()
    expect(mocks.update.mock.calls[0]![0]).toBe(ID)
    expect(response).toEqual({ id: ID, name: ['MARÍA', 'LÓPEZ'], internal: basicInternal })
  })

  it('valida el rol con ORDER_ENTRY_ROLES antes de leer PostgreSQL', async () => {
    await call(body)

    expect(mocks.requireRole).toHaveBeenCalledOnce()
    expect(mocks.requireRole.mock.calls[0]![1]).toBe(ORDER_ENTRY_ROLES)
    expect(mocks.requireRole.mock.invocationCallOrder[0]!).toBeLessThan(mocks.internal.mock.invocationCallOrder[0]!)
  })

  it('sin permiso responde el error del rol y no toca PostgreSQL ni Siigo', async () => {
    mocks.requireRole.mockRejectedValue(createError({ statusCode: 403, statusMessage: 'Sin permiso' }))

    await expect(call(body)).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.internal).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it.each([
    ['interno', { internal_orders: true, requires_invoice: true, roles: customerRoles }],
    ['interno sin bandera de factura', { internal_orders: true, requires_invoice: false, roles: customerRoles }],
    ['regular con factura', { internal_orders: false, requires_invoice: true, roles: customerRoles }],
    ['cliente y proveedor con factura', { internal_orders: false, requires_invoice: true, roles: { customer: true, supplier: true } }]
  ])('cliente %s: 409 siigo_managed sin llamar a Siigo ni escribir', async (_name, internal) => {
    mocks.internal.mockResolvedValue(internal)

    await expect(call(fiscalBody)).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: managedMessage,
      data: { code: 'siigo_managed' }
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('cuerpo con requiresInvoice: true sobre un cliente sin factura: 409 siigo_managed', async () => {
    await expect(call({ ...fiscalBody, internal: { tags: [], requiresInvoice: true } })).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: managedMessage,
      data: { code: 'siigo_managed' }
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('sin fila local: falla cerrado con 409 not_synced y pide actualizar el catálogo', async () => {
    mocks.internal.mockResolvedValue(undefined)

    await expect(call(body)).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: 'Actualiza el catálogo e inténtalo de nuevo.',
      data: { code: 'not_synced' }
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  describe('proveedores (fuera del cambio)', () => {
    const supplier = { internal_orders: false, requires_invoice: true, roles: { customer: false, supplier: true } }

    it('un proveedor solo-proveedor con requires_invoice no se bloquea', async () => {
      mocks.internal.mockResolvedValue(supplier)

      const response = await call(body)

      expect(mocks.update).toHaveBeenCalledOnce()
      expect(response).toMatchObject({ id: ID, internal: supplier })
    })

    it('un proveedor con cuerpo requiresInvoice: true y datos fiscales completos se actualiza', async () => {
      mocks.internal.mockResolvedValue({ ...supplier, requires_invoice: false })

      await call({ ...fiscalBody, internal: { tags: [], requiresInvoice: true } })

      expect(mocks.update).toHaveBeenCalledOnce()
    })

    it('un proveedor con requiresInvoice: true sin datos fiscales sigue recibiendo 400', async () => {
      mocks.internal.mockResolvedValue({ ...supplier, requires_invoice: false })

      await expect(call({ ...body, internal: { tags: [], requiresInvoice: true } })).rejects.toMatchObject({
        statusCode: 400
      })
      expect(mocks.update).not.toHaveBeenCalled()
    })

    it.each(['mostrador', 'vendedor', 'repartidor'])(
      '%s no puede desmarcar requires_invoice de un solo-proveedor (cuerpo con internal y bandera false)',
      async (role) => {
        mocks.requireRole.mockResolvedValue({ email: 'x@example.com', role })
        mocks.internal.mockResolvedValue(supplier)

        await expect(call({ ...body, internal: { tags: [] } })).rejects.toMatchObject({
          statusCode: 403,
          data: { code: 'siigo_managed' }
        })
        await expect(call({ ...body, internal: { tags: [], requiresInvoice: false } })).rejects.toMatchObject({
          statusCode: 403
        })
        expect(mocks.update).not.toHaveBeenCalled()
      }
    )

    it('admin sí puede desmarcar requires_invoice de un solo-proveedor', async () => {
      mocks.requireRole.mockResolvedValue({ email: 'admin@example.com', role: 'admin' })
      mocks.internal.mockResolvedValue(supplier)

      await call({ ...body, internal: { tags: [], requiresInvoice: false } })

      expect(mocks.update).toHaveBeenCalledOnce()
    })

    it('sin `internal` en el cuerpo la bandera no se toca y no se bloquea', async () => {
      mocks.requireRole.mockResolvedValue({ email: 'x@example.com', role: 'mostrador' })
      mocks.internal.mockResolvedValue(supplier)

      await call(body)

      expect(mocks.update).toHaveBeenCalledOnce()
    })

    it('un solo-proveedor sin factura se edita sin restricción para mostrador', async () => {
      mocks.internal.mockResolvedValue({ ...supplier, requires_invoice: false })

      await call({ ...body, internal: { tags: [] } })

      expect(mocks.update).toHaveBeenCalledOnce()
    })
  })
})

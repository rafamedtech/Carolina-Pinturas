import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { ORDER_LOGISTICS_ROLES } from '../../app/utils/roleAccess'

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  local: vi.fn(),
  update: vi.fn()
}))

vi.mock('../../server/utils/auth', () => ({ requireRole: mocks.requireRole }))
vi.mock('../../server/utils/siigo-customer-repository', () => ({
  getLocalCustomerInternal: mocks.local,
  updateLocalCustomerRoles: mocks.update
}))
vi.stubGlobal('eventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
vi.stubGlobal('getRouterParam', () => '5b5f3c9e-3c1a-4a7b-9a53-1f1f2d6c7a10')

const handler = (await import('../../server/api/siigo/customers/[id]/roles.patch')).default
const call = (body: unknown = { customer: false, supplier: true }) =>
  handler({ body } as unknown as Parameters<typeof handler>[0])

const roles = { customer: true, supplier: false }
const message = 'Los roles de un cliente que factura solo los cambia un administrador; se administra en Siigo.'

function as(role: string) {
  mocks.requireRole.mockResolvedValue({ email: `${role}@example.com`, role })
}

beforeEach(() => {
  vi.clearAllMocks()
  as('mostrador')
  mocks.local.mockResolvedValue({ requires_invoice: false, internal_orders: false, roles })
  mocks.update.mockResolvedValue({ roles: { customer: false, supplier: true } })
})

describe('PATCH /api/siigo/customers/[id]/roles', () => {
  it('conserva requireRole con ORDER_LOGISTICS_ROLES antes de leer PostgreSQL', async () => {
    await call()

    expect(mocks.requireRole.mock.calls[0]![1]).toBe(ORDER_LOGISTICS_ROLES)
    expect(mocks.requireRole.mock.invocationCallOrder[0]!).toBeLessThan(mocks.local.mock.invocationCallOrder[0]!)
  })

  it.each([
    ['vendedor', 'cliente con factura', { requires_invoice: true, internal_orders: false }],
    ['mostrador', 'cliente con factura', { requires_invoice: true, internal_orders: false }],
    ['vendedor', 'interno', { requires_invoice: false, internal_orders: true }],
    ['mostrador', 'interno', { requires_invoice: false, internal_orders: true }]
  ])('%s no puede cambiar los roles de un %s: 403 siigo_managed sin escribir', async (role, _kind, flags) => {
    as(role)
    mocks.local.mockResolvedValue({ ...flags, roles })

    await expect(call()).rejects.toMatchObject({
      statusCode: 403,
      statusMessage: message,
      data: { code: 'siigo_managed' }
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('un solo-proveedor con requires_invoice también da 403 a un no-admin', async () => {
    mocks.local.mockResolvedValue({
      requires_invoice: true,
      internal_orders: false,
      roles: { customer: false, supplier: true }
    })

    await expect(call({ customer: true, supplier: true })).rejects.toMatchObject({
      statusCode: 403,
      statusMessage: message,
      data: { code: 'siigo_managed' }
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('admin sí puede cambiar los roles de un cliente con factura', async () => {
    as('admin')
    mocks.local.mockResolvedValue({ requires_invoice: true, internal_orders: false, roles })

    await expect(call()).resolves.toBeDefined()
    expect(mocks.update).toHaveBeenCalledWith('5b5f3c9e-3c1a-4a7b-9a53-1f1f2d6c7a10', { customer: false, supplier: true })
  })

  it.each(['admin', 'mostrador', 'vendedor'])('un cliente sin factura cambia de roles con %s', async (role) => {
    as(role)

    await expect(call()).resolves.toBeDefined()
    expect(mocks.update).toHaveBeenCalledOnce()
  })

  it('sin fila local no bloquea: sigue el 404 del repositorio', async () => {
    mocks.local.mockResolvedValue(undefined)
    mocks.update.mockRejectedValue(Object.assign(new Error('x'), { code: 'P2025' }))

    await expect(call()).rejects.toMatchObject({ statusCode: 404 })
  })

  it('cuerpo inválido: 400 antes de leer PostgreSQL', async () => {
    await expect(call({ customer: false, supplier: false })).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.local).not.toHaveBeenCalled()
  })
})

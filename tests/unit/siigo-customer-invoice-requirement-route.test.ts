import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { ORDER_ENTRY_ROLES } from '../../app/utils/roleAccess'

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  local: vi.fn(),
  update: vi.fn(),
  siigo: vi.fn()
}))

vi.mock('../../server/utils/auth', () => ({ requireRole: mocks.requireRole }))
vi.mock('../../server/utils/siigo-customer-repository', () => ({
  getLocalCustomerInternal: mocks.local,
  updateLocalCustomerInvoiceRequirement: mocks.update
}))
vi.mock('../../server/utils/siigo', () => ({ siigoRequest: mocks.siigo }))
vi.mock('../../server/utils/siigo-customers', () => ({ normalizeSiigoCustomer: (customer: unknown) => customer }))
vi.stubGlobal('eventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
vi.stubGlobal('getRouterParam', () => '5b5f3c9e-3c1a-4a7b-9a53-1f1f2d6c7a10')

const handler = (await import('../../server/api/siigo/customers/[id]/invoice-requirement.patch')).default
const call = (requiresInvoice: boolean) =>
  handler({ body: { requiresInvoice } } as unknown as Parameters<typeof handler>[0])

const roles = { customer: true, supplier: false }
const withInvoice = { requires_invoice: true, internal_orders: false, roles }
const withoutInvoice = { requires_invoice: false, internal_orders: false, roles }
const fiscalCustomer = {
  id: '5b5f3c9e-3c1a-4a7b-9a53-1f1f2d6c7a10',
  name: ['JUAN', 'PÉREZ'],
  person_type: 'Physical',
  rfc_id: 'PEJU850101AB1',
  fiscal_regime: '616',
  contacts: [{ email: 'juan@example.com' }],
  address: { street: 'Calle 10', postal_code: '22000', city: { country_code: 'Mx', state_code: '02', city_code: '004' } }
}
const lockedMessage = 'Solo un administrador puede dejar de requerir factura a un cliente que factura; los clientes con factura se administran en Siigo.'

function as(role: string) {
  mocks.requireRole.mockResolvedValue({ email: `${role}@example.com`, role })
}

beforeEach(() => {
  vi.clearAllMocks()
  as('mostrador')
  mocks.local.mockResolvedValue(withInvoice)
  mocks.update.mockResolvedValue({ requires_invoice: false })
  mocks.siigo.mockResolvedValue(fiscalCustomer)
})

describe('PATCH /api/siigo/customers/[id]/invoice-requirement', () => {
  it('conserva el requireRole de ORDER_ENTRY_ROLES', async () => {
    await call(false).catch(() => undefined)

    expect(mocks.requireRole).toHaveBeenCalledOnce()
    expect(mocks.requireRole.mock.calls[0]![1]).toBe(ORDER_ENTRY_ROLES)
  })

  it.each(['mostrador', 'vendedor', 'repartidor'])(
    '%s no puede desmarcar la bandera de un cliente que factura: 403 siigo_managed sin escribir',
    async (role) => {
      as(role)

      await expect(call(false)).rejects.toMatchObject({
        statusCode: 403,
        statusMessage: lockedMessage,
        data: { code: 'siigo_managed' }
      })
      expect(mocks.update).not.toHaveBeenCalled()
    }
  )

  it('un interno con la bandera en false puede activarla y repetir false cualquier rol de captura', async () => {
    mocks.local.mockResolvedValue({ ...withoutInvoice, internal_orders: true })

    await expect(call(false)).resolves.toEqual({ requires_invoice: false })
    expect(mocks.update).toHaveBeenCalledOnce()
  })

  it('un interno con la bandera en true tampoco se desmarca sin ser admin', async () => {
    mocks.local.mockResolvedValue({ ...withInvoice, internal_orders: true })

    await expect(call(false)).rejects.toMatchObject({ statusCode: 403, data: { code: 'siigo_managed' } })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('admin sí puede desmarcar la bandera de un cliente que factura', async () => {
    as('admin')

    await expect(call(false)).resolves.toEqual({ requires_invoice: false })
    expect(mocks.update).toHaveBeenCalledWith('5b5f3c9e-3c1a-4a7b-9a53-1f1f2d6c7a10', false)
  })

  it('un cliente sin factura se puede dejar sin factura con cualquier rol de captura (mismo valor)', async () => {
    mocks.local.mockResolvedValue(withoutInvoice)

    await expect(call(false)).resolves.toEqual({ requires_invoice: false })
    expect(mocks.update).toHaveBeenCalledOnce()
  })

  it('un solo-proveedor con requires_invoice true tampoco se desmarca sin ser admin', async () => {
    mocks.local.mockResolvedValue({ ...withInvoice, roles: { customer: false, supplier: true } })

    await expect(call(false)).rejects.toMatchObject({ statusCode: 403, data: { code: 'siigo_managed' } })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('sin fila local no bloquea: sigue el 404 del repositorio', async () => {
    mocks.local.mockResolvedValue(undefined)
    mocks.update.mockRejectedValue(Object.assign(new Error('x'), { code: 'P2025' }))

    await expect(call(false)).rejects.toMatchObject({ statusCode: 404 })
  })

  it.each(['mostrador', 'vendedor', 'repartidor', 'admin'])('%s activa la bandera como antes (valida contra Siigo)', async (role) => {
    as(role)
    mocks.local.mockResolvedValue(withoutInvoice)
    mocks.update.mockResolvedValue({ requires_invoice: true })

    await expect(call(true)).resolves.toEqual({ requires_invoice: true })
    expect(mocks.siigo).toHaveBeenCalledOnce()
    // Activar no consulta el cliente local para el bloqueo.
    expect(mocks.local).not.toHaveBeenCalled()
  })

  it('activar sin datos fiscales sigue respondiendo 400', async () => {
    mocks.siigo.mockResolvedValue({ ...fiscalCustomer, rfc_id: 'XAXX010101000' })

    await expect(call(true)).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})

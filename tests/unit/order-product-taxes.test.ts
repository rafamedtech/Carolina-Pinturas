import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { createOrder, updateOrder } from '../../server/utils/orders'
import { createOrderSchema, updateOrderSchema } from '../../server/utils/order-validation'
import type { AppUser, SiigoProduct } from '../../app/types/siigo'

const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), transaction: vi.fn(), snapshot: vi.fn(), lineAmounts: vi.fn() }))
vi.mock('../../server/utils/prisma', () => ({ usePrisma: () => ({ salesOrder: { findFirst: mocks.findFirst }, siigoCustomer: { findUnique: async () => null }, orderStatus: { findFirst: async () => ({ key: 'borrador' }) }, $transaction: mocks.transaction }) }))
vi.mock('../../server/utils/product-catalog-persistence', () => ({ fillProductAccountGroups: mocks.snapshot }))
vi.mock('../../server/utils/siigo-persistence', () => ({
  siigoCustomerDisplayName: () => 'Cliente',
  siigoJson: (value: unknown) => value, upsertSiigoCustomer: mocks.snapshot
}))
// Implementación real, espiada para leer el importe calculado de cada partida.
vi.mock('#shared/utils/orderAmounts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/utils/orderAmounts')>()
  mocks.lineAmounts.mockImplementation(original.orderLineAmounts)
  return { ...original, orderLineAmounts: mocks.lineAmounts }
})
vi.stubGlobal('createError', createError)

const id = '00000000-0000-4000-8000-000000000001'
const admin: AppUser = { id, name: 'Admin', email: 'test@example.com', role: 'admin', repartidorId: null }
const customer = { id, name: ['Cliente'] }
const raw = { customerId: id, orderDate: '2026-09-15', statusKey: 'borrador', lines: [{ productId: id, quantity: 1 }] }

function catalog(taxes: unknown) {
  const product = { id, code: 'PIN1', name: 'Pintura', active: true, taxes, prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 100 }] }] }
  return new Map([[id, product as SiigoProduct]])
}

const actions = {
  crear: (products: Map<string, SiigoProduct>) => createOrder(createOrderSchema.parse(raw), admin, customer, products, null),
  editar: (products: Map<string, SiigoProduct>) => updateOrder(id, updateOrderSchema.parse({ ...raw, version: 1 }), admin, customer, products, null)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findFirst.mockResolvedValue({ statusKey: 'borrador', customerId: id, items: [{ productId: id }] })
  mocks.transaction.mockRejectedValue(new Error('Transacción simulada alcanzada'))
})

describe.each(['crear', 'editar'] as const)('impuestos del producto al %s un pedido', (action) => {
  it.each([undefined, null, ''])('rechaza un impuesto con porcentaje %j sin escribir nada', async (percentage) => {
    await expect(actions[action](catalog([{ id: 1, percentage }]))).rejects.toMatchObject({
      statusCode: 422,
      statusMessage: 'El producto PIN1 tiene un impuesto sin porcentaje. Actualiza el producto desde Siigo antes de guardar el pedido.'
    })
    expect(mocks.snapshot).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it.each([
    ['IVA 0 %', [{ id: 2, percentage: 0 }], 0],
    ['IVA 8 %', [{ id: 3, percentage: 8 }], 8],
    ['IVA 16 %', [{ id: 1, percentage: 16 }], 16],
    ['sin impuestos', undefined, 0]
  ])('calcula %s', async (_name, taxes, taxAmount) => {
    await expect(actions[action](catalog(taxes))).rejects.toThrow('Transacción simulada alcanzada')
    const amounts = mocks.lineAmounts.mock.results[0]!.value
    expect(amounts.taxAmount.toNumber()).toBe(taxAmount)
    expect(amounts.total.toNumber()).toBe(100 + taxAmount)
  })
})

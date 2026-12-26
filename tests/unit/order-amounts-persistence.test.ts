import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrder } from '../../server/utils/orders'
import { createOrderSchema } from '../../server/utils/order-validation'
import type { AppUser, SiigoProduct } from '../../app/types/siigo'

vi.mock('../../server/utils/product-compositions', () => ({ captureInventoryRecipes: async (_tx: unknown, ids: string[]) => new Map(ids.map(id => [id, [{ productId: id, quantity: '1', code: 'PIN', name: 'Pintura', unit: null }]])) }))

const mocks = vi.hoisted(() => ({
  order: vi.fn(), items: vi.fn(), payment: vi.fn(), history: vi.fn(), customerSettings: vi.fn()
}))
vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({ orderStatus: { findFirst: async () => ({ key: 'completado' }) } })
}))
vi.mock('../../server/utils/product-catalog-persistence', () => ({ fillProductAccountGroups: vi.fn() }))
vi.mock('../../server/utils/siigo-persistence', () => ({
  siigoCustomerDisplayName: () => 'Cliente', siigoJson: (value: unknown) => value,
  upsertSiigoCustomer: vi.fn()
}))
vi.mock('../../server/utils/order-warehouse', () => ({ orderWarehouseForSave: vi.fn(async () => undefined) }))
vi.mock('../../server/utils/inventory', () => ({
  inventorySettings: async () => ({ enabledAt: null }), syncOrderInventory: vi.fn(),
  inventoryRequest: async (_input: unknown, _user: unknown, action: (tx: unknown) => Promise<unknown>) => {
    await action({
      siigoCustomer: { findUniqueOrThrow: mocks.customerSettings },
      salesOrder: { create: mocks.order }, salesOrderItem: { createMany: mocks.items },
      salesOrderPayment: { create: mocks.payment }, salesOrderStatusHistory: { create: mocks.history }
    })
    throw new Error('Fin de la persistencia simulada')
  }
}))

const id = '00000000-0000-4000-8000-000000000001'
const user: AppUser = { id, name: 'Admin', email: 'test@example.com', role: 'admin', repartidorId: null }
beforeEach(() => {
  vi.clearAllMocks()
  mocks.order.mockResolvedValue({ id })
  mocks.customerSettings.mockResolvedValue({ requiresInvoice: false })
})

describe('facturación del cliente al crear un pedido', () => {
  it.each([
    [true, false, true],
    [true, true, true],
    [false, true, true],
    [false, false, false]
  ])('cliente=%s, pedido=%s: guarda requiere factura=%s', async (customerRequiresInvoice, requiresInvoice, expected) => {
    mocks.customerSettings.mockResolvedValue({ requiresInvoice: customerRequiresInvoice })
    const input = createOrderSchema.parse({
      customerId: id, orderDate: '2026-10-29', statusKey: 'borrador', requiresInvoice,
      lines: [{ productId: id, quantity: 1 }]
    })
    const product: SiigoProduct = { id, code: 'P1', name: 'Pintura' }
    await expect(createOrder(input, user, { id, name: ['Cliente'] }, new Map([[id, product]]), null))
      .rejects.toThrow('Fin de la persistencia simulada')
    expect(mocks.customerSettings).toHaveBeenCalledWith({ where: { id }, select: { requiresInvoice: true, cvrWorkshopSlug: true } })
    expect(mocks.order).toHaveBeenCalledWith({ data: expect.objectContaining({ requiresInvoice: expected }) })
  })

  it('un pedido interno de Carrocería nunca queda marcado para facturar', async () => {
    mocks.customerSettings.mockResolvedValue({ requiresInvoice: true, cvrWorkshopSlug: 'carroceria' })
    const input = createOrderSchema.parse({
      customerId: id, orderDate: '2026-10-29', statusKey: 'borrador', requiresInvoice: true,
      lines: [{ productId: id, quantity: 1 }]
    })
    const product: SiigoProduct = { id, code: 'P1', name: 'Pintura' }
    await expect(createOrder(input, user, { id, name: ['Cliente'] }, new Map([[id, product]]), null))
      .rejects.toThrow('Fin de la persistencia simulada')
    expect(mocks.order).toHaveBeenCalledWith({ data: expect.objectContaining({ requiresInvoice: false }) })
  })
})

describe('persistencia de los centavos del pedido y su pago inicial', () => {
  it.each([
    [8, 3, 100, '300', '277.78', '22.22', true],
    [16, 3, 100, '300', '258.62', '41.38', true],
    [8, 20, 1940, '38800', '35925.93', '2874.07', true],
    [8, 20, 1940, '41904', '38800', '3104', false],
    [16, 20, 1940, '45008', '38800', '6208', false]
  ])(
    'guarda exactamente el mismo total en pedido, partida y pago (IVA %s)', async (rate, quantity, price, total, subtotal, tax, taxIncluded) => {
      const product: SiigoProduct = {
        id, code: 'P1', name: 'Pintura', active: true, tax_included: Boolean(taxIncluded),
        prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: Number(price) }] }],
        taxes: [{ id: 1, percentage: Number(rate) }]
      }
      const input = createOrderSchema.parse({
        customerId: id, repartidorId: id, orderDate: '2026-10-13', requiresInvoice: true,
        lines: [{ productId: id, quantity: Number(quantity) }],
        initialPayment: { requestId: id, paymentMethod: 'efectivo', date: '2026-10-13' }
      })
      await expect(createOrder(input, user, { id, name: ['Cliente'] }, new Map([[id, product]]), {
        id, nombre: 'Mostrador', telefono: null, esMostrador: true
      })).rejects.toThrow('Fin de la persistencia simulada')
      expect(mocks.order).toHaveBeenCalledWith({ data: expect.objectContaining({
        total, subtotal, taxTotal: tax, paymentStatus: 'pago_recibido'
      }) })
      expect(mocks.items).toHaveBeenCalledWith({ data: [expect.objectContaining({ total, subtotal, taxAmount: tax })] })
      expect(mocks.payment).toHaveBeenCalledWith({ data: expect.objectContaining({ amount: total }) })
    }
  )
})

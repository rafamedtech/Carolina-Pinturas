import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import type { AppUser } from '../../app/types/siigo'

const mocks = vi.hoisted(() => ({
  orderFindFirst: vi.fn(),
  customerFindUnique: vi.fn(),
  statusFindFirst: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn()
}))

vi.mock('../../server/utils/prisma', () => {
  const client = {
    salesOrder: { findFirst: mocks.orderFindFirst, updateMany: mocks.updateMany },
    siigoCustomer: { findUnique: mocks.customerFindUnique },
    orderStatus: { findFirst: mocks.statusFindFirst },
    $queryRaw: vi.fn(),
    $transaction: mocks.transaction
  }
  return { usePrisma: () => client }
})
vi.stubGlobal('createError', createError)

const { assertCanOrderForCustomer } = await import('../../server/utils/order-internal-customer')
const { updateOrder, updateOrderStatus } = await import('../../server/utils/orders')
const { updateOrderSchema } = await import('../../server/utils/order-validation')

const id = '00000000-0000-4000-8000-000000000001'
const otherCustomerId = '00000000-0000-4000-8000-000000000002'
const user = (role: AppUser['role']): AppUser => ({ id, name: role, email: `${role}@example.test`, role, repartidorId: null })
const bodyShop = { isInternalOrderCustomer: true, cvrWorkshopSlug: 'carroceria' }
const internal = { isInternalOrderCustomer: true, cvrWorkshopSlug: null }
const regular = { isInternalOrderCustomer: false, cvrWorkshopSlug: null }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.transaction.mockImplementation(async (callback: (tx: unknown) => unknown) => callback({
    $queryRaw: vi.fn(),
    salesOrder: { findFirst: mocks.orderFindFirst, updateMany: mocks.updateMany },
    orderStatus: { findFirst: mocks.statusFindFirst },
    salesOrderItem: { findMany: async () => [] }
  }))
  mocks.statusFindFirst.mockResolvedValue({ key: 'ingresado' })
  // Si una guarda deja pasar, la prueba se detiene aquí en lugar de seguir con inventario.
  mocks.updateMany.mockRejectedValue(new Error('guarda superada'))
})

describe('assertCanOrderForCustomer', () => {
  it('clientes internos y Carrocería: solo admin y mostrador', () => {
    for (const flags of [bodyShop, internal]) {
      expect(() => assertCanOrderForCustomer(flags, 'admin')).not.toThrow()
      expect(() => assertCanOrderForCustomer(flags, 'mostrador')).not.toThrow()
      for (const role of ['vendedor', 'repartidor', 'igualaciones', 'consulta'] as const) {
        expect(() => assertCanOrderForCustomer(flags, role)).toThrowError(expect.objectContaining({ statusCode: 403 }))
      }
    }
  })

  it('un cliente normal o desconocido no cambia', () => {
    expect(() => assertCanOrderForCustomer(regular, 'vendedor')).not.toThrow()
    expect(() => assertCanOrderForCustomer(null, 'repartidor')).not.toThrow()
  })
})

describe('editar una cotización', () => {
  const input = updateOrderSchema.parse({
    customerId: otherCustomerId,
    orderDate: '2026-12-10',
    lines: [{ productId: id, quantity: 1 }],
    version: 1
  })

  it('vendedor no cambia el cliente a uno interno', async () => {
    mocks.orderFindFirst.mockResolvedValue({ statusKey: 'borrador', customerId: id, items: [] })
    mocks.customerFindUnique.mockResolvedValue(internal)
    await expect(updateOrder(id, input, user('vendedor'), { id: otherCustomerId } as never, new Map(), null))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.customerFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: otherCustomerId } }))
  })

  it('sin cambio de cliente no consulta sus marcas', async () => {
    mocks.orderFindFirst.mockResolvedValue({ statusKey: 'borrador', customerId: otherCustomerId, items: [] })
    await expect(updateOrder(id, input, user('vendedor'), { id: otherCustomerId } as never, new Map(), null))
      .rejects.not.toMatchObject({ statusCode: 403 })
    expect(mocks.customerFindUnique).not.toHaveBeenCalled()
  })
})

describe('convertir una cotización en pedido', () => {
  const order = (customer: typeof regular, cvrServiceOrderId: string | null = null) => ({
    statusKey: 'borrador',
    version: 1,
    repartidorId: id,
    total: { toString: () => '100' },
    cvrServiceOrderId,
    customer,
    credit: null
  })

  it('Carrocería sin orden de trabajo: 422', async () => {
    mocks.orderFindFirst.mockResolvedValue(order(bodyShop))
    await expect(updateOrderStatus(id, { statusKey: 'ingresado', version: 1 }, user('mostrador')))
      .rejects.toMatchObject({ statusCode: 422 })
    expect(mocks.updateMany).not.toHaveBeenCalled()
  })

  it('Carrocería con orden de trabajo pasa la guarda', async () => {
    mocks.orderFindFirst.mockResolvedValue(order(bodyShop, id))
    await expect(updateOrderStatus(id, { statusKey: 'ingresado', version: 1 }, user('mostrador')))
      .rejects.toThrow('guarda superada')
  })

  it('reabrir un pedido cancelado aplica las mismas reglas', async () => {
    mocks.orderFindFirst.mockResolvedValue({ ...order(internal), statusKey: 'cancelado' })
    await expect(updateOrderStatus(id, { statusKey: 'ingresado', version: 1 }, user('vendedor')))
      .rejects.toMatchObject({ statusCode: 403 })
    mocks.orderFindFirst.mockResolvedValue({ ...order(bodyShop), statusKey: 'cancelado' })
    await expect(updateOrderStatus(id, { statusKey: 'ingresado', version: 1 }, user('mostrador')))
      .rejects.toMatchObject({ statusCode: 422 })
    mocks.orderFindFirst.mockResolvedValue({ ...order(regular), statusKey: 'cancelado' })
    await expect(updateOrderStatus(id, { statusKey: 'ingresado', version: 1 }, user('vendedor')))
      .rejects.toThrow('guarda superada')
  })

  it('vendedor no convierte la cotización de un cliente interno', async () => {
    mocks.orderFindFirst.mockResolvedValue(order(internal))
    await expect(updateOrderStatus(id, { statusKey: 'ingresado', version: 1 }, user('vendedor')))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.updateMany).not.toHaveBeenCalled()
  })
})

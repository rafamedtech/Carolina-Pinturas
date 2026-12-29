import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { createOrder, updateOrder } from '../../server/utils/orders'
import { createOrderSchema, updateOrderSchema } from '../../server/utils/order-validation'
import type { AppUser, SiigoCustomer, SiigoProduct } from '../../app/types/siigo'

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findStatus: vi.fn(),
  findCustomer: vi.fn(),
  write: vi.fn(),
  request: vi.fn(),
  transaction: vi.fn()
}))
vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({
    salesOrder: { findFirst: mocks.findFirst },
    orderStatus: { findFirst: mocks.findStatus },
    siigoCustomer: { findUnique: mocks.findCustomer },
    $transaction: mocks.transaction
  })
}))
vi.mock('../../server/utils/product-catalog-persistence', () => ({ fillProductAccountGroups: mocks.write }))
vi.mock('../../server/utils/siigo-persistence', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/siigo-persistence')>(),
  upsertSiigoCustomer: mocks.write
}))
vi.mock('../../server/utils/inventory', () => ({ inventoryRequest: mocks.request }))
vi.stubGlobal('createError', createError)

const id = '00000000-0000-4000-8000-000000000001'
const otherId = '00000000-0000-4000-8000-000000000002'
const admin: AppUser = { id, name: 'Admin', email: 'admin@example.com', role: 'admin', repartidorId: null }
const mostrador: SiigoCustomer = { id, name: ['MOSTRADOR', '.'] }
const delivery = { id, nombre: 'Repartidor', telefono: null, esMostrador: false }
const counter = { id, nombre: 'MOSTRADOR', telefono: null, esMostrador: true }
const product: SiigoProduct = { id, code: 'PIN1', name: 'Pintura', prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 100 }] }] }
const products = new Map([[id, product]])
const lines = [{ productId: id, quantity: 1 }]
const createInput = createOrderSchema.parse({ customerId: id, repartidorId: id, orderDate: '2026-12-28', lines })
const updateInput = updateOrderSchema.parse({ customerId: id, repartidorId: id, version: 1, orderDate: '2026-12-28', lines })
const rejection = { statusCode: 422, statusMessage: 'El cliente MOSTRADOR solo se usa en ventas de mostrador.' }
const reachedWrite = new Error('Escritura alcanzada')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findStatus.mockResolvedValue({ key: 'ingresado' })
  mocks.findCustomer.mockResolvedValue(null)
  mocks.request.mockRejectedValue(reachedWrite)
  mocks.transaction.mockRejectedValue(reachedWrite)
})

function existingOrder(customerId: string, statusKey = 'borrador') {
  mocks.findFirst.mockResolvedValue({ statusKey, customerId, orderDate: new Date('2026-12-28'), paymentStatus: updateInput.paymentStatus, items: [{ productId: id }] })
}

describe('cliente MOSTRADOR · crear pedido', () => {
  it.each([
    ['con repartidor', delivery, mostrador],
    ['sin repartidor', null, mostrador],
    ['sin punto', delivery, { id, name: ['Mostrador'] }]
  ])('rechaza un pedido que no es de mostrador (%s) antes de escribir', async (_caso, repartidor, customer) => {
    await expect(createOrder(createInput, admin, customer, products, repartidor)).rejects.toMatchObject(rejection)
    expect(mocks.write).not.toHaveBeenCalled()
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('acepta la venta de mostrador', async () => {
    await expect(createOrder(createInput, admin, mostrador, products, counter)).rejects.toBe(reachedWrite)
  })

  it('no afecta a otros clientes', async () => {
    await expect(createOrder(createInput, admin, { id, name: ['Mostrador Norte'] }, products, delivery)).rejects.toBe(reachedWrite)
  })
})

describe('cliente MOSTRADOR · editar pedido', () => {
  it('rechaza cambiar un pedido que no es de mostrador a MOSTRADOR', async () => {
    existingOrder(otherId)
    await expect(updateOrder(id, updateInput, admin, mostrador, products, delivery)).rejects.toMatchObject(rejection)
    expect(mocks.write).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('acepta cambiar a MOSTRADOR en una venta de mostrador', async () => {
    existingOrder(otherId)
    await expect(updateOrder(id, updateInput, admin, mostrador, products, counter)).rejects.toBe(reachedWrite)
  })

  it.each(['borrador', 'confirmado'])('sigue editando el pedido histórico que ya lo usa (%s)', async (statusKey) => {
    existingOrder(id, statusKey)
    await expect(updateOrder(id, updateInput, admin, mostrador, products, delivery)).rejects.toBe(reachedWrite)
  })
})

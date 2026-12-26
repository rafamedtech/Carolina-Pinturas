import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUser, SiigoProduct } from '../../app/types/siigo'

const mocks = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  supplier: vi.fn(),
  product: vi.fn(),
  snapshot: vi.fn(),
  transaction: vi.fn()
}))

vi.mock('../../server/utils/prisma', () => ({ usePrisma: () => mocks.db }))
vi.mock('../../server/utils/siigo-customer-detail', () => ({ getSiigoCustomerDetail: mocks.supplier }))
vi.mock('../../server/utils/stored-products', () => ({ getStoredProduct: mocks.product }))
vi.mock('../../server/utils/product-catalog-persistence', () => ({ fillProductAccountGroups: mocks.snapshot }))

const { mutatePurchase } = await import('../../server/utils/purchases')

describe('compras: límite de la transacción', () => {
  const orderId = randomUUID()
  const providerId = randomUUID()
  const productId = randomUUID()
  const itemId = randomUUID()
  const user: AppUser = {
    id: randomUUID(),
    name: 'Administración',
    email: 'admin@example.test',
    role: 'admin',
    repartidorId: null
  }
  const product: SiigoProduct = {
    id: productId,
    code: 'P-1',
    name: 'Pintura',
    active: true,
    prices: [],
    taxes: [],
    warehouses: [],
    components: []
  }
  const row = {
    id: orderId,
    folio: 1,
    status: 'borrador',
    version: 1,
    providerId,
    providerName: 'Proveedor',
    providerRfc: null,
    providerPayload: {},
    date: new Date('2026-09-22T00:00:00Z'),
    currencyCode: 'MXN',
    subtotal: 10,
    vatRate: 0 as const,
    vatAmount: 0,
    total: { toString: () => '10' },
    notes: '',
    createdBy: user.email,
    createdAt: new Date(),
    updatedAt: new Date(),
    items: [{
      id: itemId,
      orderId,
      productId,
      position: 0,
      code: product.code,
      name: product.name,
      productPayload: {},
      quantity: { toString: () => '1' },
      unitCost: { toString: () => '10' },
      total: { toString: () => '10' }
    }],
    receipts: [],
    invoices: [],
    events: []
  }

  beforeEach(() => {
    vi.clearAllMocks()
    const tx = {
      $queryRaw: vi.fn(),
      siigoProduct: { findMany: vi.fn().mockResolvedValue([{ ...product, internalKind: 'product' }]) },
      productWrite: { count: vi.fn().mockResolvedValue(0) },
      purchaseOrder: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue(row),
        update: vi.fn().mockResolvedValue(row)
      },
      purchaseItem: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
      purchaseEvent: { create: vi.fn().mockResolvedValue({}) }
    }
    mocks.transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx))
    mocks.db = {
      siigoCustomer: { findUnique: vi.fn().mockResolvedValue({ isSupplier: true, active: true }) },
      purchaseEvent: { findUnique: vi.fn().mockResolvedValue(null) },
      purchaseOrder: { findUnique: vi.fn().mockResolvedValue(row) },
      $transaction: mocks.transaction
    }
    mocks.supplier.mockResolvedValue({ id: providerId, name: ['Proveedor'], type: 'Supplier', active: true })
    mocks.product.mockResolvedValue(product)
    mocks.snapshot.mockResolvedValue(undefined)
  })

  it('completa las líneas de producto en una sola llamada antes de abrir la transacción que reemplaza las partidas', async () => {
    const result = await mutatePurchase(orderId, {
      requestId: randomUUID(),
      version: 1,
      command: {
        action: 'edit',
        draft: {
          providerId,
          date: '2026-09-22',
          currencyCode: 'MXN',
          vatRate: 0,
          notes: 'Actualizada',
          items: [{ productId, quantity: 1, unitCost: 10 }]
        }
      }
    }, user)

    expect(result.id).toBe(orderId)
    expect(mocks.snapshot).toHaveBeenCalledExactlyOnceWith(mocks.db, [productId])
    expect(mocks.snapshot.mock.invocationCallOrder[0]).toBeLessThan(mocks.transaction.mock.invocationCallOrder[0]!)
  })
})

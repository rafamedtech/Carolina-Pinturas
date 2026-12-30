import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import Decimal from 'decimal.js'
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest'
import { createError } from 'h3'
import { PrismaClient } from '../../generated/prisma/client'
import type { AppUser, SiigoProduct } from '../../app/types/siigo'
import type { InventoryCommand } from '../../shared/schemas/inventory'
import type { PurchaseAction } from '../../shared/schemas/purchase'
import { createOrderSchema, updateOrderSchema } from '../../server/utils/order-validation'

const require = createRequire(import.meta.url)
const { PrismaPg } = require('@prisma/adapter-pg') as typeof import('@prisma/adapter-pg')
const { Client } = require('pg') as typeof import('pg')

const mocks = vi.hoisted(() => ({ db: vi.fn(), supplier: vi.fn(), product: vi.fn(), mutation: vi.fn(), list: vi.fn() }))
vi.mock('../../server/utils/prisma', () => ({ usePrisma: mocks.db }))
vi.mock('../../server/utils/siigo-customer-detail', () => ({ getSiigoCustomerDetail: mocks.supplier }))
vi.mock('../../server/utils/siigo-products', async importOriginal => ({ ...(await importOriginal<object>()), getProductDetail: mocks.product, mutateProduct: mocks.mutation, validateProductReferences: vi.fn(), listProducts: mocks.list }))
vi.stubGlobal('createError', createError)
const { executeInventory, listInventory, orderInventoryView, orderReturnContext } = await import('../../server/utils/inventory')
const { getOrder, createOrder, updateOrder, updateOrderStatus, updateOrderItemQuantity } = await import('../../server/utils/orders')
const { createPurchase, mutatePurchase } = await import('../../server/utils/purchases')
const { listPurchaseHistory } = await import('../../server/utils/purchase-history')
const { persistProductCatalog, fillProductAccountGroups } = await import('../../server/utils/product-catalog-persistence')
const { saveManagedProduct, recoverProductWrite, retryProductWrite, reviewProductWrite } = await import('../../server/utils/managed-products')
const { attachProductCompositions, validateComposition } = await import('../../server/utils/product-compositions')
const { productMutationInput } = await import('../../app/utils/siigoProductMutation')
const { createInternalExpense, voidInternalExpense } = await import('../../server/utils/internal-expenses')
const url = process.env.INVENTORY_TEST_DATABASE_URL
const suite = url ? describe : describe.skip
suite('inventario: PostgreSQL aislado, sin conexión Siigo', () => {
  const name = `inventory_test_${randomUUID().replaceAll('-', '')}`
  let adminConnection: InstanceType<typeof Client>
  let db: PrismaClient
  let a: string, b: string, initialProduct: string, serviceProduct: string, historicalProduct: string, legacyId: string
  let historicalPurchase: Awaited<ReturnType<typeof createPurchase>>
  const user: AppUser = { id: randomUUID(), name: 'Prueba Inventario', email: `${name}@example.test`, role: 'admin', repartidorId: null }
  const customer = { id: randomUUID(), name: ['Prueba inventario'], type: 'Supplier', active: true }
  const courier = { id: randomUUID(), nombre: 'Prueba', telefono: null, esMostrador: false }
  const counter = { id: randomUUID(), nombre: 'Mostrador prueba', telefono: null, esMostrador: true }
  const today = '2026-10-05'
  const command = (c: InventoryCommand['command'], actor = user) => executeInventory({ requestId: randomUUID(), command: c }, actor)
  const balance = (productId: string, warehouseId = a) => db.inventoryBalance.findUniqueOrThrow({ where: { warehouseId_productId: { warehouseId, productId } } })
  async function product(type = 'Product') {
    const id = randomUUID()
    await db.siigoProduct.create({ data: { id, code: id.slice(0, 8), name: 'Pintura prueba', type, stockControl: false, active: true, rawPayload: {} } })
    return id
  }
  async function entry(productId: string, quantity = '10', warehouseId = a) {
    return command({ action: 'move', type: 'entrada', warehouseId, date: today, reason: 'Entrada de prueba', lines: [{ productId, quantity }] })
  }
  async function composite(components: Array<{ productId: string, quantity: string }>) {
    const id = await product()
    await db.siigoProduct.update({ where: { id }, data: { internalKind: 'composite', internalComponents: { create: components.map(c => ({ componentId: c.productId, quantity: c.quantity })) } } })
    await db.inventoryProduct.update({ where: { productId: id }, data: { enabled: false } })
    return id
  }
  async function sale(productId: string, quantity: number, statusKey = 'confirmado', direct = false, requestId = randomUUID(), paid = false) {
    const p = await db.siigoProduct.findUniqueOrThrow({ where: { id: productId } })
    const snapshot: SiigoProduct = { id: p.id, name: p.name, code: p.code, type: p.type ?? 'Product', active: true, stock_control: false, prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 10 }] }] }
    const reparto = direct ? counter : courier
    return createOrder(createOrderSchema.parse({ requestId, customerId: customer.id, warehouseId: a, repartidorId: reparto.id, statusKey, orderDate: today, ...(paid ? { initialPayment: { requestId, paymentMethod: 'efectivo', date: today } } : {}), lines: [{ productId, quantity }] }), user, customer, new Map([[productId, snapshot]]), reparto)
  }
  const transition = async (id: string, statusKey: string) => {
    const order = await db.salesOrder.findUniqueOrThrow({ where: { id } })
    return updateOrderStatus(id, { statusKey, version: order.version }, user)
  }
  beforeAll(async () => {
    const target = new URL(url!)
    if (!['127.0.0.1', 'localhost'].includes(target.hostname)) throw new Error('Las pruebas solo permiten PostgreSQL local.')
    adminConnection = new Client({ connectionString: url })
    await adminConnection.connect()
    await adminConnection.query(`CREATE DATABASE "${name}"`)
    target.pathname = `/${name}`
    const setup = new Client({ connectionString: target.toString() })
    await setup.connect()
    try {
      const ddl = execFileSync('bunx', ['--no-install', 'prisma', 'migrate', 'diff', '--from-empty', '--to-schema', 'prisma/schema.prisma', '--script'], { encoding: 'utf8' })
      await setup.query(ddl)
      // Exercise the actual additive migration against the previous schema.
      await setup.query('ALTER TABLE siigo_products DROP COLUMN initial_unit_cost, DROP COLUMN initial_cost_currency, DROP COLUMN unit_cost, DROP COLUMN cost_currency; ALTER TABLE inventory_count_lines DROP COLUMN unit_cost, DROP COLUMN cost_currency;')
      await setup.query(readFileSync('supabase/migrations/20261006183611_product_inventory_cost.sql', 'utf8'))
      const migration = readFileSync('supabase/migrations/20261005171346_internal_inventory.sql', 'utf8')
      await setup.query(migration.slice(migration.indexOf('INSERT INTO public.inventory_settings')))
      // Apply the additive composition migration to a genuine previous schema.
      await setup.query('DROP TABLE product_components, product_writes; ALTER TABLE siigo_products DROP COLUMN internal_kind, DROP COLUMN composition_version; ALTER TABLE sales_order_items DROP COLUMN inventory_recipe;')
      await setup.query(readFileSync('supabase/migrations/20261018190553_internal_product_compositions.sql', 'utf8'))
      await setup.query('ALTER TABLE expenses DROP COLUMN product_id; ALTER TABLE siigo_products DROP COLUMN available_for_purchase, DROP COLUMN available_for_sale, DROP COLUMN available_for_expense;')
      await setup.query(readFileSync('supabase/migrations/20261020160134_internal_product_availability.sql', 'utf8'))
      await setup.query('ALTER TABLE inventory_settings DROP COLUMN default_order_warehouse_id;')
      await setup.query(readFileSync('supabase/migrations/20261208173000_default_order_warehouse.sql', 'utf8'))
      await setup.query('DROP TABLE internal_expense_items, internal_expenses;')
      await setup.query(readFileSync('supabase/migrations/20261216200000_internal_expenses.sql', 'utf8'))
    } finally { await setup.end() }
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString(), max: 8 }) })
    mocks.db.mockReturnValue(db)
    await db.appUser.create({ data: { userId: user.id, name: user.name, email: user.email, role: user.role } })
    await db.siigoCustomer.create({ data: { id: customer.id, name: customer.name, displayName: customer.name[0]!, type: 'Supplier', isCustomer: true, isSupplier: true, active: true, rawPayload: {} } })
    await db.repartidor.createMany({ data: [{ ...courier, activo: true }, { ...counter, activo: true }] })
    await db.orderStatus.createMany({ data: ['borrador', 'ingresado', 'confirmado', 'surtido', 'en_espera', 'en_camino', 'entregado', 'cancelado'].map((key, index) => ({ key, label: key, sortOrder: index })) })
    a = (await command({ action: 'warehouse', code: 'A', name: 'Principal', address: '', active: true }) as { id: string }).id
    b = (await command({ action: 'warehouse', code: 'B', name: 'Secundario', address: '', active: true }) as { id: string }).id
    initialProduct = await product()
    serviceProduct = await product('Service')
    await command({ action: 'move', type: 'inicial', warehouseId: a, date: today, reason: 'Conteo inicial', lines: [{ productId: initialProduct, quantity: '10.123456', unitCost: '8.123456', costCurrency: 'MXN' }] })
    legacyId = (await sale(initialProduct, 2, 'entregado', true)).id
    historicalProduct = await product()
    mocks.supplier.mockResolvedValue(customer)
    mocks.product.mockResolvedValue({ id: historicalProduct, code: 'HIST', name: 'Producto histórico', active: true })
    historicalPurchase = await createPurchase({ requestId: randomUUID(), draft: { vatRate: 0, providerId: customer.id, date: today, currencyCode: 'MXN', notes: '', items: [{ productId: historicalProduct, quantity: 3, unitCost: 10 }] } }, user)
    historicalPurchase = await mutatePurchase(historicalPurchase.id, { requestId: randomUUID(), version: historicalPurchase.version, command: { action: 'confirm' } }, user)
    historicalPurchase = await mutatePurchase(historicalPurchase.id, { requestId: randomUUID(), version: historicalPurchase.version, command: { action: 'receive', date: today, items: [{ itemId: historicalPurchase.items[0]!.id, quantity: 1 }] } }, user)
    const initialCount = await command({ action: 'countCreate', warehouseId: b, date: today, reason: 'Conteo inicial real' }) as { id: string }
    for (const productId of [initialProduct, historicalProduct]) {
      const current = await db.inventoryCount.findUniqueOrThrow({ where: { id: initialCount.id } })
      await command({ action: 'countAdd', id: current.id, version: current.version, productId })
    }
    let count = await db.inventoryCount.findUniqueOrThrow({ where: { id: initialCount.id }, include: { lines: true } })
    await command({ action: 'countEdit', id: count.id, version: count.version, lines: count.lines.map(l => ({ productId: l.productId, counted: '1.250001', unitCost: l.productId === initialProduct ? '8.123456' : '7.000001', costCurrency: 'MXN' })) })
    count = await db.inventoryCount.findUniqueOrThrow({ where: { id: count.id }, include: { lines: true } })
    await command({ action: 'countSubmit', id: count.id, version: count.version })
    count = await db.inventoryCount.findUniqueOrThrow({ where: { id: count.id }, include: { lines: true } })
    await command({ action: 'countApply', id: count.id, version: count.version })
    await command({ action: 'activate', version: 1 })
  })
  it('cambia todos los productos filtrados entre páginas y conserva los demás', async () => {
    const ids: string[] = []
    for (let i = 0; i < 27; i++) {
      const id = await product()
      ids.push(id)
      await db.siigoProduct.update({ where: { id }, data: { code: `BULK-TEST-${i}` } })
    }
    const filters = { search: 'BULK-TEST-' }
    const filtered = await listInventory('products', { ...filters, page: 1, page_size: 25 }) as { results: unknown[], pagination: { totalResults: number } }
    expect(filtered.results).toHaveLength(25)
    expect(filtered.pagination.totalResults).toBe(27)
    expect(await command({ action: 'trackingFiltered', enabled: false, filters })).toMatchObject({ updated: 27 })
    expect(await db.inventoryProduct.count({ where: { productId: { in: ids }, enabled: false } })).toBe(27)
    expect((await db.inventoryProduct.findUniqueOrThrow({ where: { productId: initialProduct } })).enabled).toBe(true)
    const disabled = await listInventory('products', { ...filters, tracking: 'disabled', page: 1, page_size: 100 }) as { results: unknown[] }
    expect(disabled.results).toHaveLength(27)
    expect(await command({ action: 'trackingFiltered', enabled: true, filters: { ...filters, tracking: 'disabled' } })).toMatchObject({ updated: 27 })
    expect(await db.inventoryProduct.count({ where: { productId: { in: ids }, enabled: true } })).toBe(27)
    await expect(command({ action: 'trackingFiltered', enabled: false, filters }, { ...user, role: 'mostrador' })).rejects.toThrow('administrador')
  })

  it('revierte todo el cambio filtrado si un producto tiene existencias', async () => {
    const ids = [await product(), await product()].sort()
    for (const [index, id] of ids.entries()) await db.siigoProduct.update({ where: { id }, data: { code: `BULK-BLOCK-${index}` } })
    await entry(ids[1]!)
    await expect(command({ action: 'trackingFiltered', enabled: false, filters: { search: 'BULK-BLOCK-' } })).rejects.toThrow('existencias')
    expect(await db.inventoryProduct.count({ where: { productId: { in: ids }, enabled: true } })).toBe(2)
  })

  it('guarda el costo faltante de una entrada sin reemplazar costos ya registrados', async () => {
    const id = await product()
    await command({ action: 'move', type: 'entrada', warehouseId: a, date: today, reason: 'Entrada con costo', lines: [{ productId: id, quantity: '2', unitCost: '23.123456', costCurrency: 'USD' }] })
    const current = () => db.siigoProduct.findUniqueOrThrow({ where: { id } })
    expect((await current()).unitCost?.toString()).toBe('23.123456')
    expect((await current()).costCurrency).toBe('USD')
    const catalog = await listInventory('products', { page: 1, page_size: 100, search: '', productId: id }) as { results: Array<{ unitCost: string, costCurrency: string }> }
    expect(catalog.results[0]).toMatchObject({ unitCost: '23.123456', costCurrency: 'USD' })
    await command({ action: 'move', type: 'entrada', warehouseId: b, date: today, reason: 'Entrada posterior', lines: [{ productId: id, quantity: '1', unitCost: '99', costCurrency: 'MXN' }] })
    expect((await current()).unitCost?.toString()).toBe('23.123456')
    expect((await current()).costCurrency).toBe('USD')
  })

  it('conserva el costo inicial hasta recibir compras; respeta fechas y restaura costos al anular', async () => {
    const currentCost = () => db.siigoProduct.findUniqueOrThrow({ where: { id: initialProduct } })
    expect((await currentCost()).unitCost?.toString()).toBe('8.123456')
    expect((await currentCost()).initialUnitCost?.toString()).toBe('8.123456')
    // Backfill uses the same selection rule and preserves the separate baseline.
    const migration = readFileSync('supabase/migrations/20261006183611_product_inventory_cost.sql', 'utf8')
    await db.$executeRawUnsafe(migration.slice(migration.indexOf('UPDATE public.siigo_products')))
    expect((await db.siigoProduct.findUniqueOrThrow({ where: { id: historicalProduct } })).unitCost?.toString()).toBe('10')
    await expect(db.$executeRaw`UPDATE siigo_products SET unit_cost = NULL, cost_currency = 'MXN' WHERE id = ${initialProduct}::uuid`).rejects.toThrow()

    const purchases: Array<Awaited<ReturnType<typeof createPurchase>>> = []
    const buy = async (cost: number, receiptDate: string, currencyCode: 'MXN' | 'USD' = 'MXN') => {
      const p = await currentCost()
      mocks.product.mockResolvedValue({ id: p.id, code: p.code, name: p.name, active: true })
      let purchase = await createPurchase({ requestId: randomUUID(), draft: { vatRate: 0, providerId: customer.id, date: receiptDate, currencyCode, notes: '', items: [{ productId: p.id, quantity: 2, unitCost: cost }] } }, user)
      const before = (await currentCost()).unitCost?.toString()
      purchase = await mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: { action: 'confirm' } }, user)
      expect((await currentCost()).unitCost?.toString()).toBe(before)
      const input = { requestId: randomUUID(), version: purchase.version, command: { action: 'receive' as const, warehouseId: a, date: receiptDate, items: [{ itemId: purchase.items[0]!.id, quantity: 1 }] } }
      purchase = await mutatePurchase(purchase.id, input, user)
      await mutatePurchase(purchase.id, input, user)
      purchases.push(purchase)
      return purchase
    }
    await buy(12.123456, '2026-10-05')
    expect((await currentCost()).unitCost?.toString()).toBe('12.123456')
    await buy(15.000001, '2026-10-06', 'USD')
    expect((await currentCost()).costCurrency).toBe('USD')
    await buy(9, '2026-10-04')
    expect((await currentCost()).unitCost?.toString()).toBe('15.000001')
    const voidReceipt = async (purchase: typeof purchases[number]) => mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: { action: 'voidReceipt', id: purchase.receipts[0]!.id, reason: 'Corrección de compra' } }, user)
    await voidReceipt(purchases[2]!)
    expect((await currentCost()).unitCost?.toString()).toBe('15.000001')
    await voidReceipt(purchases[1]!)
    expect((await currentCost()).unitCost?.toString()).toBe('12.123456')
    expect((await currentCost()).costCurrency).toBe('MXN')
    await voidReceipt(purchases[0]!)
    expect((await currentCost()).unitCost?.toString()).toBe('8.123456')
    // Catalog synchronization must preserve local cost fields.
    await persistProductCatalog(db, [{ id: initialProduct, code: 'COST', name: 'Pintura prueba', type: 'Product', active: true }])
    expect((await currentCost()).unitCost?.toString()).toBe('8.123456')
    mocks.product.mockResolvedValue({ id: historicalProduct, code: 'HIST', name: 'Producto histórico', active: true })
  })
  it('guarda la línea de producto al sincronizar y la completa sin reescribir filas al día', async () => {
    const [first, second, empty] = [await product(), await product(), await product()]
    const read = (id: string) => db.siigoProduct.findUniqueOrThrow({ where: { id } })
    const base = await read(first)
    const snapshot: SiigoProduct = { id: first, code: base.code, name: base.name, type: 'Product', active: true }
    await persistProductCatalog(db, [{ ...snapshot, account_group: { id: 7, name: 'Pinturas' } }])
    expect(await read(first)).toMatchObject({ accountGroupId: 7, accountGroupName: 'Pinturas' })
    // Una respuesta sin línea no borra la que ya estaba guardada.
    await persistProductCatalog(db, [snapshot])
    expect(await read(first)).toMatchObject({ accountGroupId: 7, accountGroupName: 'Pinturas' })
    // Fila sincronizada antes de guardar la línea: solo existe en raw_payload.
    await db.siigoProduct.update({ where: { id: second }, data: { rawPayload: { account_group: { id: 9, name: 'Solventes' } } } })
    const before = await Promise.all([first, second, empty].map(read))
    const execute = vi.spyOn(db, '$executeRaw')
    await fillProductAccountGroups(db, [first, second, empty, second])
    expect(execute).toHaveBeenCalledTimes(1)
    execute.mockRestore()
    const after = await Promise.all([first, second, empty].map(read))
    expect(after[0]).toEqual(before[0])
    expect(after[1]).toEqual({ ...before[1], accountGroupId: 9, accountGroupName: 'Solventes' })
    expect(after[2]).toEqual(before[2])
  })
  it('serializa costos de recepciones simultáneas en almacenes distintos y vuelve a null sin costo inicial', async () => {
    const id = await product()
    const p = await db.siigoProduct.findUniqueOrThrow({ where: { id } })
    mocks.product.mockResolvedValue({ id, code: p.code, name: p.name, active: true })
    const orders = []
    for (const unitCost of [22, 33]) {
      let purchase = await createPurchase({ requestId: randomUUID(), draft: { vatRate: 0, providerId: customer.id, date: today, currencyCode: 'MXN', notes: '', items: [{ productId: id, quantity: 1, unitCost }] } }, user)
      purchase = await mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: { action: 'confirm' } }, user)
      orders.push(purchase)
    }
    expect((await db.siigoProduct.findUniqueOrThrow({ where: { id } })).unitCost).toBeNull()
    const received = await Promise.all(orders.map((purchase, index) => mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: { action: 'receive', warehouseId: index ? b : a, date: index ? '2026-10-06' : today, items: [{ itemId: purchase.items[0]!.id, quantity: 1 }] } }, user)))
    expect((await db.siigoProduct.findUniqueOrThrow({ where: { id } })).unitCost?.toString()).toBe('33')
    await Promise.all(received.map(purchase => mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: { action: 'voidReceipt', id: purchase.receipts[0]!.id, reason: 'Fin de prueba concurrente' } }, user)))
    const productAfter = await db.siigoProduct.findUniqueOrThrow({ where: { id } })
    expect(productAfter.unitCost).toBeNull()
    expect(productAfter.costCurrency).toBeNull()
    mocks.product.mockResolvedValue({ id: historicalProduct, code: 'HIST', name: 'Producto histórico', active: true })
  })
  it('solo las nuevas recepciones de compras históricas generan inventario tras la activación', async () => {
    const legacyReceipt = historicalPurchase.receipts[0]!
    expect(await db.inventoryMovement.count({ where: { receiptId: legacyReceipt.id } })).toBe(0)
    historicalPurchase = await mutatePurchase(historicalPurchase.id, { requestId: randomUUID(), version: historicalPurchase.version, command: { action: 'receive', warehouseId: b, date: today, items: [{ itemId: historicalPurchase.items[0]!.id, quantity: 1 }] } }, user)
    expect((await balance(historicalProduct, b)).quantity.toString()).toBe('2.250001')
    historicalPurchase = await mutatePurchase(historicalPurchase.id, { requestId: randomUUID(), version: historicalPurchase.version, command: { action: 'voidReceipt', id: legacyReceipt.id, reason: 'Anulación histórica' } }, user)
    expect((await balance(historicalProduct, b)).quantity.toString()).toBe('2.250001')
    expect(await db.inventoryMovement.count({ where: { receiptId: legacyReceipt.id } })).toBe(0)
  })
  afterAll(async () => {
    if (db) await db.$disconnect()
    if (adminConnection) {
      await adminConnection.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      await adminConnection.end()
    }
  })
  it('conserva seis decimales, excluye servicios y no hereda stock_control de Siigo', async () => {
    expect((await balance(initialProduct)).quantity.toString()).toBe('10.123456')
    expect((await balance(initialProduct, b)).quantity.toString()).toBe('1.250001')
    expect((await db.inventorySettings.findUniqueOrThrow({ where: { id: 1 } })).enabledAt).not.toBeNull()
    expect((await db.inventoryProduct.findUniqueOrThrow({ where: { productId: initialProduct } })).enabled).toBe(true)
    expect((await db.inventoryProduct.findUniqueOrThrow({ where: { productId: serviceProduct } })).enabled).toBe(false)
    expect(await db.inventoryMovement.count({ where: { orderId: legacyId } })).toBe(0)
    await transition(legacyId, 'cancelado')
    expect((await balance(initialProduct)).quantity.toString()).toBe('10.123456')
    await expect(command({ action: 'move', type: 'inicial', warehouseId: a, date: today, reason: 'Segundo saldo', lines: [{ productId: initialProduct, quantity: '1', unitCost: '8.123456', costCurrency: 'MXN' }] })).rejects.toThrow()
  })
  it('serializa reservas concurrentes, libera al cancelar y no permite sobreventa', async () => {
    const id = await product()
    await entry(id)
    const results = await Promise.allSettled([sale(id, 6), sale(id, 6)])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await balance(id)).reserved.toString()).toBe('6')
    const winner = results.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof sale>>>
    await transition(winner.value.id, 'surtido')
    await transition(winner.value.id, 'cancelado')
    expect((await balance(id)).reserved.toString()).toBe('0')
    expect((await balance(id)).quantity.toString()).toBe('10')
    expect(await db.inventoryReservation.count({ where: { productId: id } })).toBe(0)
  })
  it('conserva la reserva al surtir y en reparto, y registra la salida al entregar', async () => {
    const id = await product()
    await entry(id)
    const order = await sale(id, 3)
    const item = order.items[0]!
    const updated = await updateOrderItemQuantity(order.id, item.id, { quantity: 4, version: order.version }, user)
    expect((await balance(id)).reserved.toString()).toBe('4')
    await updateOrderStatus(order.id, { statusKey: 'surtido', version: updated.version }, user)
    expect((await balance(id)).quantity.toString()).toBe('10')
    expect((await balance(id)).reserved.toString()).toBe('4')
    expect((await orderInventoryView(order.id)).dispatched).toBe(false)
    await transition(order.id, 'en_camino')
    expect((await balance(id)).quantity.toString()).toBe('10')
    expect((await balance(id)).reserved.toString()).toBe('4')
    expect((await orderInventoryView(order.id)).dispatched).toBe(false)
    await transition(order.id, 'entregado')
    expect((await balance(id)).quantity.toString()).toBe('6')
    expect((await balance(id)).reserved.toString()).toBe('0')
    const after = await db.salesOrder.findUniqueOrThrow({ where: { id: order.id } })
    await expect(updateOrderItemQuantity(order.id, item.id, { quantity: 5, version: after.version }, user)).rejects.toThrow()
    await expect(transition(order.id, 'confirmado')).rejects.toThrow()
    await expect(transition(order.id, 'surtido')).rejects.toThrow()
    expect(await db.inventoryMovement.count({ where: { orderId: order.id, type: 'surtido' } })).toBe(1)
  })
  it('editar partidas reemplazadas y almacén conserva reservas por producto', async () => {
    const id = await product()
    await entry(id)
    await entry(id, '10', b)
    const order = await sale(id, 3)
    const p = await db.siigoProduct.findUniqueOrThrow({ where: { id } })
    const snapshot = { id, name: p.name, code: p.code, active: true, prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 10 }] }] }
    await updateOrder(order.id, updateOrderSchema.parse({ customerId: customer.id, repartidorId: courier.id, warehouseId: b, version: order.version, orderDate: today, paymentStatus: order.paymentStatus, lines: [{ productId: id, quantity: 5 }] }), user, customer, new Map([[id, snapshot]]), courier)
    expect((await balance(id, a)).reserved.toString()).toBe('0')
    expect((await balance(id, b)).reserved.toString()).toBe('5')
    await transition(order.id, 'cancelado')
  })
  it('venta de mostrador y reintentos crean una sola salida; pago y faltantes son atómicos', async () => {
    const id = await product()
    await entry(id)
    const requestId = randomUUID()
    const result = await Promise.all([sale(id, 4, 'confirmado', true, requestId, true), sale(id, 4, 'confirmado', true, requestId, true)])
    expect(result[0]!.id).toBe(result[1]!.id)
    expect(result[0]!.status.key).toBe('entregado')
    expect((await balance(id)).quantity.toString()).toBe('6')
    expect(await db.salesOrderPayment.count({ where: { orderId: result[0]!.id, provider: 'local' } })).toBe(1)
    const rejectedRequest = randomUUID()
    await expect(sale(id, 9, 'confirmado', true, rejectedRequest, true)).rejects.toThrow()
    expect(await db.salesOrderPayment.count({ where: { requestId: rejectedRequest } })).toBe(0)
    expect(await db.inventoryEvent.count({ where: { requestId: rejectedRequest } })).toBe(0)
    expect(await db.salesOrder.count({ where: { items: { some: { productId: id } } } })).toBe(1)
  })
  it('en espera conserva la reserva y solo la entrega descuenta una vez', async () => {
    const id = await product()
    await entry(id)
    const order = await sale(id, 3, 'ingresado')
    expect((await balance(id)).reserved.toString()).toBe('0')
    await transition(order.id, 'en_espera')
    expect((await balance(id)).reserved.toString()).toBe('0')
    await transition(order.id, 'confirmado')
    await transition(order.id, 'en_espera')
    expect((await balance(id)).reserved.toString()).toBe('3')
    await transition(order.id, 'en_camino')
    await transition(order.id, 'en_espera')
    expect((await balance(id)).quantity.toString()).toBe('10')
    expect((await balance(id)).reserved.toString()).toBe('3')
    await transition(order.id, 'entregado')
    expect((await balance(id)).quantity.toString()).toBe('7')
    expect((await balance(id)).reserved.toString()).toBe('0')
    expect(await db.inventoryMovement.count({ where: { orderId: order.id, type: 'surtido' } })).toBe(1)
  })
  it('agrupa partidas repetidas y excluye servicios de nuevas ventas', async () => {
    const id = await product()
    await entry(id, '5')
    const snapshot: SiigoProduct = { id, code: id.slice(0, 8), name: 'Pintura duplicada', active: true, prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 10 }] }] }
    const input = { requestId: randomUUID(), customerId: customer.id, warehouseId: a, repartidorId: courier.id, statusKey: 'confirmado', orderDate: today, lines: [{ productId: id, quantity: 2 }, { productId: id, quantity: 3 }] }
    const order = await createOrder(createOrderSchema.parse(input), user, customer, new Map([[id, snapshot]]), courier)
    expect((await balance(id)).reserved.toString()).toBe('5')
    expect(await db.inventoryReservation.count({ where: { orderId: order.id } })).toBe(1)
    await expect(createOrder(createOrderSchema.parse({ ...input, requestId: randomUUID(), lines: [{ productId: id, quantity: 1 }, { productId: id, quantity: 1 }] }), user, customer, new Map([[id, snapshot]]), courier)).rejects.toThrow()
    await transition(order.id, 'entregado')
    expect((await balance(id)).quantity.toString()).toBe('0')
    const dispatched = await db.salesOrder.findUniqueOrThrow({ where: { id: order.id } })
    await expect(updateOrder(order.id, updateOrderSchema.parse({ customerId: customer.id, repartidorId: courier.id, warehouseId: a, version: dispatched.version, orderDate: today, lines: [{ productId: id, quantity: 1 }, { productId: id, quantity: 4 }] }), user, customer, new Map([[id, snapshot]]), courier)).rejects.toThrow('después de la salida de inventario')
    const service: SiigoProduct = { ...snapshot, id: serviceProduct, code: 'SERV', type: 'Service' }
    await expect(createOrder(createOrderSchema.parse({ ...input, requestId: randomUUID(), warehouseId: null, lines: [{ productId: serviceProduct, quantity: 1 }] }), user, customer, new Map([[serviceProduct, service]]), courier)).rejects.toMatchObject({ statusCode: 422 })
  })
  it('cancelar no devuelve stock; devoluciones parciales están limitadas a lo surtido', async () => {
    const id = await product()
    await entry(id)
    const order = await sale(id, 4, 'entregado', true)
    await transition(order.id, 'cancelado')
    expect((await balance(id)).quantity.toString()).toBe('6')
    const movement = await db.inventoryMovement.findUniqueOrThrow({ where: { originKey: `order:${order.id}:dispatch` } })
    await command({ action: 'return', sourceMovementId: movement.id, warehouseId: a, date: today, reason: 'Devolución parcial', lines: [{ productId: id, quantity: '2' }] })
    expect((await balance(id)).quantity.toString()).toBe('8')
    await expect(command({ action: 'return', sourceMovementId: movement.id, warehouseId: a, date: today, reason: 'Excede lo surtido', lines: [{ productId: id, quantity: '3' }] })).rejects.toThrow()
  })
  it('registra devoluciones del pedido entregado y limita las unidades pendientes', async () => {
    const id = await product()
    await entry(id)
    const order = await sale(id, 4, 'en_camino')
    expect((await orderReturnContext(order.id)).source).toBeNull()
    await transition(order.id, 'entregado')
    await transition(order.id, 'en_espera')
    const { source } = await orderReturnContext(order.id)
    expect(source?.lines[0]?.remaining).toBe('4')
    const input = { action: 'return' as const, orderId: order.id, sourceMovementId: source!.id, warehouseId: b, date: today, reason: 'Devolución desde pedido', lines: [{ productId: id, quantity: '2' }] }
    await expect(command(input)).rejects.toThrow('entregado o cancelado')
    await transition(order.id, 'entregado')
    const another = await sale(id, 1, 'entregado', true)
    await expect(command({ ...input, orderId: another.id })).rejects.toThrow('salida de inventario de este pedido')

    const request = { requestId: randomUUID(), command: input }
    await executeInventory(request, user)
    await executeInventory(request, user)
    expect((await balance(id, b)).quantity.toString()).toBe('2')
    const context = await orderReturnContext(order.id)
    expect(context.source?.lines[0]?.remaining).toBe('2')
    expect(context.returns).toHaveLength(1)
    await expect(command({ ...input, lines: [{ productId: id, quantity: '3' }] })).rejects.toThrow('unidades pendientes')
    await command(input)
    expect((await orderReturnContext(order.id)).source?.lines).toEqual([])
  })
  it('CVR-05: dos entregas concurrentes respetan el stock y cada pedido descuenta una sola vez', async () => {
    const id = await product()
    await entry(id)
    const first = await sale(id, 6, 'ingresado'), second = await sale(id, 6, 'ingresado')
    const results = await Promise.allSettled([transition(first.id, 'entregado'), transition(second.id, 'entregado')])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((results.find(r => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 })
    expect((await balance(id)).quantity.toString()).toBe('4')
    expect((await balance(id)).reserved.toString()).toBe('0')
    expect(await db.inventoryMovement.count({ where: { orderId: { in: [first.id, second.id] }, type: 'surtido' } })).toBe(1)

    const third = await sale(id, 3)
    await transition(third.id, 'en_camino')
    const { version } = await db.salesOrder.findUniqueOrThrow({ where: { id: third.id } })
    const deliver = () => updateOrderStatus(third.id, { statusKey: 'entregado', version }, user)
    const retries = await Promise.allSettled([deliver(), deliver()])
    expect(retries.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await balance(id)).quantity.toString()).toBe('1')
    expect(await db.inventoryMovement.count({ where: { orderId: third.id } })).toBe(1)
  })
  it('CVR-05: iniciar el reparto sin disponibilidad se rechaza y deja el pedido como estaba', async () => {
    const id = await product()
    await entry(id, '2')
    const order = await sale(id, 3, 'ingresado')
    await expect(transition(order.id, 'en_camino')).rejects.toThrow('disponibilidad')
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: order.id } })).statusKey).toBe('ingresado')
    expect((await balance(id)).reserved.toString()).toBe('0')
  })
  it('CVR-05: una entrega fallida agrega cero salidas, en espera, cancelada o con error al confirmar', async () => {
    const id = await product()
    await entry(id)
    const movements = (orderId: string) => db.inventoryMovement.count({ where: { orderId } })
    const order = await sale(id, 4)
    await transition(order.id, 'en_camino')
    await transition(order.id, 'en_espera')
    expect((await balance(id)).reserved.toString()).toBe('4')
    expect(await movements(order.id)).toBe(0)
    await transition(order.id, 'en_camino')
    await transition(order.id, 'cancelado')
    expect((await balance(id)).quantity.toString()).toBe('10')
    expect((await balance(id)).reserved.toString()).toBe('0')
    expect(await movements(order.id)).toBe(0)
    expect((await db.salesOrderStatusHistory.findMany({ where: { orderId: order.id }, select: { toStatusKey: true } })).map(h => h.toStatusKey)).toContain('cancelado')

    // Falla después de registrar la salida, dentro de la misma transacción.
    const failing = await sale(id, 2)
    await transition(failing.id, 'en_camino')
    const { version } = await db.salesOrder.findUniqueOrThrow({ where: { id: failing.id } })
    const before = await balance(id)
    await expect(updateOrderStatus(failing.id, { statusKey: 'entregado', version, note: 'nota\u0000inválida' }, user)).rejects.toThrow()
    expect(await balance(id)).toEqual(before)
    expect(await movements(failing.id)).toBe(0)
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: failing.id } })).statusKey).toBe('en_camino')
    await transition(failing.id, 'cancelado')
  })
  it('CVR-05: en camino no se cambian cantidades, productos ni almacén', async () => {
    const id = await product()
    await entry(id)
    await entry(id, '10', b)
    const order = await sale(id, 3)
    await transition(order.id, 'en_camino')
    expect(await orderInventoryView(order.id)).toMatchObject({ dispatched: false, locked: true })
    expect(await getOrder(order.id, user)).toMatchObject({ inventoryDispatched: false, inventoryLocked: true })
    const { version } = await db.salesOrder.findUniqueOrThrow({ where: { id: order.id } })
    const p = await db.siigoProduct.findUniqueOrThrow({ where: { id } })
    const snapshot: SiigoProduct = { id, name: p.name, code: p.code, active: true, prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 10 }] }] }
    const edit = (warehouseId: string, quantity: number) => updateOrder(order.id, updateOrderSchema.parse({ customerId: customer.id, repartidorId: courier.id, warehouseId, version, orderDate: today, lines: [{ productId: id, quantity }] }), user, customer, new Map([[id, snapshot]]), courier)
    await expect(updateOrderItemQuantity(order.id, order.items[0]!.id, { quantity: 4, version }, user)).rejects.toThrow('en camino')
    await expect(edit(a, 4)).rejects.toThrow('en camino')
    await expect(edit(b, 3)).rejects.toThrow('en camino')
    await edit(a, 3)
    expect((await balance(id)).reserved.toString()).toBe('3')
    await transition(order.id, 'en_espera')
    expect((await orderInventoryView(order.id)).locked).toBe(false)
    await transition(order.id, 'cancelado')
  })
  it('CVR-05: un pedido con salida previa al cambio se entrega sin volver a descontar', async () => {
    const id = await product()
    await entry(id)
    const order = await sale(id, 3)
    await transition(order.id, 'entregado')
    // Estado equivalente al flujo anterior: en camino con la salida ya registrada.
    await db.salesOrder.update({ where: { id: order.id }, data: { statusKey: 'en_camino' } })
    expect(await orderInventoryView(order.id)).toMatchObject({ dispatched: true, locked: true })
    await transition(order.id, 'en_espera')
    await transition(order.id, 'en_camino')
    await transition(order.id, 'entregado')
    expect((await balance(id)).quantity.toString()).toBe('7')
    expect((await balance(id)).reserved.toString()).toBe('0')
    expect(await db.inventoryMovement.count({ where: { orderId: order.id } })).toBe(1)
  })
  it('CVR-05: un pedido cancelado tras la entrega conserva la salida y repone lo devuelto una sola vez', async () => {
    const id = await product()
    await entry(id)
    const order = await sale(id, 4)
    await transition(order.id, 'entregado')
    await transition(order.id, 'cancelado')
    expect((await balance(id)).quantity.toString()).toBe('6')
    const { source } = await orderReturnContext(order.id)
    const input = { action: 'return' as const, orderId: order.id, sourceMovementId: source!.id, warehouseId: a, date: today, reason: 'Devolución de pedido cancelado', lines: [{ productId: id, quantity: '4' }] }
    const request = { requestId: randomUUID(), command: input }
    const retries = await Promise.all([executeInventory(request, user), executeInventory(request, user)]) as Array<{ id: string }>
    expect(retries[0]!.id).toBe(retries[1]!.id)
    expect((await balance(id)).quantity.toString()).toBe('10')
    // Otra captura de la misma devolución, con identificador nuevo, tampoco repone.
    await expect(command(input)).rejects.toThrow('unidades pendientes')
    expect((await balance(id)).quantity.toString()).toBe('10')
    expect((await orderReturnContext(order.id)).returns).toHaveLength(1)
    await expect(transition(order.id, 'confirmado')).rejects.toThrow()
  })
  it('CVR-05: dos devoluciones simultáneas distintas no superan lo entregado', async () => {
    const id = await product()
    await entry(id)
    const order = await sale(id, 4)
    await transition(order.id, 'entregado')
    const { source } = await orderReturnContext(order.id)
    const giveBack = () => command({ action: 'return', orderId: order.id, sourceMovementId: source!.id, warehouseId: a, date: today, reason: 'Devolución simultánea', lines: [{ productId: id, quantity: '3' }] })
    const results = await Promise.allSettled([giveBack(), giveBack()])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await balance(id)).quantity.toString()).toBe('9')
  })
  it('CVR-05: un traspaso conserva el total y uno rechazado no mueve ningún producto', async () => {
    const id = await product(), scarce = await product()
    await entry(id)
    await entry(scarce, '1')
    const total = async (productId: string) => (await db.inventoryBalance.aggregate({ where: { productId }, _sum: { quantity: true } }))._sum.quantity!.toString()
    const move = (lines: Array<{ productId: string, quantity: string }>) => command({ action: 'move', type: 'traspaso', warehouseId: a, destinationId: b, date: today, reason: 'Traspaso CVR-05', lines })
    const { id: movementId } = await move([{ productId: id, quantity: '3.5' }]) as { id: string }
    expect(await total(id)).toBe('10')
    const lines = await db.inventoryMovementLine.findMany({ where: { movementId }, orderBy: { delta: 'asc' } })
    expect(lines.map(l => [l.warehouseId, l.delta.toString()])).toEqual([[a, '-3.5'], [b, '3.5']])
    await expect(move([{ productId: id, quantity: '1' }, { productId: scarce, quantity: '2' }])).rejects.toThrow('insuficientes')
    expect((await balance(id)).quantity.toString()).toBe('6.5')
    expect((await balance(id, b)).quantity.toString()).toBe('3.5')
    expect(await total(scarce)).toBe('1')
  })
  it('CVR-05: un conteo no se aplica mientras sus productos están en reparto', async () => {
    const id = await product()
    await entry(id)
    const order = await sale(id, 3)
    await transition(order.id, 'en_camino')
    const { id: countId } = await command({ action: 'countCreate', warehouseId: a, date: today, reason: 'Conteo con reparto' }) as { id: string }
    const current = () => db.inventoryCount.findUniqueOrThrow({ where: { id: countId } })
    await command({ action: 'countAdd', id: countId, version: (await current()).version, productId: id })
    await command({ action: 'countEdit', id: countId, version: (await current()).version, lines: [{ productId: id, counted: '7' }] })
    await command({ action: 'countSubmit', id: countId, version: (await current()).version })
    const { version } = await current()
    await expect(command({ action: 'countApply', id: countId, version })).rejects.toThrow('está en camino')
    expect((await balance(id)).quantity.toString()).toBe('10')
    await transition(order.id, 'entregado')
    // La entrega cambió el saldo: hay que actualizar la base y volver a contar.
    await expect(command({ action: 'countApply', id: countId, version })).rejects.toThrow('movimientos desde el conteo')
    expect((await balance(id)).quantity.toString()).toBe('7')
    await command({ action: 'countCancel', id: countId, version })
  })
  it('CVR-05: un producto inactivo conserva kardex, movimientos, reservas y devoluciones', async () => {
    const id = await product()
    await entry(id)
    const delivered = await sale(id, 2)
    await transition(delivered.id, 'entregado')
    const reserved = await sale(id, 1)
    await db.siigoProduct.update({ where: { id }, data: { active: false } })
    const { source } = await orderReturnContext(delivered.id)
    await command({ action: 'return', orderId: delivered.id, sourceMovementId: source!.id, warehouseId: a, date: today, reason: 'Devolución de inactivo', lines: [{ productId: id, quantity: '1' }] })
    const query = { page: 1, page_size: 25, search: '', productId: id }
    for (const resource of ['kardex', 'movements']) {
      const page = await listInventory(resource, query) as { results: Array<{ type: string }> }
      expect(page.results.map(r => r.type)).toEqual(['devolucion_cliente', 'surtido', 'entrada'])
    }
    expect(await listInventory('reservations', query)).toMatchObject({ results: [{ orderId: reserved.id }] })
    await transition(reserved.id, 'cancelado')
    expect((await listInventory('kardex', query) as { results: unknown[] }).results).toHaveLength(3)
  })
  it('recepciones parciales, devoluciones a proveedor y anulación afectan stock sin tocar pagos', async () => {
    const id = await product()
    mocks.supplier.mockResolvedValue(customer)
    const p = await db.siigoProduct.findUniqueOrThrow({ where: { id } })
    mocks.product.mockResolvedValue({ id, code: p.code, name: p.name, active: true })
    let purchase = await createPurchase({ requestId: randomUUID(), draft: { vatRate: 0, providerId: customer.id, date: today, currencyCode: 'MXN', notes: '', items: [{ productId: id, quantity: 10, unitCost: 10 }] } }, user)
    const act = async (c: PurchaseAction) => {
      purchase = await mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: c }, user)
    }
    await act({ action: 'confirm' })
    await expect(act({ action: 'receive', date: today, items: [{ itemId: purchase.items[0]!.id, quantity: 6 }] })).rejects.toThrow()
    await act({ action: 'receive', warehouseId: a, date: today, items: [{ itemId: purchase.items[0]!.id, quantity: 6 }] })
    expect((await balance(id)).quantity.toString()).toBe('6')
    const receipt = purchase.receipts[0]!
    const movement = await db.inventoryMovement.findUniqueOrThrow({ where: { originKey: `receipt:${receipt.id}` } })
    const returned = await command({ action: 'return', sourceMovementId: movement.id, warehouseId: a, date: today, reason: 'Devolver a proveedor', lines: [{ productId: id, quantity: '2' }] }) as { id: string }
    expect((await balance(id)).quantity.toString()).toBe('4')
    await expect(act({ action: 'voidReceipt', id: receipt.id, reason: 'Corrección de recepción' })).rejects.toThrow()
    await command({ action: 'reverse', movementId: returned.id, date: today, reason: 'Corrección de devolución' })
    await act({ action: 'voidReceipt', id: receipt.id, reason: 'Corrección de recepción' })
    expect((await balance(id)).quantity.toString()).toBe('0')
    expect(purchase.invoices).toHaveLength(0)
  })
  it('CVR-04: recibir 4 de 10 suma 4 y deja 6; repetir suma cero; una recepción fallida no altera pendiente ni saldo', async () => {
    const id = await product()
    mocks.supplier.mockResolvedValue(customer)
    const p = await db.siigoProduct.findUniqueOrThrow({ where: { id } })
    mocks.product.mockResolvedValue({ id, code: p.code, name: p.name, active: true })
    let purchase = await createPurchase({ requestId: randomUUID(), draft: { vatRate: 0, providerId: customer.id, date: today, currencyCode: 'MXN', notes: '', items: [{ productId: id, quantity: 10, unitCost: 10 }] } }, user)
    purchase = await mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: { action: 'confirm' } }, user)
    const itemId = purchase.items[0]!.id
    const state = async () => {
      const [row, receipts, movements] = await Promise.all([
        db.purchaseOrder.findUniqueOrThrow({ where: { id: purchase.id }, select: { version: true } }),
        db.purchaseReceipt.count({ where: { orderId: purchase.id, voidedAt: null } }),
        db.inventoryMovement.count({ where: { receipt: { orderId: purchase.id } } })
      ])
      const received = await db.purchaseReceiptItem.aggregate({ where: { itemId, receipt: { voidedAt: null } }, _sum: { quantity: true } })
      return { version: row.version, receipts, movements, stock: (await balance(id)).quantity.toString(), pending: new Decimal(10).minus(received._sum.quantity?.toString() ?? 0).toString() }
    }

    const input = { requestId: randomUUID(), version: purchase.version, command: { action: 'receive' as const, warehouseId: a, date: today, items: [{ itemId, quantity: 4 }] } }
    purchase = await mutatePurchase(purchase.id, input, user)
    const afterFirst = await state()
    expect(afterFirst).toMatchObject({ stock: '4', pending: '6', receipts: 1, movements: 1 })
    expect(purchase.items[0]!.received).toBe(4)
    // Reintento idéntico (doble clic o red): devuelve el estado actual sin otra entrada.
    const retried = await mutatePurchase(purchase.id, input, user)
    expect(retried.receipts).toHaveLength(1)
    expect(await state()).toEqual(afterFirst)
    // Otra solicitud con la versión anterior choca con el bloqueo optimista y agrega cero.
    await expect(mutatePurchase(purchase.id, { ...input, requestId: randomUUID() }, user)).rejects.toThrow('La compra cambió')
    expect(await state()).toEqual(afterFirst)

    // Fallos dentro de la transacción: almacén inexistente (tras crear la recepción) y exceso sobre lo pendiente.
    const missing = randomUUID()
    await expect(mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: { action: 'receive', warehouseId: missing, date: today, items: [{ itemId, quantity: 3 }] } }, user)).rejects.toThrow('almacén activo')
    await expect(mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: { action: 'receive', warehouseId: a, date: today, items: [{ itemId, quantity: 7 }] } }, user)).rejects.toThrow('supera la cantidad pendiente')
    expect(await state()).toEqual(afterFirst)
    expect(await db.purchaseReceipt.count({ where: { orderId: purchase.id } })).toBe(1)

    purchase = await mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: { action: 'receive', warehouseId: a, date: today, items: [{ itemId, quantity: 6 }] } }, user)
    expect(await state()).toMatchObject({ stock: '10', pending: '0', receipts: 2, movements: 2 })
    expect(purchase.receiptStatus).toBe('completa')
  })
  it('CVR-04: el historial lista partidas confirmadas con costo, pendiente y última compra, filtrable por producto, proveedor y periodo', async () => {
    const id = await product()
    const otherProvider = { id: randomUUID(), name: ['Proveedor historial'], type: 'Supplier', active: true }
    await db.siigoCustomer.create({ data: { id: otherProvider.id, name: otherProvider.name, displayName: otherProvider.name[0]!, type: 'Supplier', isSupplier: true, active: true, rawPayload: {} } })
    const p = await db.siigoProduct.findUniqueOrThrow({ where: { id } })
    mocks.product.mockResolvedValue({ id, code: p.code, name: p.name, active: true })
    async function purchaseOf(provider: typeof customer, date: string, unitCost: number, confirm = true) {
      mocks.supplier.mockResolvedValue(provider)
      const draft = await createPurchase({ requestId: randomUUID(), draft: { vatRate: 0, providerId: provider.id, date, currencyCode: 'MXN', notes: '', items: [{ productId: id, quantity: 10, unitCost }] } }, user)
      return confirm ? mutatePurchase(draft.id, { requestId: randomUUID(), version: draft.version, command: { action: 'confirm' } }, user) : draft
    }
    const older = await purchaseOf(customer, '2026-09-01', 9.5)
    const olderReceived = await mutatePurchase(older.id, { requestId: randomUUID(), version: older.version, command: { action: 'receive', warehouseId: a, date: today, items: [{ itemId: older.items[0]!.id, quantity: 4 }] } }, user)
    const newer = await purchaseOf(otherProvider, '2026-10-01', 11.25)
    await purchaseOf(customer, '2026-10-02', 99, false)
    const filters = { productId: id, page: 1, page_size: 25, options: true }

    const all = await listPurchaseHistory(filters)
    expect(all.results.map(row => row.orderId)).toEqual([newer.id, older.id])
    expect(all.results[0]).toMatchObject({ providerName: 'Proveedor historial', unitCost: '11.25', currencyCode: 'MXN', isLatest: true, pending: '10' })
    expect(all.results[1]).toMatchObject({ unitCost: '9.5', received: '4', pending: '6', isLatest: false })
    expect(all.latest).toMatchObject({ orderId: newer.id, unitCost: '11.25', providerName: 'Proveedor historial' })
    expect(all.options.products.some(option => option.value === id)).toBe(true)
    expect(all.options.providers.map(option => option.value)).toEqual(expect.arrayContaining([customer.id, otherProvider.id]))

    const byProvider = await listPurchaseHistory({ ...filters, providerId: customer.id })
    expect(byProvider.results.map(row => row.orderId)).toEqual([older.id])
    // La última compra no depende de los filtros: la partida anterior no se marca como última.
    expect(byProvider.results[0]!.isLatest).toBe(false)
    expect(byProvider.latest?.orderId).toBe(newer.id)
    const byPeriod = await listPurchaseHistory({ ...filters, dateFrom: '2026-09-01', dateTo: '2026-09-30' })
    expect(byPeriod.results.map(row => row.orderId)).toEqual([older.id])
    expect((await listPurchaseHistory({ ...filters, dateFrom: '2026-11-01' })).results).toEqual([])
    expect((await listPurchaseHistory({ page: 1, page_size: 25, options: false, providerId: otherProvider.id })).pagination.totalResults).toBe(1)

    // Cancelar la compra vigente la saca del historial y la última compra vuelve a la anterior.
    await mutatePurchase(newer.id, { requestId: randomUUID(), version: newer.version, command: { action: 'cancel', reason: 'Prueba de historial' } }, user)
    const afterCancel = await listPurchaseHistory(filters)
    expect(afterCancel.results.map(row => row.orderId)).toEqual([older.id])
    expect(afterCancel.results[0]!.isLatest).toBe(true)
    // Una recepción anulada deja de contar como recibida.
    await mutatePurchase(older.id, { requestId: randomUUID(), version: olderReceived.version, command: { action: 'voidReceipt', id: olderReceived.receipts[0]!.id, reason: 'Prueba de historial' } }, user)
    expect((await listPurchaseHistory(filters)).results[0]).toMatchObject({ received: '0', pending: '10' })
  })
  it('rechaza anular entradas consumidas/reservadas; traspasos y reversiones son atómicos', async () => {
    const id = await product()
    await entry(id)
    const input: InventoryCommand = { requestId: randomUUID(), command: { action: 'move', type: 'traspaso', warehouseId: a, destinationId: b, date: today, reason: 'Traspaso de prueba', lines: [{ productId: id, quantity: '3' }] } }
    const moves = await Promise.all([executeInventory(input, user), executeInventory(input, user)]) as Array<{ id: string }>
    expect(moves[0]!.id).toBe(moves[1]!.id)
    expect((await balance(id)).quantity.toString()).toBe('7')
    expect((await balance(id, b)).quantity.toString()).toBe('3')
    await expect(command({ ...input.command as Extract<InventoryCommand['command'], { action: 'move' }>, lines: [{ productId: id, quantity: '8' }] })).rejects.toThrow()
    expect((await balance(id, b)).quantity.toString()).toBe('3')
    await command({ action: 'reverse', movementId: moves[0]!.id, date: today, reason: 'Corrección de traspaso' })
    expect((await balance(id)).quantity.toString()).toBe('10')
    await expect(executeInventory({ ...input, command: { ...input.command as Extract<InventoryCommand['command'], { action: 'move' }>, reason: 'Solicitud distinta' } }, user)).rejects.toThrow()
  })
  it('anular una recepción rechaza stock reservado o consumido y revierte íntegramente el documento', async () => {
    const id = await product()
    mocks.supplier.mockResolvedValue(customer)
    mocks.product.mockResolvedValue({ id, code: id.slice(0, 8), name: 'Pintura prueba', active: true })
    let purchase = await createPurchase({ requestId: randomUUID(), draft: { vatRate: 0, providerId: customer.id, date: today, currencyCode: 'MXN', notes: '', items: [{ productId: id, quantity: 5, unitCost: 10 }] } }, user)
    const act = async (c: PurchaseAction) => {
      purchase = await mutatePurchase(purchase.id, { requestId: randomUUID(), version: purchase.version, command: c }, user)
    }
    await act({ action: 'confirm' })
    await act({ action: 'receive', warehouseId: a, date: today, items: [{ itemId: purchase.items[0]!.id, quantity: 5 }] })
    const receipt = purchase.receipts[0]!
    expect(receipt.warehouseId).toBe(a)
    expect(receipt.inventoryMovements).toHaveLength(1)
    const order = await sale(id, 2)
    await expect(act({ action: 'voidReceipt', id: receipt.id, reason: 'Unidades reservadas' })).rejects.toThrow()
    expect((await db.purchaseReceipt.findUniqueOrThrow({ where: { id: receipt.id } })).voidedAt).toBeNull()
    await transition(order.id, 'entregado')
    await expect(act({ action: 'voidReceipt', id: receipt.id, reason: 'Unidades consumidas' })).rejects.toThrow()
    const source = await db.inventoryMovement.findUniqueOrThrow({ where: { originKey: `order:${order.id}:dispatch` } })
    await command({ action: 'return', sourceMovementId: source.id, warehouseId: a, date: today, reason: 'Regreso físico completo', lines: [{ productId: id, quantity: '2' }] })
    await act({ action: 'voidReceipt', id: receipt.id, reason: 'Ya se puede anular' })
    expect((await balance(id)).quantity.toString()).toBe('0')
    expect(await db.inventoryMovement.count({ where: { receiptId: receipt.id, type: 'reversion' } })).toBe(1)
  })
  it('conteos detectan cambios, requieren recontar y solo admin puede aplicarlos', async () => {
    const id = await product()
    await entry(id)
    const created = await command({ action: 'countCreate', warehouseId: a, date: today, reason: 'Conteo físico de prueba' }) as { id: string }
    await command({ action: 'countAdd', id: created.id, version: 1, productId: id })
    const get = () => db.inventoryCount.findUniqueOrThrow({ where: { id: created.id }, include: { lines: true } })
    let c = await get()
    await command({ action: 'countEdit', id: c.id, version: c.version, lines: c.lines.map(l => ({ productId: l.productId, counted: l.productId === id ? '9' : l.expected.toString() })) })
    c = await get()
    await command({ action: 'countSubmit', id: c.id, version: c.version })
    await entry(id, '1')
    c = await get()
    await expect(command({ action: 'countApply', id: c.id, version: c.version })).rejects.toThrow()
    await command({ action: 'countRefresh', id: c.id, version: c.version })
    c = await get()
    expect(c.lines.find(l => l.productId === id)!.counted).toBeNull()
    await command({ action: 'countEdit', id: c.id, version: c.version, lines: [{ productId: id, counted: '9' }] })
    c = await get()
    await command({ action: 'countSubmit', id: c.id, version: c.version })
    c = await get()
    await expect(command({ action: 'countApply', id: c.id, version: c.version }, { ...user, role: 'mostrador' })).rejects.toThrow()
    await command({ action: 'countApply', id: c.id, version: c.version })
    expect((await balance(id)).quantity.toString()).toBe('9')
  })
  it('conteos selectivos agregan y quitan partidas sin ajustar productos no seleccionados', async () => {
    const id = await product(), untouched = await product()
    await entry(id, '3')
    await entry(untouched, '7')
    const created = await command({ action: 'countCreate', warehouseId: a, date: today, reason: 'Conteo selectivo' }) as { id: string, version: number, date: string, lines: unknown[] }
    expect(created.lines).toEqual([])
    expect(created.date).toBe(today)
    await expect(command({ action: 'countSubmit', id: created.id, version: 1 })).rejects.toThrow()
    await expect(command({ action: 'countAdd', id: created.id, version: 1, productId: serviceProduct })).rejects.toThrow()
    const add: InventoryCommand = { requestId: randomUUID(), command: { action: 'countAdd', id: created.id, version: 1, productId: id } }
    const added = await executeInventory(add, user) as { version: number, lines: Array<{ expected: string }> }
    expect(await executeInventory(add, user)).toEqual(added)
    expect(added.lines[0]?.expected).toBe('3')
    expect(added.version).toBe(2)
    await expect(command({ action: 'countAdd', id: created.id, version: 2, productId: id })).rejects.toThrow('incluido')
    await command({ action: 'countAdd', id: created.id, version: 2, productId: untouched })
    await expect(command({ action: 'countRemove', id: created.id, version: 2, productId: untouched })).rejects.toThrow()
    await command({ action: 'countRemove', id: created.id, version: 3, productId: untouched })
    await command({ action: 'countEdit', id: created.id, version: 4, lines: [{ productId: id, counted: '4.000001' }] })
    await command({ action: 'countSubmit', id: created.id, version: 5 })
    await expect(command({ action: 'countAdd', id: created.id, version: 6, productId: untouched })).rejects.toThrow('borrador')
    await expect(command({ action: 'countRemove', id: created.id, version: 6, productId: id })).rejects.toThrow('borrador')
    await command({ action: 'countApply', id: created.id, version: 6 })
    expect((await balance(id)).quantity.toString()).toBe('4.000001')
    expect((await balance(untouched)).quantity.toString()).toBe('7')
  })
  it('guarda todo el catálogo consultado y lo encuentra por páginas sin importar saldos externos', async () => {
    const catalog: SiigoProduct[] = Array.from({ length: 102 }, (_, index) => ({
      id: randomUUID(), code: `CAT-${String(index + 1).padStart(3, '0')}`, name: `Producto de catálogo ${index + 1}`,
      active: true, type: 'Product', unit: { code: 'H87', name: 'Pieza' },
      reference: `REF-${index + 1}`, additional_fields: { barcode: `750${index + 1}` },
      available_quantity: 9999, warehouses: [{ id: 1, quantity: 9999 }]
    }))
    const service = { ...catalog[0]!, id: randomUUID(), code: 'CAT-SERVICE', type: 'Service' }
    const inactive = { ...catalog[0]!, id: randomUUID(), code: 'CAT-INACTIVE', active: false }
    const stockBefore = await balance(initialProduct)
    const configBefore = await db.inventoryProduct.findUniqueOrThrow({ where: { productId: initialProduct } })
    const existing = await db.siigoProduct.findUniqueOrThrow({ where: { id: initialProduct } })
    await persistProductCatalog(db, [...catalog, service, inactive, { id: initialProduct, code: existing.code, name: existing.name, type: 'Product', active: true, available_quantity: 9999 }])
    const query = { page: 1, page_size: 100, search: 'CAT-', controlledOnly: 'true' as const }
    const first = await listInventory('products', query) as { results: Array<{ id: string }>, pagination: { totalResults: number, totalPages: number } }
    const second = await listInventory('products', { ...query, page: 2 }) as { results: Array<{ id: string, reference: string, additional_fields: { barcode: string } }> }
    expect(first.pagination).toMatchObject({ totalResults: 102, totalPages: 2 })
    expect(first.results).toHaveLength(100)
    expect(second.results.map(row => row.id)).toEqual([catalog[100]!.id, catalog[101]!.id])
    expect(second.results[0]).toMatchObject({ reference: 'REF-101', additional_fields: { barcode: '750101' } })
    expect((await balance(catalog[100]!.id)).quantity.toString()).toBe('0')
    expect((await balance(catalog[100]!.id)).reserved.toString()).toBe('0')
    await command({ action: 'tracking', productId: catalog[0]!.id, version: 1, enabled: false })
    const disabledConfig = await db.inventoryProduct.findUniqueOrThrow({ where: { productId: catalog[0]!.id } })
    await persistProductCatalog(db, catalog)
    expect(await db.inventoryProduct.findUniqueOrThrow({ where: { productId: catalog[0]!.id } })).toEqual(disabledConfig)
    expect(await balance(initialProduct)).toEqual(stockBefore)
    expect(await db.inventoryProduct.findUniqueOrThrow({ where: { productId: initialProduct } })).toEqual(configBefore)
    expect(await db.siigoProduct.count({ where: { id: { in: catalog.map(p => p.id) } } })).toBe(102)
  })
  it('consulta filtros, mínimos, permisos y bloquea desactivación de almacenes con saldo', async () => {
    const warehouses = await listInventory('warehouses', { page: 1, page_size: 1, search: '' }) as { results: unknown[], pagination: { totalPages: number } }
    expect(warehouses.results).toHaveLength(1)
    expect(warehouses.pagination.totalPages).toBe(2)
    const id = await product()
    await entry(id, '2')
    const old = await balance(id)
    await command({ action: 'minimum', warehouseId: a, productId: id, minimum: '3', version: old.version })
    const result = await listInventory('stocks', { page: 1, page_size: 100, search: '', productId: id, low: 'true' }) as { results: Array<{ low: boolean }> }
    expect(result.results[0]?.low).toBe(true)
    await expect(command({ action: 'tracking', productId: id, enabled: false, version: 1 })).rejects.toThrow()
    await expect(entry(serviceProduct)).rejects.toThrow()
    const w = await db.inventoryWarehouse.findUniqueOrThrow({ where: { id: a } })
    await expect(command({ action: 'warehouse', id: a, version: w.version, code: w.code, name: w.name, address: '', active: false })).rejects.toThrow()
    await expect(command({ action: 'move', type: 'entrada', warehouseId: a, date: today, reason: 'Sin permiso', lines: [{ productId: id, quantity: '1' }] }, { ...user, role: 'vendedor' })).rejects.toThrow()
  })
  it('excluye productos inactivos de las listas y los totales del inventario actual, salvo sus reservas', async () => {
    const id = await product()
    await entry(id, '2')
    const old = await balance(id)
    await command({ action: 'minimum', warehouseId: a, productId: id, minimum: '3', version: old.version })
    await sale(id, 1)
    const query = { page: 1, page_size: 25, search: '', warehouseId: a, productId: id }
    const lists = [
      ['products', query],
      ['products', { ...query, controlledOnly: 'true' }],
      ['stocks', query],
      ['stocks', { ...query, low: 'true' }],
      ['reservations', query]
    ] as const
    for (const [resource, filters] of lists) {
      expect(await listInventory(resource, filters)).toMatchObject({ pagination: { totalResults: 1 } })
    }

    await db.siigoProduct.update({ where: { id }, data: { active: false } })
    for (const [resource, filters] of lists) {
      const expected = resource === 'reservations' ? { pagination: { totalResults: 1 } } : { results: [], pagination: { totalResults: 0 } }
      expect(await listInventory(resource, filters)).toMatchObject(expected)
    }
  })
  it('permite operar compuestos sin mover existencias antes de activar y después usa la receta original', async () => {
    const base = await product()
    await entry(base, '20')
    const kit = await composite([{ productId: base, quantity: '0.25' }])
    const settings = await db.inventorySettings.findUniqueOrThrow({ where: { id: 1 } })
    let quote!: Awaited<ReturnType<typeof sale>>
    let editedQuote!: Awaited<ReturnType<typeof sale>>
    await db.inventorySettings.update({ where: { id: 1 }, data: { enabledAt: null } })
    try {
      quote = await sale(kit, 2, 'borrador')
      expect(quote.inventoryManaged).toBe(true)
      expect((await orderInventoryView(quote.id)).activationRequired).toBe(true)
      expect((await balance(base)).reserved.toString()).toBe('0')
      const paymentCount = await db.salesOrderPayment.count()
      for (const status of ['confirmado', 'surtido', 'en_camino', 'entregado']) {
        const created = await sale(kit, 1, status)
        expect(created.status.key).toBe(status)
        expect(created.inventoryManaged).toBe(true)
        expect(await db.inventoryMovement.count({ where: { orderId: created.id } })).toBe(0)
        expect(await db.inventoryReservation.count({ where: { orderId: created.id } })).toBe(0)
        await transition(quote.id, status)
      }
      const direct = await sale(kit, 1, 'ingresado', true, randomUUID(), true)
      expect(direct.status.key).toBe('entregado')
      expect(await db.salesOrderPayment.count()).toBe(paymentCount + 1)
      expect(await db.inventoryMovement.count({ where: { orderId: direct.id } })).toBe(0)
      expect(await db.inventoryReservation.count({ where: { orderId: direct.id } })).toBe(0)
      expect((await db.salesOrder.findUniqueOrThrow({ where: { id: quote.id } })).statusKey).toBe('entregado')
      expect(await db.inventoryMovement.count({ where: { orderId: quote.id } })).toBe(0)
      expect(await db.inventoryReservation.count({ where: { orderId: quote.id } })).toBe(0)
      expect((await balance(base)).quantity.toString()).toBe('20')
      expect((await balance(base)).reserved.toString()).toBe('0')
      await transition(quote.id, 'borrador')

      // Adding a compound to an older quotation also opts the order into tracking.
      const simpleQuote = await sale(base, 1, 'borrador')
      expect(simpleQuote.inventoryManaged).toBe(false)
      const p = await db.siigoProduct.findUniqueOrThrow({ where: { id: kit } })
      const snapshot: SiigoProduct = { id: kit, code: p.code, name: p.name, type: 'Product', prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 10 }] }] }
      editedQuote = await updateOrder(simpleQuote.id, updateOrderSchema.parse({ customerId: customer.id, repartidorId: courier.id, warehouseId: a, version: simpleQuote.version, orderDate: today, lines: [{ productId: kit, quantity: 1 }] }), user, customer, new Map([[kit, snapshot]]), courier)
      expect(editedQuote.inventoryManaged).toBe(true)
      await transition(editedQuote.id, 'confirmado')
      expect((await balance(base)).reserved.toString()).toBe('0')
      await transition(editedQuote.id, 'borrador')
      await db.productComponent.update({ where: { productId_componentId: { productId: kit, componentId: base } }, data: { quantity: '6' } })
      await command({ action: 'activate', version: settings.version })
    } finally {
      const current = await db.inventorySettings.findUniqueOrThrow({ where: { id: 1 } })
      if (!current.enabledAt) await db.inventorySettings.update({ where: { id: 1 }, data: { enabledAt: settings.enabledAt } })
    }
    expect((await orderInventoryView(quote.id)).activationRequired).toBe(false)
    expect((await balance(base)).quantity.toString()).toBe('20')
    expect((await balance(base)).reserved.toString()).toBe('0')
    await transition(quote.id, 'confirmado')
    expect((await balance(base)).reserved.toString()).toBe('0.5')
    await transition(editedQuote.id, 'confirmado')
    expect((await balance(base)).reserved.toString()).toBe('0.75')
    await transition(quote.id, 'entregado')
    expect((await balance(base)).quantity.toString()).toBe('19.5')
    await transition(editedQuote.id, 'cancelado')
    expect((await balance(base)).reserved.toString()).toBe('0')
  })
  it('un kit reserva componentes fraccionarios y comparte el saldo con productos vendidos directamente', async () => {
    const base = await product(), accessory = await product()
    await entry(base, '10')
    await entry(accessory, '30')
    const kit = await composite([{ productId: base, quantity: '0.25' }, { productId: accessory, quantity: '6' }])
    const snapshots = new Map<string, SiigoProduct>()
    for (const id of [base, kit]) {
      const p = await db.siigoProduct.findUniqueOrThrow({ where: { id } })
      snapshots.set(id, { id, code: p.code, name: p.name, type: 'Product', prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 20 }] }] })
    }
    const order = await createOrder(createOrderSchema.parse({ customerId: customer.id, repartidorId: courier.id, warehouseId: a, statusKey: 'confirmado', orderDate: today, lines: [{ productId: kit, quantity: 2 }, { productId: base, quantity: 1 }] }), user, customer, snapshots, courier)
    expect((await balance(base)).reserved.toString()).toBe('1.5')
    expect((await balance(accessory)).reserved.toString()).toBe('12')
    expect((await balance(kit)).reserved.toString()).toBe('0')
    const view = await orderInventoryView(order.id)
    expect(view.stocks.map(s => s.productId).sort()).toEqual([base, accessory].sort())
    await transition(order.id, 'cancelado')
    expect((await balance(base)).reserved.toString()).toBe('0')
    expect((await balance(base)).quantity.toString()).toBe('10')
    await transition(order.id, 'confirmado')
    await transition(order.id, 'surtido')
    await transition(order.id, 'entregado')
    expect((await balance(base)).quantity.toString()).toBe('8.5')
    expect((await balance(accessory)).quantity.toString()).toBe('18')
    expect((await balance(kit)).quantity.toString()).toBe('0')
    const dispatch = await db.inventoryMovement.findUniqueOrThrow({ where: { originKey: `order:${order.id}:dispatch` }, include: { lines: true } })
    expect(dispatch.lines).toHaveLength(2)
    expect(dispatch.lines.some(l => l.productId === kit)).toBe(false)
    await command({ action: 'return', sourceMovementId: dispatch.id, warehouseId: a, date: today, reason: 'Devolución parcial del kit', lines: [{ productId: base, quantity: '0.25' }, { productId: accessory, quantity: '6' }] })
    expect((await balance(base)).quantity.toString()).toBe('8.75')
    expect((await balance(accessory)).quantity.toString()).toBe('24')
  })
  it('conserva la receta al editar cantidades y al cambiar el catálogo; pedidos nuevos usan la nueva composición', async () => {
    const base = await product()
    await entry(base, '20')
    const kit = await composite([{ productId: base, quantity: '0.5' }])
    const order = await sale(kit, 1, 'borrador')
    await db.productComponent.update({ where: { productId_componentId: { productId: kit, componentId: base } }, data: { quantity: '6' } })
    const p = await db.siigoProduct.findUniqueOrThrow({ where: { id: kit } })
    const snapshot: SiigoProduct = { id: kit, code: p.code, name: p.name, type: 'Product', prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 10 }] }] }
    await persistProductCatalog(db, [snapshot])
    const saved = await updateOrder(order.id, updateOrderSchema.parse({ customerId: customer.id, repartidorId: courier.id, warehouseId: a, version: order.version, orderDate: today, lines: [{ productId: kit, quantity: 2 }] }), user, customer, new Map([[kit, snapshot]]), courier)
    expect(saved.items[0]!.inventoryRecipe?.[0]?.quantity).toBe('0.5')
    await transition(order.id, 'confirmado')
    expect((await balance(base)).reserved.toString()).toBe('1')
    const fresh = await sale(kit, 1)
    expect(fresh.items[0]!.inventoryRecipe?.[0]?.quantity).toBe('6')
    expect((await balance(base)).reserved.toString()).toBe('7')
    await transition(order.id, 'entregado')
    expect((await balance(base)).quantity.toString()).toBe('19')
    await transition(fresh.id, 'cancelado')
  })
  it('falta de un componente revierte el pedido entero y dos ventas simultáneas no sobre-reservan', async () => {
    const base = await product(), absent = await product()
    await entry(base, '10')
    const incomplete = await composite([{ productId: base, quantity: '1' }, { productId: absent, quantity: '1' }])
    const before = await db.salesOrder.count()
    await expect(sale(incomplete, 1)).rejects.toThrow('disponibilidad')
    expect(await db.salesOrder.count()).toBe(before)
    expect((await balance(base)).reserved.toString()).toBe('0')
    const kit = await composite([{ productId: base, quantity: '6' }])
    const results = await Promise.allSettled([sale(kit, 1), sale(kit, 1)])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await balance(base)).reserved.toString()).toBe('6')
    const winner = results.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof sale>>>
    await transition(winner.value.id, 'cancelado')
  })
  it('no redondea silenciosamente consumos menores que la precisión del inventario', async () => {
    const base = await product()
    await entry(base, '1')
    const kit = await composite([{ productId: base, quantity: '0.000001' }])
    await expect(sale(kit, 0.000001)).rejects.toThrow('6 decimales')
    expect((await balance(base)).reserved.toString()).toBe('0')
  })
  it('impide anidados, auto-referencias, componentes sin control y desactivar componentes históricos pendientes', async () => {
    const base = await product(), other = await product()
    const kit = await composite([{ productId: base, quantity: '0.25' }])
    await expect(db.$transaction(tx => validateComposition(tx, { kind: 'composite', version: 1, components: [{ productId: kit, quantity: '1' }] }, other))).rejects.toThrow('simples')
    await expect(db.$transaction(tx => validateComposition(tx, { kind: 'composite', version: 1, components: [{ productId: other, quantity: '1' }] }, other))).rejects.toThrow('sí mismo')
    await command({ action: 'tracking', productId: other, enabled: false, version: 1 })
    await expect(db.productComponent.create({ data: { productId: kit, componentId: other, quantity: '1' } })).rejects.toThrow()
    const quote = await sale(kit, 1, 'borrador')
    await db.productComponent.deleteMany({ where: { productId: kit } })
    await db.productComponent.create({ data: { productId: kit, componentId: initialProduct, quantity: '1' } })
    await expect(command({ action: 'tracking', productId: base, enabled: false, version: 1 })).rejects.toThrow('pedidos abiertos')
    await transition(quote.id, 'cancelado')
    await command({ action: 'tracking', productId: base, enabled: false, version: 1 })
    await expect(command({ action: 'tracking', productId: kit, enabled: true, version: 1 })).rejects.toThrow('existencias propias')
    await expect(entry(kit)).rejects.toThrow('simples')
    mocks.product.mockResolvedValue({ id: kit, code: 'KIT', name: 'Kit', type: 'Product', active: true })
    await expect(createPurchase({ requestId: randomUUID(), draft: { vatRate: 0, providerId: customer.id, date: today, currencyCode: 'MXN', notes: '', items: [{ productId: kit, quantity: 1, unitCost: 10 }] } }, user)).rejects.toThrow('simples')
  })
  it('guarda pedidos con componentes desactivados después de configurar el kit y conserva su consumo', async () => {
    const base = await product()
    await entry(base)
    const kit = await composite([{ productId: base, quantity: '0.5' }])
    await db.siigoProduct.update({ where: { id: base }, data: { active: false } })

    const order = await sale(kit, 2)
    expect(order.items[0]?.inventoryRecipe).toEqual([expect.objectContaining({ productId: base, quantity: '0.5' })])
    expect((await balance(base)).reserved.toString()).toBe('1')
    await transition(order.id, 'entregado')
    expect((await balance(base)).quantity.toString()).toBe('9')
    expect((await balance(base)).reserved.toString()).toBe('0')
  })
  it('guarda disponibilidad local, bloquea venta directa y permite consumir el componente dentro de un kit', async () => {
    const base = await product()
    await entry(base)
    const local = await db.siigoProduct.findUniqueOrThrow({ where: { id: base } })
    const remote: SiigoProduct = { id: base, code: local.code, name: local.name, type: 'Product', active: true, stock_control: false, unit: { code: 'H87' }, key: { code: '31211500' }, account_group: { id: 10 } }
    mocks.product.mockResolvedValue(remote)
    const mutationCalls = mocks.mutation.mock.calls.length
    const saved = await saveManagedProduct({ ...productMutationInput(remote), availability: { purchase: false, sale: false, expense: true } }, base)
    expect(saved.internal?.availability).toEqual({ purchase: false, sale: false, expense: true })
    expect(mocks.mutation.mock.calls.length).toBe(mutationCalls)
    await persistProductCatalog(db, [remote])
    expect((await attachProductCompositions(db, [remote]))[0]?.internal?.availability?.sale).toBe(false)
    await expect(sale(base, 1)).rejects.toThrow('venta directa')
    await expect(createPurchase({ requestId: randomUUID(), draft: { vatRate: 0, providerId: customer.id, date: today, currencyCode: 'MXN', notes: '', items: [{ productId: base, quantity: 1, unitCost: 10 }] } }, user)).rejects.toThrow('disponible para compra')
    const kit = await composite([{ productId: base, quantity: '0.25' }])
    const order = await sale(kit, 2)
    expect((await balance(base)).reserved.toString()).toBe('0.5')
    await transition(order.id, 'cancelado')
    const { validateExpenseProduct } = await import('../../server/utils/expenses')
    await expect(validateExpenseProduct(base)).resolves.toBeUndefined()
    await db.siigoProduct.update({ where: { id: base }, data: { availableForExpense: false } })
    await expect(validateExpenseProduct(base)).rejects.toThrow('disponible para gasto')
    await expect(validateExpenseProduct(base, base)).resolves.toBeUndefined()
  })
  it('guarda el intento antes de Siigo y concilia un alta ambigua sin repetir la escritura externa', async () => {
    const base = await product()
    const id = randomUUID()
    const remote: SiigoProduct = { id, code: `KIT-${id.slice(0, 8)}`, name: 'Kit conciliable', type: 'Product', active: true, stock_control: false, unit: { code: 'H87' }, key: { code: '31211500' }, account_group: { id: 10 } }
    const input = { ...productMutationInput(remote), composition: { kind: 'composite' as const, version: 1, components: [{ productId: base, quantity: '0.25' }] } }
    mocks.mutation.mockRejectedValueOnce(createError({ statusCode: 504, data: { ambiguous: true } }))
    let operationId = ''
    try {
      await saveManagedProduct(input)
    } catch (error) {
      operationId = (error as { data: { operationId: string } }).data.operationId
    }
    expect(operationId).not.toBe('')
    expect((await db.productWrite.findUniqueOrThrow({ where: { id: operationId } })).state).toBe('failed')
    expect(await db.siigoProduct.findUnique({ where: { id } })).toBeNull()
    await db.productWrite.update({ where: { id: operationId }, data: { state: 'unknown' } })
    await expect(saveManagedProduct(input)).rejects.toThrow('otro guardado en curso')
    await persistProductCatalog(db, [remote])
    expect((await attachProductCompositions(db, [remote]))[0]?.internal?.syncPending).toBe(true)
    await expect(sale(id, 1, 'borrador')).rejects.toThrow('pendiente')
    mocks.list.mockResolvedValue({ results: [remote] })
    mocks.product.mockResolvedValue({ ...remote, name: 'Otro resultado' })
    await expect(recoverProductWrite(operationId)).rejects.toThrow('no refleja')
    mocks.product.mockResolvedValue(remote)
    const recovered = await recoverProductWrite(operationId)
    expect(recovered.internal?.composition).toMatchObject({ kind: 'composite', components: [{ productId: base, quantity: '0.25' }] })
    expect(recovered.internal?.syncPending).toBe(false)
    expect((await db.inventoryProduct.findUniqueOrThrow({ where: { productId: id } })).enabled).toBe(false)
    expect(mocks.mutation).toHaveBeenCalledTimes(1)
    await recoverProductWrite(operationId)
    expect((await db.siigoProduct.findUniqueOrThrow({ where: { id } })).compositionVersion).toBe(2)
  })
  it('reintenta sin mutar Siigo cuando una alta fallida ya aparece confirmada en el catálogo', async () => {
    const base = await product()
    const id = randomUUID()
    const remote: SiigoProduct = { id, code: `KIT-${id.slice(0, 8)}`, name: 'Kit confirmado', type: 'Product', active: true, stock_control: false, unit: { code: 'H87' }, key: { code: '31211500' }, account_group: { id: 10 } }
    const input = { ...productMutationInput(remote), composition: { kind: 'composite' as const, version: 1, components: [{ productId: base, quantity: '0.25' }] } }
    mocks.mutation.mockRejectedValueOnce(createError({ statusCode: 504, data: { ambiguous: true } }))
    let failure: { data?: { ambiguous?: boolean, retryable?: boolean, operationId?: string } } | undefined
    try {
      await saveManagedProduct(input)
    } catch (error) {
      failure = error as typeof failure
    }
    expect(failure?.data).toMatchObject({ ambiguous: false, retryable: true })
    const operationId = failure?.data?.operationId
    expect(operationId).toBeTruthy()
    expect(await db.siigoProduct.findUnique({ where: { id } })).toBeNull()
    expect(await db.productWrite.count({ where: { id: operationId, state: { in: ['pending', 'unknown'] } } })).toBe(0)
    mocks.list.mockResolvedValue({ results: [remote] })
    mocks.product.mockResolvedValue(remote)
    const mutationCalls = mocks.mutation.mock.calls.length
    const saved = await saveManagedProduct(input)
    expect(mocks.mutation.mock.calls.length).toBe(mutationCalls)
    expect(saved.internal?.composition).toMatchObject({ kind: 'composite', components: [{ productId: base, quantity: '0.25' }] })
  })
  it('dos reenvíos simultáneos reservan un único reemplazo y solo uno escribe en Siigo', async () => {
    const target = await product()
    const local = await db.siigoProduct.findUniqueOrThrow({ where: { id: target } })
    let remote: SiigoProduct = { id: target, code: local.code, name: local.name, type: 'Product', active: true, stock_control: false, account_group: { id: 10 }, key: { code: '31211500' }, unit: { code: 'H87' } }
    const input = { ...productMutationInput(remote), name: 'Cambio pendiente de reenvío' }
    mocks.product.mockImplementation(async () => remote)
    mocks.mutation.mockRejectedValueOnce(createError({ statusCode: 503, data: { ambiguous: true } }))
    let operationId = ''
    try {
      await saveManagedProduct(input, target)
    } catch (error) {
      operationId = (error as { data: { operationId: string } }).data.operationId
    }
    await db.productWrite.update({ where: { id: operationId }, data: { state: 'unknown', updatedAt: new Date(Date.now() - 6 * 60_000) } })
    const mutationCalls = mocks.mutation.mock.calls.length
    mocks.mutation.mockImplementation(async () => {
      remote = { ...remote, name: input.name }
      return remote
    })
    const attempts = await Promise.allSettled([retryProductWrite(operationId), retryProductWrite(operationId)])
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(mocks.mutation.mock.calls.length - mutationCalls).toBe(1)
    expect((await db.productWrite.findUniqueOrThrow({ where: { id: operationId } })).state).toBe('failed')
    expect(await db.productWrite.count({ where: { productId: target, state: { in: ['pending', 'unknown'] } } })).toBe(0)
    expect((await db.siigoProduct.findUniqueOrThrow({ where: { id: target } })).compositionVersion).toBe(2)
  })
  it('una comprobación termina el guardado confirmado y un intento cerrado sigue a su reemplazo pendiente', async () => {
    const target = await product()
    const local = await db.siigoProduct.findUniqueOrThrow({ where: { id: target } })
    const remote: SiigoProduct = { id: target, code: local.code, name: local.name, type: 'Product', active: true, stock_control: false, account_group: { id: 10 }, key: { code: '31211500' }, unit: { code: 'H87' } }
    const input = productMutationInput(remote)
    const old = await db.productWrite.create({ data: { productId: target, code: remote.code, state: 'failed', input } })
    const pending = await db.productWrite.create({ data: { productId: target, code: remote.code, state: 'unknown', input } })
    mocks.product.mockResolvedValue(remote)
    const mutationCalls = mocks.mutation.mock.calls.length
    const result = await reviewProductWrite(old.id)
    expect(result).toMatchObject({ status: 'synced', operationId: pending.id })
    expect(result.product?.internal?.syncPending).toBe(false)
    expect(mocks.mutation.mock.calls.length).toBe(mutationCalls)
    expect((await db.productWrite.findUniqueOrThrow({ where: { id: pending.id } })).state).toBe('synced')
    await reviewProductWrite(pending.id)
    expect((await db.siigoProduct.findUniqueOrThrow({ where: { id: target } })).compositionVersion).toBe(2)
  })
  it('un fallo del commit local después del alta Siigo queda reintentable y se completa sin repetir la mutación', async () => {
    const base = await product(), id = randomUUID()
    const remote: SiigoProduct = { id, code: `REC-${id.slice(0, 8)}`, name: 'Resultado externo', type: 'Product', active: true, stock_control: false, unit: { code: 'H87' }, key: { code: '31211500' }, account_group: { id: 10 } }
    const input = { ...productMutationInput(remote), composition: { kind: 'composite' as const, version: 1, components: [{ productId: base, quantity: '0.5' }] } }
    mocks.product.mockResolvedValue(remote)
    mocks.mutation.mockImplementationOnce(async () => {
      await db.inventoryProduct.update({ where: { productId: base }, data: { enabled: false } })
      return remote
    })
    let operationId = ''
    try {
      await saveManagedProduct(input)
    } catch (error) {
      operationId = (error as { data: { operationId: string } }).data.operationId
    }
    expect(operationId).not.toBe('')
    expect(await db.siigoProduct.findUnique({ where: { id } })).toBeNull()
    expect((await db.productWrite.findUniqueOrThrow({ where: { id: operationId } })).state).toBe('failed')
    await db.inventoryProduct.update({ where: { productId: base }, data: { enabled: true } })
    const mutationCalls = mocks.mutation.mock.calls.length
    const recovered = await saveManagedProduct(input)
    expect(recovered.internal?.composition?.kind).toBe('composite')
    expect(mocks.mutation.mock.calls.length).toBe(mutationCalls)
  })
  it('permite cambiar tipo sin dependencias y rechaza versiones obsoletas, saldos y pedidos abiertos', async () => {
    const base = await product(), target = await product()
    const remote: SiigoProduct = { id: target, code: target.slice(0, 8), name: 'Conversión', type: 'Product', active: true, stock_control: false, unit: { code: 'H87' }, key: { code: '31211500' }, account_group: { id: 10 } }
    mocks.product.mockResolvedValue(remote)
    mocks.mutation.mockResolvedValue(remote)
    const input = { ...productMutationInput(remote), composition: { kind: 'composite' as const, version: 1, components: [{ productId: base, quantity: '6' }] } }
    await saveManagedProduct(input, target)
    expect((await db.siigoProduct.findUniqueOrThrow({ where: { id: target } })).internalKind).toBe('composite')
    await expect(saveManagedProduct(input, target)).rejects.toThrow('cambió')
    const quote = await sale(target, 1, 'borrador')
    await expect(db.$transaction(tx => validateComposition(tx, { kind: 'product', version: 2, components: [] }, target))).rejects.toThrow('pedidos abiertos')
    await transition(quote.id, 'cancelado')
    const withStock = await product()
    await entry(withStock)
    await expect(db.$transaction(tx => validateComposition(tx, { ...input.composition, version: 1 }, withStock))).rejects.toThrow('existencias')
  })
  it('pedidos: salen del almacén por omisión y solo administración elige otro', async () => {
    const id = await product()
    await entry(id, '10', a)
    await entry(id, '10', b)
    const p = await db.siigoProduct.findUniqueOrThrow({ where: { id } })
    const snapshots = new Map([[id, { id, name: p.name, code: p.code, type: 'Product', active: true, stock_control: false, prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 10 }] }] } satisfies SiigoProduct]])
    const mostrador: AppUser = { ...user, role: 'mostrador' }
    const vendedor: AppUser = { ...user, role: 'vendedor' }
    const create = (actor: AppUser, warehouseId: string | null, statusKey = 'confirmado') => createOrder(createOrderSchema.parse({ requestId: randomUUID(), customerId: customer.id, warehouseId, repartidorId: courier.id, statusKey, orderDate: today, lines: [{ productId: id, quantity: 1 }] }), actor, customer, snapshots, courier)
    const edit = async (orderId: string, actor: AppUser, warehouseId: string | null) => {
      const order = await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })
      return updateOrder(orderId, updateOrderSchema.parse({ customerId: customer.id, repartidorId: courier.id, warehouseId, version: order.version, orderDate: today, paymentStatus: order.paymentStatus, lines: [{ productId: id, quantity: 1 }] }), actor, customer, snapshots, courier)
    }
    const reservedIn = async (orderId: string) => (await db.inventoryReservation.findMany({ where: { orderId } })).map(r => r.warehouseId)

    // Solo administración cambia el almacén por omisión; un almacén inactivo no se acepta.
    let settings = await db.inventorySettings.findUniqueOrThrow({ where: { id: 1 } })
    await expect(command({ action: 'defaultOrderWarehouse', warehouseId: b, version: settings.version }, mostrador)).rejects.toThrow('administrador')
    await command({ action: 'defaultOrderWarehouse', warehouseId: b, version: settings.version })
    settings = await db.inventorySettings.findUniqueOrThrow({ where: { id: 1 } })
    expect(settings.defaultOrderWarehouseId).toBe(b)
    await expect(command({ action: 'defaultOrderWarehouse', warehouseId: a, version: settings.version - 1 })).rejects.toThrow('cambió')
    const wb = await db.inventoryWarehouse.findUniqueOrThrow({ where: { id: b } })
    await expect(command({ action: 'warehouse', id: b, version: wb.version, code: wb.code, name: wb.name, address: '', active: false })).rejects.toThrow('por omisión')

    // Mostrador y vendedor: el almacén enviado se ignora y se usa el de omisión.
    const byCounter = await create(mostrador, a)
    expect(byCounter.warehouseId).toBe(b)
    expect(await reservedIn(byCounter.id)).toEqual([b])
    const bySeller = await create(vendedor, null)
    expect(bySeller.warehouseId).toBe(b)

    // Administración elige otro almacén al crear y al editar; sin elección usa el de omisión.
    const byAdmin = await create(user, a)
    expect(byAdmin.warehouseId).toBe(a)
    expect(await reservedIn(byAdmin.id)).toEqual([a])
    expect((await create(user, null)).warehouseId).toBe(b)
    expect((await edit(byCounter.id, user, a)).warehouseId).toBe(a)
    expect(await reservedIn(byCounter.id)).toEqual([a])

    // Al editar, otro rol conserva el almacén actual aunque envíe uno distinto.
    expect((await edit(byAdmin.id, mostrador, b)).warehouseId).toBe(a)
    expect(await reservedIn(byAdmin.id)).toEqual([a])

    // Un pedido antiguo sin almacén toma el de omisión al editarse o al confirmarse.
    const legacyEdit = await create(user, null, 'ingresado')
    await db.salesOrder.update({ where: { id: legacyEdit.id }, data: { warehouseId: null } })
    expect((await edit(legacyEdit.id, vendedor, a)).warehouseId).toBe(b)
    const legacyConfirm = await create(user, null, 'ingresado')
    await db.salesOrder.update({ where: { id: legacyConfirm.id }, data: { warehouseId: null } })
    await transition(legacyConfirm.id, 'confirmado')
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: legacyConfirm.id } })).warehouseId).toBe(b)
    expect(await reservedIn(legacyConfirm.id)).toEqual([b])

    // La migración inicializa el ajuste con el almacén activo «Mostrador».
    const counterWarehouse = await command({ action: 'warehouse', code: 'MOSTR', name: ' Mostrador ', address: '', active: true }) as { id: string }
    await db.inventorySettings.update({ where: { id: 1 }, data: { defaultOrderWarehouseId: null } })
    const migration = readFileSync('supabase/migrations/20261208173000_default_order_warehouse.sql', 'utf8')
    await db.$executeRawUnsafe(migration.slice(migration.indexOf('UPDATE "inventory_settings"')))
    expect((await db.inventorySettings.findUniqueOrThrow({ where: { id: 1 } })).defaultOrderWarehouseId).toBe(counterWarehouse.id)

    for (const order of [byCounter, bySeller, byAdmin, legacyEdit, legacyConfirm]) await transition(order.id, 'cancelado')
    await db.inventorySettings.update({ where: { id: 1 }, data: { defaultOrderWarehouseId: null } })
  })
  it('gastos internos: descuentan a costo, son idempotentes, se anulan con reversa y son inmutables', async () => {
    const productId = await product()
    await command({ action: 'move', type: 'entrada', warehouseId: a, date: today, reason: 'Entrada con costo', lines: [{ productId, quantity: '10', unitCost: '12.345', costCurrency: 'MXN' }] })
    const noCost = await product()
    await entry(noCost, '5')
    const before = await balance(productId)
    const input = { requestId: randomUUID(), date: today, warehouseId: a, reason: 'Material para igualaciones', notes: '', lines: [{ productId, quantity: '3' }] }
    const created = await createInternalExpense(input, user)
    expect(created).toMatchObject({ status: 'vigente', totalCost: 37.04, items: [{ quantity: '3', unitCost: 12.345, total: 37.04 }] })
    expect(new Decimal((await balance(productId)).quantity.toString()).eq(new Decimal(before.quantity.toString()).minus(3))).toBe(true)
    const movement = await db.inventoryMovement.findUniqueOrThrow({ where: { originKey: `internal-expense:${created.id}` } })
    expect(movement.type).toBe('consumo_interno')
    // Reintento con la misma solicitud: no descuenta otra vez.
    expect((await createInternalExpense(input, user)).id).toBe(created.id)
    expect(await db.internalExpense.count({ where: { id: created.id } })).toBe(1)
    await expect(createInternalExpense({ ...input, requestId: randomUUID(), lines: [{ productId: noCost, quantity: '1' }] }, user)).rejects.toMatchObject({ statusMessage: expect.stringContaining('no tiene costo') })
    await expect(createInternalExpense({ ...input, requestId: randomUUID(), lines: [{ productId, quantity: '1000' }] }, user)).rejects.toMatchObject({ statusMessage: expect.stringContaining('Existencias insuficientes') })
    // El movimiento solo se corrige desde el gasto interno.
    await expect(command({ action: 'reverse', movementId: movement.id, date: today, reason: 'Reversa directa' })).rejects.toMatchObject({ statusMessage: expect.stringContaining('documento de origen') })
    await expect(db.$executeRawUnsafe(`UPDATE internal_expenses SET reason = 'otro' WHERE id = '${created.id}'`)).rejects.toThrow('inmutables')
    await expect(db.$executeRawUnsafe(`DELETE FROM internal_expense_items WHERE expense_id = '${created.id}'`)).rejects.toThrow('inmutables')
    const voided = await voidInternalExpense(created.id, { requestId: randomUUID(), reason: 'Capturado por error' }, user)
    expect(voided).toMatchObject({ status: 'anulado', voided: { reason: 'Capturado por error' } })
    expect(new Decimal((await balance(productId)).quantity.toString()).eq(before.quantity.toString())).toBe(true)
    await expect(voidInternalExpense(created.id, { requestId: randomUUID(), reason: 'Otra vez' }, user)).rejects.toMatchObject({ statusMessage: expect.stringContaining('ya fue anulado') })
    await expect(db.$executeRawUnsafe(`UPDATE internal_expenses SET void_reason = 'cambio' WHERE id = '${created.id}'`)).rejects.toThrow('inmutables')
    expect(await db.auditEvent.count({ where: { entityType: 'internal_expense', entityId: created.id, action: 'void' } })).toBe(1)
  })

  it('el kardex reconstruye existencias y las reservas coinciden; SQL protege historial y acceso directo', async () => {
    const balances = await db.inventoryBalance.findMany()
    for (const row of balances) {
      const sum = await db.inventoryMovementLine.aggregate({ where: { warehouseId: row.warehouseId, productId: row.productId }, _sum: { delta: true } })
      const reservations = await db.inventoryReservation.aggregate({ where: { warehouseId: row.warehouseId, productId: row.productId }, _sum: { quantity: true } })
      expect(new Decimal(sum._sum.delta?.toString() ?? '0').eq(row.quantity.toString())).toBe(true)
      expect(new Decimal(reservations._sum.quantity?.toString() ?? '0').eq(row.reserved.toString())).toBe(true)
    }
    await expect(db.$executeRawUnsafe('UPDATE inventory_movements SET reason = reason')).rejects.toThrow('inmutable')
    for (const role of ['anon', 'authenticated']) {
      await expect(db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`)
        return tx.inventoryBalance.findMany()
      })).rejects.toThrow()
      for (const table of ['product_components', 'product_writes']) await expect(db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`)
        return tx.$queryRawUnsafe(`SELECT * FROM ${table}`)
      })).rejects.toThrow()
    }
  })
})

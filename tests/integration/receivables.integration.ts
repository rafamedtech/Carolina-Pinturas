import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createError } from 'h3'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '../../generated/prisma/client'
import type { AppUser } from '../../app/types/siigo'

const { PrismaPg } = createRequire(import.meta.url)('@prisma/adapter-pg') as typeof import('@prisma/adapter-pg')

vi.stubGlobal('createError', createError)
const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), today: vi.fn(() => '2027-03-15') }))
vi.mock('../../server/utils/prisma', () => ({ usePrisma: mocks.getPrisma }))
// Cierre de enero y cobro en febrero de 2027: «hoy» simulado posterior.
vi.mock('#shared/utils/datetime', async importOriginal => ({ ...(await importOriginal<object>()), mexicoToday: mocks.today }))

const { createReceipt, voidReceipt, getReceipt, listReceivables, saveOrderCredit } = await import('../../server/utils/receivables')
const { voidOrderPayment } = await import('../../server/utils/order-payments')
const { updateOrderStatus } = await import('../../server/utils/orders')

// Solo con una base local explícita (Supabase local de Pinturas); nunca DATABASE_URL.
const url = process.env.RECEIVABLES_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('cobranza: transacciones PostgreSQL', () => {
  let db: PrismaClient
  const customerId = randomUUID()
  const otherCustomerId = randomUUID()
  const admin: AppUser = { id: randomUUID(), name: 'Admin cobranza', email: `rcv-admin-${randomUUID()}@example.test`, role: 'admin', repartidorId: null }
  const collector = { id: randomUUID(), name: 'Cobrador prueba' }
  const reader = { id: randomUUID(), name: 'Consulta prueba' }
  const orders: Record<'a' | 'b' | 'c' | 'other', string> = { a: randomUUID(), b: randomUUID(), c: randomUUID(), other: randomUUID() }

  async function order(id: string, customer: string, total: number, orderDate: string, deliveredAt: string) {
    await db.salesOrder.create({ data: {
      id, statusKey: 'entregado', customerId: customer, customerNameSnapshot: 'Cliente cobranza', customerPayload: {},
      orderDate: new Date(`${orderDate}T00:00:00Z`), total, subtotal: total, vendedorNombre: 'Prueba', vendedorEmail: admin.email,
      createdByName: 'Prueba', createdByEmail: admin.email, createdByRole: 'admin', updatedByEmail: admin.email
    } })
    await db.salesOrderStatusHistory.create({ data: {
      orderId: id, fromStatusKey: 'confirmado', toStatusKey: 'entregado', changedByName: 'Prueba', changedByEmail: admin.email,
      changedByRole: 'admin', changedAt: new Date(`${deliveredAt}T18:00:00Z`)
    } })
  }
  const status = async (id: string) => (await db.salesOrder.findUniqueOrThrow({ where: { id } })).paymentStatus
  const receiptInput = (requestId = randomUUID()) => ({
    requestId, customerId, currencyCode: 'MXN' as const, date: '2027-02-03', paymentMethod: 'transferencia',
    amount: 900, reference: 'SPEI 123', observations: null,
    applications: [{ orderId: orders.a, amount: 400 }, { orderId: orders.b, amount: 500 }]
  })

  beforeAll(async () => {
    const target = new URL(url!)
    if (!['127.0.0.1', 'localhost'].includes(target.hostname)) throw new Error('Usa PostgreSQL local.')
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) })
    mocks.getPrisma.mockReturnValue(db)
    await db.appUser.createMany({ data: [
      { userId: admin.id, email: admin.email, name: admin.name, role: 'admin' },
      { userId: collector.id, email: `rcv-col-${randomUUID()}@example.test`, name: collector.name, role: 'vendedor' },
      { userId: reader.id, email: `rcv-read-${randomUUID()}@example.test`, name: reader.name, role: 'consulta' }
    ] })
    for (const id of [customerId, otherCustomerId]) {
      await db.siigoCustomer.create({ data: { id, name: ['Cliente cobranza'], displayName: 'Cliente cobranza', type: 'Customer', active: true, rawPayload: {} } })
    }
    await order(orders.a, customerId, 1000, '2027-01-04', '2027-01-05')
    await order(orders.b, customerId, 500, '2027-01-08', '2027-01-09')
    await order(orders.c, customerId, 300, '2027-01-10', '2027-01-10')
    await order(orders.other, otherCustomerId, 200, '2027-01-10', '2027-01-10')
  })

  afterAll(async () => {
    if (!db) return
    const ids = Object.values(orders)
    // audit_events es de solo inserción: sus filas de prueba se quedan en la base local.
    await db.salesOrderPayment.deleteMany({ where: { orderId: { in: ids } } })
    await db.salesOrderReceipt.deleteMany({ where: { customerId: { in: [customerId, otherCustomerId] } } })
    await db.salesOrderCredit.deleteMany({ where: { orderId: { in: ids } } })
    await db.salesOrderStatusHistory.deleteMany({ where: { orderId: { in: ids } } })
    await db.salesOrder.deleteMany({ where: { id: { in: ids } } })
    await db.siigoCustomer.deleteMany({ where: { id: { in: [customerId, otherCustomerId] } } })
    await db.appUser.deleteMany({ where: { userId: { in: [admin.id, collector.id, reader.id] } } })
    await db.$disconnect()
  })

  it('registra el crédito con emisión = entrega y valida personas y fechas', async () => {
    await expect(saveOrderCredit(orders.a, { authorizedById: admin.id, collectorId: reader.id, dueDate: '2027-01-20' }, admin, 'create'))
      .rejects.toMatchObject({ statusCode: 422 })
    await expect(saveOrderCredit(orders.a, { authorizedById: admin.id, collectorId: collector.id, dueDate: '2027-01-01' }, admin, 'create'))
      .rejects.toMatchObject({ statusCode: 422 })
    await expect(saveOrderCredit(orders.a, { authorizedById: admin.id, collectorId: collector.id, dueDate: '2027-01-20' }, { ...admin, role: 'mostrador' }, 'create'))
      .rejects.toMatchObject({ statusCode: 403 })

    const context = await saveOrderCredit(orders.a, { authorizedById: admin.id, collectorId: collector.id, dueDate: '2027-01-20' }, admin, 'create')
    expect(context.credit).toMatchObject({ issueDate: '2027-01-05', dueDate: '2027-01-20', collector: { id: collector.id } })
    await expect(saveOrderCredit(orders.a, { authorizedById: admin.id, collectorId: collector.id }, admin, 'create')).rejects.toMatchObject({ statusCode: 409 })
    const edited = await saveOrderCredit(orders.a, { authorizedById: admin.id, collectorId: collector.id, notes: 'Plazo 15 días' }, admin, 'update')
    expect(edited.credit).toMatchObject({ dueDate: '2027-01-20', notes: 'Plazo 15 días' })
  })

  it('crea un solo cobro ante envíos paralelos y rechaza el mismo requestId con otros datos', async () => {
    const input = receiptInput()
    const results = await Promise.all([createReceipt(input, admin), createReceipt(input, admin), createReceipt(input, admin)])
    expect(new Set(results.map(item => item.id)).size).toBe(1)
    expect(results.filter(item => !item.repeated)).toHaveLength(1)
    expect(await db.salesOrderPayment.count({ where: { receiptId: results[0]!.id } })).toBe(2)
    await expect(createReceipt({ ...input, reference: 'otra' }, admin)).rejects.toMatchObject({ statusCode: 409 })

    const receipt = await getReceipt(results[0]!.id)
    expect(receipt).toMatchObject({ amount: 900, date: '2027-02-03', customerName: 'Cliente cobranza' })
    expect(receipt.applications.map(item => item.amount).sort()).toEqual([400, 500])
    expect(await status(orders.a)).toBe('abonado')
    expect(await status(orders.b)).toBe('pago_recibido')
  })

  it('no permite aplicar más que el saldo, otro cliente, fechas futuras ni sumas distintas', async () => {
    const base = receiptInput()
    await expect(createReceipt({ ...base, amount: 700, applications: [{ orderId: orders.a, amount: 700 }] }, admin)).rejects.toMatchObject({ statusCode: 422 })
    await expect(createReceipt({ ...base, amount: 100, applications: [{ orderId: orders.other, amount: 100 }] }, admin)).rejects.toMatchObject({ statusCode: 422 })
    await expect(createReceipt({ ...base, date: '2027-03-16', amount: 100, applications: [{ orderId: orders.c, amount: 100 }] }, admin)).rejects.toMatchObject({ statusCode: 422 })
    await expect(createReceipt({ ...base, amount: 100, applications: [{ orderId: orders.c, amount: 100 }] }, { ...admin, role: 'vendedor' })).rejects.toMatchObject({ statusCode: 403 })
    expect(await db.salesOrderPayment.count({ where: { orderId: orders.c } })).toBe(0)
  })

  it('calcula el saldo a una fecha: el cierre de enero no cambia por el cobro de febrero', async () => {
    const january = await listReceivables({ status: 'open', asOf: '2027-01-31' })
    const rowA = january.results.find(row => row.orderId === orders.a)
    expect(rowA).toMatchObject({ balance: 1000, paid: 0, daysOverdue: 11, bucket: 'days_1_30' })
    expect(january.results.find(row => row.orderId === orders.b)).toMatchObject({ balance: 500, bucket: 'no_credit', issueDate: '2027-01-09' })

    const february = await listReceivables({ status: 'open', asOf: '2027-02-28' })
    expect(february.results.find(row => row.orderId === orders.a)).toMatchObject({ balance: 600, paid: 400, bucket: 'days_31_60' })
    expect(february.results.some(row => row.orderId === orders.b)).toBe(false)

    const beforeDelivery = await listReceivables({ status: 'open', asOf: '2027-01-08', customerId })
    expect(beforeDelivery.results.map(row => row.orderId)).toEqual([orders.a])
    const byCollector = await listReceivables({ status: 'all', asOf: '2027-02-28', collectorId: collector.id })
    expect(byCollector.results.map(row => row.orderId)).toEqual([orders.a])
  })

  it('no cancela un pedido a crédito con saldo', async () => {
    const current = await db.salesOrder.findUniqueOrThrow({ where: { id: orders.a } })
    await expect(updateOrderStatus(orders.a, { statusKey: 'cancelado', version: current.version }, admin)).rejects.toMatchObject({ statusCode: 409 })
  })

  it('anula pagos sueltos y cobros completos; un pago del cobro solo se anula desde el cobro', async () => {
    const single = await db.salesOrderPayment.create({ data: {
      orderId: orders.c, paymentMethod: 'efectivo', amount: 300, paymentDate: new Date('2027-01-20T00:00:00Z'),
      createdByName: 'Prueba', createdByEmail: admin.email, createdByRole: 'admin'
    } })
    await db.salesOrder.update({ where: { id: orders.c }, data: { paymentStatus: 'pago_recibido' } })
    await voidOrderPayment(orders.c, single.id, 'Cheque devuelto', admin)
    expect(await status(orders.c)).toBe('pendiente_pago')
    expect(await db.salesOrderPayment.findUniqueOrThrow({ where: { id: single.id } })).toMatchObject({ voidReason: 'Cheque devuelto', voidedByEmail: admin.email })

    const receiptPayment = await db.salesOrderPayment.findFirstOrThrow({ where: { orderId: orders.a, receiptId: { not: null } } })
    await expect(voidOrderPayment(orders.a, receiptPayment.id, 'Error', admin)).rejects.toMatchObject({ statusCode: 409 })

    const voided = await voidReceipt(receiptPayment.receiptId!, 'Transferencia rechazada', admin)
    expect(voided.voidReason).toBe('Transferencia rechazada')
    expect(voided.applications.every(item => item.voidedAt)).toBe(true)
    expect(await status(orders.a)).toBe('pendiente_pago')
    expect(await status(orders.b)).toBe('pendiente_pago')
    await expect(voidReceipt(receiptPayment.receiptId!, 'Otra vez', admin)).rejects.toMatchObject({ statusCode: 409 })

    const after = await listReceivables({ status: 'open', asOf: '2027-02-28', customerId })
    expect(after.results.find(row => row.orderId === orders.a)?.balance).toBe(1000)
    expect(await db.auditEvent.count({ where: { entityId: { in: [single.id, receiptPayment.receiptId!] }, action: 'void' } })).toBe(2)
  })
})

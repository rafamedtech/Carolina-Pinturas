import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUser } from '../../app/types/siigo'
import { listOrders } from '../../server/utils/orders'

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  aggregate: vi.fn()
}))

vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({
    salesOrder: {
      findMany: mocks.findMany,
      count: mocks.count,
      aggregate: mocks.aggregate
    }
  })
}))

const admin: AppUser = {
  id: 'admin-1',
  name: 'Administrador',
  email: 'admin@example.com',
  role: 'admin',
  repartidorId: null
}

describe('listado de pedidos', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findMany.mockResolvedValue([])
    mocks.count.mockResolvedValue(0)
    mocks.aggregate.mockResolvedValue({ _sum: { total: null } })
  })

  it('filtra por el identificador exacto del cliente', async () => {
    const customerId = '9bf22cf2-ba6b-4030-b9a6-3286ea440b61'

    await listOrders({ page: 1, pageSize: 25, customerId }, admin)

    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([{ customerId }])
      })
    }))
    expect(mocks.count).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([{ customerId }])
      })
    }))
  })

  it.each([['created', true], ['failed', false], ['pending', false], [null, false]])('expone la facturación con estado %s', async (invoiceStatus, expected) => {
    mocks.findMany.mockResolvedValue([{
      id: 'order-1', folio: 1,
      status: { key: 'entregado', label: 'Entregado', color: 'success', sortOrder: 1, isTerminal: true },
      customerId: 'customer-1', customerNameSnapshot: 'Cliente', customerRfcSnapshot: null,
      orderDate: new Date('2026-10-19T00:00:00Z'), promisedDate: null,
      total: 100, _count: { items: 1 }, paymentStatus: 'pagado', paymentMethod: 'efectivo',
      siigoInvoice: invoiceStatus ? { status: invoiceStatus, siigoInvoiceName: 'FV-1-123', siigoInvoiceId: 'invoice-1' } : null,
      createdAt: new Date(), updatedAt: new Date()
    }])
    const result = await listOrders({ page: 1, pageSize: 25, view: 'facturacion' }, admin)
    expect(result.results[0]?.invoiceCreated).toBe(expected)
    expect(result.results[0]?.siigoInvoiceName).toBe(expected ? 'FV-1-123' : null)
    expect(result.results[0]?.siigoInvoiceId).toBe(expected ? 'invoice-1' : null)
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({ siigoInvoice: { select: { status: true, siigoInvoiceName: true, siigoInvoiceId: true } } })
    }))
  })

  it('filtra pedidos por los clientes marcados para la vista interna', async () => {
    await listOrders({ page: 1, pageSize: 25, internalCustomers: true }, admin)

    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([{
          customer: { isInternalOrderCustomer: true }
        }])
      })
    }))
  })

  it.each([true, false])('expone el repartidor y la fecha real de entrega (historial: %s)', async (hasHistory) => {
    mocks.findMany.mockResolvedValue([{
      id: 'order-1', folio: 1,
      status: { key: 'entregado', label: 'Entregado', color: 'success', sortOrder: 1, isTerminal: true },
      customerId: 'customer-1', customerNameSnapshot: 'Cliente', customerRfcSnapshot: null,
      orderDate: new Date('2026-10-19T00:00:00Z'), promisedDate: null,
      repartidorNombreSnapshot: 'Juan',
      statusHistory: hasHistory
        ? [
            { toStatusKey: 'entregado', changedAt: new Date('2026-10-20T18:30:00Z') },
            { toStatusKey: 'entregado', changedAt: new Date('2026-10-21T19:00:00Z') },
            { toStatusKey: 'confirmado', changedAt: new Date('2026-10-22T20:00:00Z') }
          ]
        : [],
      total: 100, _count: { items: 1 }, paymentStatus: 'pagado', paymentMethod: 'efectivo',
      createdAt: new Date('2026-10-19T18:00:00Z'), updatedAt: new Date('2026-10-23T20:00:00Z')
    }])

    const result = await listOrders({ page: 1, pageSize: 25, view: 'entregado' }, admin)

    expect(result.results[0]?.repartidorName).toBe('Juan')
    expect(result.results[0]?.deliveredAt).toBe(hasHistory ? '2026-10-21T19:00:00.000Z' : null)
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({
        statusHistory: {
          where: { toStatusKey: 'entregado' },
          orderBy: { changedAt: 'desc' },
          take: 1,
          select: { toStatusKey: true, changedAt: true }
        }
      })
    }))
  })

  it.each([
    [[], 100.30],
    [[20.10, 30.10], 50.10],
    [[100.30], 0],
    [[120], 0]
  ])('calcula el saldo pendiente con los abonos %j', async (amounts, expectedBalance) => {
    mocks.findMany.mockResolvedValue([{
      id: 'order-1', folio: 1,
      status: { key: 'entregado', label: 'Entregado', color: 'success', sortOrder: 1, isTerminal: true },
      customerId: 'customer-1', customerNameSnapshot: 'Cliente', customerRfcSnapshot: null,
      orderDate: new Date('2026-10-19T00:00:00Z'), promisedDate: null,
      total: 100.30, _count: { items: 1 }, paymentStatus: 'abonado', paymentMethod: 'efectivo',
      payments: amounts.map(amount => ({ amount })),
      createdAt: new Date(), updatedAt: new Date()
    }])

    const result = await listOrders({ page: 1, pageSize: 25, view: 'pendiente_pago' }, admin)

    expect(result.results[0]?.balance).toBe(expectedBalance)
    expect(result.results[0]?.total).toBe(100.30)
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({ payments: { where: { voidedAt: null }, select: { amount: true } } })
    }))
  })

  it.each([
    ['cotizacion', { statusKey: 'borrador' }],
    ['pendiente_pago', { paymentStatus: { in: ['pendiente_pago', 'abonado'] }, statusKey: { notIn: ['borrador', 'cancelado'] } }],
    ['entregado', { statusKey: 'entregado' }],
    ['facturacion', { requiresInvoice: true }],
    ['cancelado', { statusKey: 'cancelado' }]
  ] as const)('aplica el filtro de la vista %s', async (view, expectedFilter) => {
    await listOrders({ page: 1, pageSize: 25, view }, admin)

    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([expectedFilter])
      })
    }))
  })

  it.each(['pendiente_pago', 'abonado', 'pago_recibido'])('excluye cotizaciones y cancelados del filtro %s y sus totales', async (paymentStatus) => {
    await listOrders({ page: 1, pageSize: 25, paymentStatus }, admin)
    const where = expect.objectContaining({
      AND: expect.arrayContaining([{
        paymentStatus,
        statusKey: { notIn: ['borrador', 'cancelado'] }
      }])
    })
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }))
    expect(mocks.count).toHaveBeenCalledWith(expect.objectContaining({ where }))
    expect(mocks.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where }))
  })

  it.each([
    ['MOSTRADOR .', 'MOSTRADOR'],
    ['mostrador  .', 'MOSTRADOR'],
    ['MOSTRADOR', 'MOSTRADOR'],
    ['Mostrador Norte', 'Mostrador Norte']
  ])('muestra el snapshot «%s» como «%s»', async (snapshot, expected) => {
    mocks.findMany.mockResolvedValue([{
      id: 'order-1', folio: 1,
      status: { key: 'entregado', label: 'Entregado', color: 'success', sortOrder: 1, isTerminal: true },
      customerId: 'customer-1', customerNameSnapshot: snapshot, customerRfcSnapshot: null,
      orderDate: new Date('2026-10-19T00:00:00Z'), promisedDate: null,
      total: 100, _count: { items: 1 }, paymentStatus: 'pagado', paymentMethod: 'efectivo',
      createdAt: new Date(), updatedAt: new Date()
    }])

    const result = await listOrders({ page: 1, pageSize: 25, view: 'entregado' }, admin)

    expect(result.results[0]?.customer.name).toBe(expected)
  })

  it('separa los pedidos de mostrador de los de vendedor', async () => {
    await listOrders({ page: 1, pageSize: 25, view: 'mostrador' }, admin)

    const counterFilter = {
      OR: [
        { customerNameSnapshot: { equals: 'MOSTRADOR .', mode: 'insensitive' } },
        { customerNameSnapshot: { equals: 'MOSTRADOR', mode: 'insensitive' } }
      ]
    }
    expect(mocks.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([counterFilter])
      })
    }))

    await listOrders({ page: 1, pageSize: 25, view: 'vendedor' }, admin)

    expect(mocks.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([{
          NOT: counterFilter,
          customer: { isInternalOrderCustomer: false }
        }])
      })
    }))
  })

  it('excluye clientes internos en vendedor también del conteo y del importe total', async () => {
    await listOrders({ page: 2, pageSize: 25, view: 'vendedor', search: 'Cliente' }, admin)

    const where = mocks.findMany.mock.calls[0]![0].where
    expect(where.AND).toEqual(expect.arrayContaining([
      expect.objectContaining({ customer: { isInternalOrderCustomer: false } })
    ]))
    expect(mocks.count).toHaveBeenCalledWith({ where })
    expect(mocks.aggregate).toHaveBeenCalledWith({ where, _sum: { total: true } })
  })

  describe('trabajo del taller (OT de CVR)', () => {
    const linkedOrder = {
      id: 'order-2', folio: 2,
      status: { key: 'entregado', label: 'Entregado', color: 'success', sortOrder: 1, isTerminal: true },
      customerId: 'customer-2', customerNameSnapshot: 'Carrocería', customerRfcSnapshot: null,
      orderDate: new Date('2026-12-10T00:00:00Z'), promisedDate: null,
      total: 100, _count: { items: 1 }, paymentStatus: 'pendiente_pago', paymentMethod: null,
      siigoInvoice: null,
      cvrServiceOrderId: '3f2b6c1e-8a4d-4f7e-9b2a-1c5d7e9f0a12', cvrServiceOrderFolio: 'CAR-0007',
      cvrVehicle: 'Nissan Versa 2020', cvrVehicleUnit: 'Unidad 12', cvrCustomerName: 'Cliente Demo',
      createdAt: new Date(), updatedAt: new Date()
    }
    const vendedor: AppUser = { ...admin, id: 'vendedor-1', role: 'vendedor' }
    const searchFields = (call: unknown) => JSON.stringify(call)

    it('admin recibe vehículo, Unidad y cliente del taller', async () => {
      mocks.findMany.mockResolvedValue([linkedOrder])
      const result = await listOrders({ page: 1, pageSize: 25, internalCustomers: true }, admin)
      expect(result.results[0]?.cvrServiceOrder).toEqual({
        folio: 'CAR-0007', vehicle: 'Nissan Versa 2020', unit: 'Unidad 12', customerName: 'Cliente Demo'
      })
    })

    it('un pedido histórico sin Unidad conserva folio y vehículo', async () => {
      mocks.findMany.mockResolvedValue([{ ...linkedOrder, cvrVehicleUnit: null }])
      const result = await listOrders({ page: 1, pageSize: 25, internalCustomers: true }, admin)
      expect(result.results[0]?.cvrServiceOrder).toEqual({
        folio: 'CAR-0007', vehicle: 'Nissan Versa 2020', unit: null, customerName: 'Cliente Demo'
      })
    })

    it('un rol sin acceso a pedidos internos solo recibe el folio de la OT', async () => {
      mocks.findMany.mockResolvedValue([linkedOrder])
      const result = await listOrders({ page: 1, pageSize: 25 }, vendedor)
      expect(result.results[0]?.cvrServiceOrder).toEqual({ folio: 'CAR-0007', vehicle: null, unit: null, customerName: null })
    })

    it('solo los roles con acceso a pedidos internos buscan por Unidad, OT o cliente del taller', async () => {
      await listOrders({ page: 1, pageSize: 25, search: 'Unidad 12' }, admin)
      const adminWhere = searchFields(mocks.findMany.mock.calls[0]![0])
      expect(adminWhere).toContain('cvrVehicleUnit')
      expect(adminWhere).toContain('cvrServiceOrderFolio')
      await listOrders({ page: 1, pageSize: 25, search: 'Unidad 12' }, vendedor)
      const vendedorWhere = searchFields(mocks.findMany.mock.calls[1]![0])
      expect(vendedorWhere).not.toContain('cvrVehicleUnit')
      expect(vendedorWhere).not.toContain('cvrCustomerName')
      expect(vendedorWhere).not.toContain('cvrServiceOrderFolio')
    })
  })
})

import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'

// CVR-21 · Vínculo de pedidos internos de Carrocería con órdenes de trabajo de CVR.

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  config: { url: 'https://cvr.example.test', token: 't'.repeat(40) },
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  findCustomer: vi.fn(),
  getOrder: vi.fn(),
  createEvent: vi.fn()
}))

vi.stubGlobal('createError', createError)
vi.stubGlobal('$fetch', mocks.fetch)
vi.mock('#app/nuxt', async importOriginal => ({ ...(await importOriginal<object>()), useRuntimeConfig: () => ({ cvrIntegration: mocks.config, cvrSyncToken: 's'.repeat(40) }) }))
vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({
    salesOrder: { findFirst: mocks.findFirst, updateMany: mocks.updateMany },
    siigoCustomer: { findUnique: mocks.findCustomer },
    $transaction: (action: (tx: unknown) => unknown) => action({
      salesOrder: { updateMany: mocks.updateMany },
      salesOrderEvent: { create: mocks.createEvent }
    })
  })
}))
vi.mock('../../server/utils/orders', () => ({
  getOrder: mocks.getOrder,
  orderVisibilityWhere: () => ({})
}))

const { getCvrServiceOrder, searchCvrServiceOrders } = await import('../../server/utils/cvr-integration')
const { cvrServiceOrderSnapshot, resolveNewOrderCvrLink, updateOrderCvrServiceOrder } = await import('../../server/utils/order-cvr-link')

const serviceOrderId = '3f2b6c1e-8a4d-4f7e-9b2a-1c5d7e9f0a12'
const otherServiceOrderId = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f'
const serviceOrder = {
  id: serviceOrderId,
  orderNumber: 'CAR-0007',
  status: 'IN_PROGRESS',
  createdAt: '2026-12-01T10:00:00.000Z',
  workshop: { slug: 'carroceria', name: 'Carrocería' },
  customerName: 'Cliente Demo',
  vehicle: { make: 'Nissan', model: 'Versa', year: 2020, unitAlias: 'Unidad 12', licensePlate: 'ABC123' }
}
const mostrador = { role: 'mostrador', email: 'mostrador@example.test' } as never
const admin = { role: 'admin', email: 'admin@example.test' } as never
const fetchError = (status: number) => Object.assign(new Error('fetch'), { response: { status } })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.config = { url: 'https://cvr.example.test/', token: 't'.repeat(40) }
  mocks.getOrder.mockResolvedValue({ id: 'pedido' })
  mocks.updateMany.mockResolvedValue({ count: 1 })
})

describe('cliente de CVR', () => {
  it('consulta con URL fija, token Bearer y tiempo límite', async () => {
    mocks.fetch.mockResolvedValue([serviceOrder])
    await expect(searchCvrServiceOrders('CAR')).resolves.toEqual([serviceOrder])
    expect(mocks.fetch).toHaveBeenCalledWith('/api/integrations/carolina/service-orders', expect.objectContaining({
      baseURL: 'https://cvr.example.test',
      query: { search: 'CAR' },
      headers: { Authorization: `Bearer ${'t'.repeat(40)}` },
      timeout: 10_000
    }))
  })

  it('excluye órdenes canceladas y liquidadas aunque CVR las devuelva', async () => {
    mocks.fetch.mockResolvedValue([serviceOrder, { ...serviceOrder, status: 'CANCELLED' }, { ...serviceOrder, status: 'LIQUIDATED' }])
    await expect(searchCvrServiceOrders('CAR')).resolves.toEqual([serviceOrder])
  })

  it('sin configuración responde 503 sin llamar a CVR', async () => {
    mocks.config = { url: '', token: '' }
    await expect(searchCvrServiceOrders('')).rejects.toMatchObject({ statusCode: 503 })
    // CVR-23.2: tener el token de sync no habilita la consulta.
    mocks.config = { url: 'https://cvr.example.test', token: '' }
    await expect(searchCvrServiceOrders('')).rejects.toMatchObject({ statusCode: 503 })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('exige HTTPS salvo CVR local', async () => {
    mocks.config = { url: 'http://cvr.example.test', token: 't'.repeat(40) }
    await expect(searchCvrServiceOrders('')).rejects.toMatchObject({ statusCode: 503 })
    mocks.config = { url: 'http://localhost:3000', token: 't'.repeat(40) }
    mocks.fetch.mockResolvedValueOnce([])
    await expect(searchCvrServiceOrders('')).resolves.toEqual([])
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  it('credencial rechazada por CVR responde 503 con mensaje de configuración', async () => {
    mocks.fetch.mockRejectedValueOnce(fetchError(401))
    await expect(searchCvrServiceOrders('')).rejects.toMatchObject({ statusCode: 503 })
  })

  it('descarta una respuesta que no es la orden pedida o no es de Carrocería', async () => {
    mocks.fetch.mockResolvedValueOnce({ ...serviceOrder, id: '11111111-1111-4111-8111-111111111111' })
    await expect(getCvrServiceOrder(serviceOrderId)).resolves.toBeNull()
    mocks.fetch.mockResolvedValueOnce({ ...serviceOrder, workshop: { slug: 'mecanica', name: 'Mecánica' } })
    await expect(getCvrServiceOrder(serviceOrderId)).resolves.toBeNull()
  })

  it('acepta la respuesta con o sin placa y con Unidad vacía; exige el campo Unidad (CVR-22.1)', async () => {
    const { licensePlate: _plate, ...withoutPlate } = serviceOrder.vehicle
    for (const vehicle of [withoutPlate, { ...withoutPlate, unitAlias: null }, { ...withoutPlate, licensePlate: null }]) {
      mocks.fetch.mockResolvedValueOnce({ ...serviceOrder, vehicle })
      await expect(getCvrServiceOrder(serviceOrderId)).resolves.toEqual({ ...serviceOrder, vehicle })
    }
    const { unitAlias: _unit, ...withoutUnit } = serviceOrder.vehicle
    mocks.fetch.mockResolvedValueOnce({ ...serviceOrder, vehicle: withoutUnit })
    await expect(getCvrServiceOrder(serviceOrderId)).rejects.toMatchObject({ statusCode: 502 })
  })

  it('CVR caído o respuesta inesperada responde 502', async () => {
    mocks.fetch.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    await expect(searchCvrServiceOrders('')).rejects.toMatchObject({ statusCode: 502 })
    mocks.fetch.mockResolvedValueOnce([{ id: 'x' }])
    await expect(searchCvrServiceOrders('')).rejects.toMatchObject({ statusCode: 502 })
  })

  it('una orden que CVR no encuentra (otro negocio) es null; un id inválido no llega a CVR', async () => {
    mocks.fetch.mockRejectedValueOnce(fetchError(404))
    await expect(getCvrServiceOrder(serviceOrderId)).resolves.toBeNull()
    await expect(getCvrServiceOrder('../../otra-ruta')).resolves.toBeNull()
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.fetch.mock.calls[0]![0]).toBe(`/api/integrations/carolina/service-orders/${serviceOrderId}`)
  })
})

describe('vínculo del pedido', () => {
  const bodyShopOrder = { version: 3, statusKey: 'confirmado', cvrServiceOrderId: null, customer: { cvrWorkshopSlug: 'carroceria' } }

  it('guarda id, folio, fecha, usuario y la copia del trabajo solo en las columnas del vínculo', async () => {
    mocks.findFirst.mockResolvedValue(bodyShopOrder)
    mocks.fetch.mockResolvedValue(serviceOrder)
    await updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: serviceOrderId, version: 3 }, mostrador)
    const call = mocks.updateMany.mock.calls[0]![0]
    expect(call.where).toEqual({ id: 'pedido', version: 3 })
    expect(Object.keys(call.data).sort()).toEqual([
      'cvrCustomerName', 'cvrLinkedAt', 'cvrLinkedByEmail', 'cvrServiceOrderFolio', 'cvrServiceOrderId',
      'cvrVehicle', 'cvrVehiclePlate', 'cvrVehicleUnit', 'updatedByEmail', 'version'
    ])
    expect(call.data).toMatchObject({
      cvrServiceOrderId: serviceOrderId,
      cvrServiceOrderFolio: 'CAR-0007',
      cvrLinkedByEmail: 'mostrador@example.test',
      cvrVehicle: 'Nissan Versa 2020',
      cvrVehicleUnit: 'Unidad 12',
      cvrVehiclePlate: null,
      cvrCustomerName: 'Cliente Demo'
    })
  })

  it('rechaza órdenes que CVR no reconoce como de Carrocería canceladas o liquidadas', async () => {
    mocks.findFirst.mockResolvedValue(bodyShopOrder)
    mocks.fetch.mockRejectedValueOnce(fetchError(404))
    await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: serviceOrderId, version: 3 }, mostrador))
      .rejects.toMatchObject({ statusCode: 422 })
    mocks.fetch.mockResolvedValueOnce({ ...serviceOrder, status: 'CANCELLED' })
    await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: serviceOrderId, version: 3 }, mostrador))
      .rejects.toMatchObject({ statusCode: 422 })
    mocks.fetch.mockResolvedValueOnce({ ...serviceOrder, status: 'LIQUIDATED' })
    await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: serviceOrderId, version: 3 }, mostrador))
      .rejects.toMatchObject({ statusCode: 422, statusMessage: 'La orden de CVR ya está liquidada.' })
    expect(mocks.updateMany).not.toHaveBeenCalled()
  })

  it('rechaza pedidos cuyo cliente no representa a Carrocería', async () => {
    mocks.findFirst.mockResolvedValue({ ...bodyShopOrder, customer: { cvrWorkshopSlug: null } })
    await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: serviceOrderId, version: 3 }, mostrador))
      .rejects.toMatchObject({ statusCode: 422 })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('si CVR no responde, el pedido no cambia', async () => {
    mocks.findFirst.mockResolvedValue(bodyShopOrder)
    mocks.fetch.mockRejectedValueOnce(new Error('timeout'))
    await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: serviceOrderId, version: 3 }, mostrador))
      .rejects.toMatchObject({ statusCode: 502 })
    expect(mocks.updateMany).not.toHaveBeenCalled()
  })

  it('quitar el vínculo no consulta CVR; versión vieja responde 409', async () => {
    mocks.findFirst.mockResolvedValue({ ...bodyShopOrder, statusKey: 'borrador', cvrServiceOrderId: serviceOrderId })
    await updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: null, version: 3 }, admin)
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(mocks.updateMany.mock.calls[0]![0].data).toMatchObject({
      cvrServiceOrderId: null,
      cvrServiceOrderFolio: null,
      cvrVehicle: null,
      cvrVehicleUnit: null,
      cvrVehiclePlate: null,
      cvrCustomerName: null
    })
    await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: null, version: 2 }, admin))
      .rejects.toMatchObject({ statusCode: 409 })
  })

  it('pedido entregado: vendedor no vincula; admin cambia o quita; cancelado: nadie', async () => {
    mocks.findFirst.mockResolvedValue({ ...bodyShopOrder, statusKey: 'entregado' })
    await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: serviceOrderId, version: 3 }, { role: 'vendedor', email: 'vendedor@example.test' } as never))
      .rejects.toMatchObject({ statusCode: 403 })
    // Sin vínculo, mostrador vincula en un pedido entregado.
    mocks.fetch.mockResolvedValue(serviceOrder)
    await updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: serviceOrderId, version: 3 }, mostrador)
    mocks.findFirst.mockResolvedValue({ ...bodyShopOrder, statusKey: 'entregado', cvrServiceOrderId: serviceOrderId })
    mocks.fetch.mockResolvedValue({ ...serviceOrder, id: otherServiceOrderId })
    await updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: otherServiceOrderId, version: 3 }, admin)
    await updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: null, version: 3 }, admin)
    expect(mocks.updateMany).toHaveBeenCalledTimes(3)
    mocks.findFirst.mockResolvedValue({ ...bodyShopOrder, statusKey: 'cancelado' })
    await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: null, version: 3 }, admin))
      .rejects.toMatchObject({ statusCode: 422 })
  })

  it('con OT vinculada, cambiarla o quitarla es solo de admin, también en cotización', async () => {
    mocks.fetch.mockResolvedValue({ ...serviceOrder, id: otherServiceOrderId })
    for (const statusKey of ['borrador', 'confirmado', 'entregado']) {
      mocks.findFirst.mockResolvedValue({ ...bodyShopOrder, statusKey, cvrServiceOrderId: serviceOrderId })
      for (const role of ['mostrador', 'vendedor']) {
        for (const cvrServiceOrderId of [null, otherServiceOrderId]) {
          await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId, version: 3 }, { role, email: 'x' } as never))
            .rejects.toMatchObject({ statusCode: 403 })
        }
      }
    }
    expect(mocks.updateMany).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
    mocks.findFirst.mockResolvedValue({ ...bodyShopOrder, statusKey: 'borrador', cvrServiceOrderId: serviceOrderId })
    await updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: otherServiceOrderId, version: 3 }, admin)
    await updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: null, version: 3 }, admin)
    expect(mocks.updateMany).toHaveBeenCalledTimes(2)
  })

  it('sin vínculo, vendedor y mostrador vinculan una OT nueva', async () => {
    mocks.findFirst.mockResolvedValue({ ...bodyShopOrder, statusKey: 'borrador' })
    mocks.fetch.mockResolvedValue(serviceOrder)
    for (const role of ['mostrador', 'vendedor']) {
      await updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: serviceOrderId, version: 3 }, { role, email: 'x' } as never)
    }
    expect(mocks.updateMany).toHaveBeenCalledTimes(2)
  })

  it('repartidor, igualaciones y consulta no vinculan', async () => {
    for (const role of ['repartidor', 'igualaciones', 'consulta']) {
      await expect(updateOrderCvrServiceOrder('pedido', { cvrServiceOrderId: null, version: 3 }, { role, email: 'x' } as never))
        .rejects.toMatchObject({ statusCode: 403 })
    }
    expect(mocks.findFirst).not.toHaveBeenCalled()
  })
})

describe('pedido interno de Carrocería nuevo', () => {
  const customerId = '6a0f5f2c-1d3e-4b7a-9c8d-2e4f6a8b0c1d'
  const bodyShop = { isInternalOrderCustomer: true, cvrWorkshopSlug: 'carroceria' }
  const internal = { isInternalOrderCustomer: true, cvrWorkshopSlug: null }
  const regular = { isInternalOrderCustomer: false, cvrWorkshopSlug: null }
  const withOrder = { customerId, cvrServiceOrderId: serviceOrderId, statusKey: 'ingresado' }
  const withoutOrder = { customerId, statusKey: 'ingresado' }

  it('valida la orden en CVR y devuelve las columnas del vínculo', async () => {
    mocks.findCustomer.mockResolvedValue(bodyShop)
    mocks.fetch.mockResolvedValue(serviceOrder)
    const link = await resolveNewOrderCvrLink(withOrder, mostrador)
    expect(link).toMatchObject({
      cvrServiceOrderId: serviceOrderId,
      cvrServiceOrderFolio: 'CAR-0007',
      cvrLinkedByEmail: 'mostrador@example.test',
      cvrVehicle: 'Nissan Versa 2020',
      cvrVehicleUnit: 'Unidad 12',
      cvrVehiclePlate: null,
      cvrCustomerName: 'Cliente Demo'
    })
    expect(link?.cvrLinkedAt).toBeInstanceOf(Date)
  })

  it('solo admin y mostrador crean pedidos de Carrocería con orden', async () => {
    mocks.findCustomer.mockResolvedValue(bodyShop)
    mocks.fetch.mockResolvedValue(serviceOrder)
    await resolveNewOrderCvrLink(withOrder, { role: 'admin', email: 'admin@example.test' } as never)
    for (const role of ['vendedor', 'repartidor', 'igualaciones', 'consulta']) {
      await expect(resolveNewOrderCvrLink(withOrder, { role, email: 'x' } as never))
        .rejects.toMatchObject({ statusCode: 403 })
    }
  })

  it('un pedido de Carrocería sin orden se rechaza; la cotización no la necesita', async () => {
    mocks.findCustomer.mockResolvedValue(bodyShop)
    await expect(resolveNewOrderCvrLink(withoutOrder, mostrador)).rejects.toMatchObject({ statusCode: 422 })
    await expect(resolveNewOrderCvrLink({ customerId, statusKey: 'entregado' }, mostrador)).rejects.toMatchObject({ statusCode: 422 })
    expect(await resolveNewOrderCvrLink({ customerId, statusKey: 'borrador' }, mostrador)).toBeNull()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('solo admin y mostrador registran pedidos o cotizaciones de clientes internos', async () => {
    for (const flags of [bodyShop, internal]) {
      mocks.findCustomer.mockResolvedValue(flags)
      for (const role of ['vendedor', 'repartidor']) {
        await expect(resolveNewOrderCvrLink({ customerId, statusKey: 'borrador' }, { role, email: 'x' } as never))
          .rejects.toMatchObject({ statusCode: 403 })
      }
    }
    mocks.findCustomer.mockResolvedValue(internal)
    expect(await resolveNewOrderCvrLink(withoutOrder, mostrador)).toBeNull()
    expect(await resolveNewOrderCvrLink(withoutOrder, { role: 'admin', email: 'a' } as never)).toBeNull()
  })

  it('un cliente normal no cambia: cualquier rol de captura y sin orden', async () => {
    mocks.findCustomer.mockResolvedValue(regular)
    expect(await resolveNewOrderCvrLink(withoutOrder, { role: 'vendedor', email: 'v' } as never)).toBeNull()
    mocks.findCustomer.mockResolvedValue(null)
    expect(await resolveNewOrderCvrLink(withoutOrder, { role: 'repartidor', email: 'r' } as never)).toBeNull()
  })

  it('rechaza una orden para un cliente que no representa a Carrocería sin consultar CVR', async () => {
    mocks.findCustomer.mockResolvedValue(regular)
    await expect(resolveNewOrderCvrLink(withOrder, mostrador)).rejects.toMatchObject({ statusCode: 422 })
    mocks.findCustomer.mockResolvedValue(internal)
    await expect(resolveNewOrderCvrLink(withOrder, mostrador)).rejects.toMatchObject({ statusCode: 422 })
    mocks.findCustomer.mockResolvedValue(null)
    await expect(resolveNewOrderCvrLink(withOrder, mostrador)).rejects.toMatchObject({ statusCode: 422 })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('orden inexistente, cancelada, liquidada o CVR caído: error antes de crear el pedido', async () => {
    mocks.findCustomer.mockResolvedValue(bodyShop)
    mocks.fetch.mockRejectedValueOnce(fetchError(404))
    await expect(resolveNewOrderCvrLink(withOrder, mostrador)).rejects.toMatchObject({ statusCode: 422 })
    mocks.fetch.mockResolvedValueOnce({ ...serviceOrder, status: 'CANCELLED' })
    await expect(resolveNewOrderCvrLink(withOrder, mostrador)).rejects.toMatchObject({ statusCode: 422 })
    mocks.fetch.mockResolvedValueOnce({ ...serviceOrder, status: 'LIQUIDATED' })
    await expect(resolveNewOrderCvrLink(withOrder, mostrador))
      .rejects.toMatchObject({ statusCode: 422, statusMessage: 'La orden de CVR ya está liquidada.' })
    mocks.fetch.mockRejectedValueOnce(new Error('timeout'))
    await expect(resolveNewOrderCvrLink(withOrder, mostrador)).rejects.toMatchObject({ statusCode: 502 })
  })
})

describe('conservación del vínculo', () => {
  const source = readFileSync(new URL('../../server/utils/orders.ts', import.meta.url), 'utf8')

  it('crear, editar, convertir y cambiar estado no escriben las columnas del vínculo', () => {
    // Solo order-cvr-link.ts arma cvrServiceOrder*; createOrder recibe el vínculo ya validado
    // (resolveNewOrderCvrLink) y lo guarda tal cual. El resto de orders.ts solo lee las columnas
    // (`select: { cvrServiceOrderId: true }`).
    expect(source).not.toMatch(/cvrServiceOrderId\s*:(?!\s*true\b)/)
    expect(source).not.toMatch(/cvrLinked(At|ByEmail)\s*:/)
  })
})

describe('copia del trabajo del taller', () => {
  it('sin Unidad ni cliente guarda null, y recorta al tamaño de las columnas', () => {
    expect(cvrServiceOrderSnapshot({ ...serviceOrder, customerName: '  ', vehicle: { ...serviceOrder.vehicle, unitAlias: '  ' } }))
      .toEqual({ cvrVehicle: 'Nissan Versa 2020', cvrVehicleUnit: null, cvrVehiclePlate: null, cvrCustomerName: null })
    const long = cvrServiceOrderSnapshot({ ...serviceOrder, customerName: 'x'.repeat(300), vehicle: { ...serviceOrder.vehicle, model: 'm'.repeat(300) } })
    expect(long.cvrVehicle).toHaveLength(160)
    expect(long.cvrCustomerName).toHaveLength(200)
  })
})

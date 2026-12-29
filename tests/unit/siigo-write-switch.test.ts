import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'

// Rutas y funciones de los interruptores reales: solo cambia `useRuntimeConfig`.
const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  request: vi.fn(),
  order: vi.fn(),
  syncProducts: vi.fn(),
  transaction: vi.fn(),
  invoiceFind: vi.fn(),
  invoiceCreate: vi.fn(),
  invoiceClaim: vi.fn(),
  invoiceUpdate: vi.fn(),
  orderUpdate: vi.fn(),
  paymentFind: vi.fn(),
  paymentAggregate: vi.fn(),
  paymentReserve: vi.fn(),
  paymentUpdate: vi.fn(),
  event: vi.fn()
}))
vi.mock('#app/nuxt', async importOriginal => ({
  ...await importOriginal<object>(),
  useRuntimeConfig: () => ({ siigo: mocks.config })
}))
vi.mock('../../server/utils/auth', () => ({
  requireRole: async () => ({ role: 'admin', name: 'Admin', email: 'admin@example.com' })
}))
vi.mock('../../server/utils/orders', () => ({ getOrder: mocks.order }))
vi.mock('../../server/utils/siigo', () => ({ siigoRequest: mocks.request }))
vi.mock('../../server/utils/siigo-product-sync', () => ({ syncInvoiceProducts: mocks.syncProducts }))
vi.mock('../../server/utils/siigo-persistence', () => ({ siigoJson: (value: unknown) => value }))
vi.mock('../../server/utils/prisma', () => {
  const db = {
    salesOrder: { update: mocks.orderUpdate },
    salesOrderSiigoInvoice: {
      findUnique: mocks.invoiceFind, create: mocks.invoiceCreate,
      updateMany: mocks.invoiceClaim, update: mocks.invoiceUpdate
    },
    salesOrderPayment: {
      findFirst: mocks.paymentFind, aggregate: mocks.paymentAggregate,
      updateMany: mocks.paymentReserve, update: mocks.paymentUpdate
    },
    salesOrderEvent: { create: mocks.event }
  }
  mocks.transaction.mockImplementation(async (callback: (tx: unknown) => unknown) => callback(db))
  return { usePrisma: () => ({ ...db, $transaction: mocks.transaction }) }
})
vi.stubGlobal('eventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
vi.stubGlobal('getRouterParam', (event: Record<string, unknown>, key: string) => event[key])
const invoiceRoute = (await import('../../server/api/orders/[id]/siigo-invoice/index.post')).default
const receiptRoute = (await import('../../server/api/orders/[id]/payments/[paymentId]/siigo-receipt.post')).default

const invoiceId = '63f918c2-ca65-4edc-a7db-66bcdd5159fb'
const customerId = '6b6ceb28-b2eb-4b98-b3dd-26648a933c81'
const voucherId = '497f6eca-6276-4993-bfeb-53cbbbba6f08'
const rfc = 'MELM8305281H0'
const invoiceInput = {
  documentTypeId: 59625, sellerId: 35071, paymentTypeId: 5636, useCfdi: 'G03', paymentMethod: 'PPD',
  date: '2026-10-13', dueDate: '2026-10-13', confirmation: 'CREAR_BORRADOR_SIIGO'
}
const receiptInput = {
  invoiceId, documentTypeId: 7714, paymentTypeId: 5636, costCenterId: 235,
  cfdiCode: '03', paymentMethod: 'PPD', quote: 1, paymentDate: '2026-10-13'
}
const stampWrite = [`/v1/vouchers/${voucherId}/stamp`, { method: 'PUT', body: { mail_to: 'actual@cliente.com' } }]
const createWrite = ['/v1/vouchers', { method: 'POST', body: expect.objectContaining({ date: '2026-10-13' }) }]
const invoiceWrite = ['/v1/invoices', { method: 'POST', body: expect.objectContaining({ stamp: { send: false }, mail: { send: false } }) }]
let payment: Record<string, unknown>

const postInvoice = () => invoiceRoute({ id: 'order-1', body: invoiceInput } as unknown as Parameters<typeof invoiceRoute>[0])
const postReceipt = (body: object) => receiptRoute({
  id: 'order-1', paymentId: 'payment-1', body: { ...receiptInput, ...body }
} as unknown as Parameters<typeof receiptRoute>[0])
const createReceipt = () => postReceipt({ confirmation: 'CREAR_RECEPCION_SIIGO' })
const createAndStampReceipt = () => postReceipt({ stamp: true, confirmation: 'CREAR_Y_TIMBRAR_RECEPCION_SIIGO' })
const stampExistingReceipt = () => {
  // Recepción creada en Siigo cuyo timbrado falló antes.
  Object.assign(payment, {
    provider: 'siigo', externalStatus: 'failed', siigoVoucherId: voucherId, siigoVoucherName: 'RC-2-22', siigoInvoiceId: invoiceId
  })
  return postReceipt({ stamp: true, confirmation: 'TIMBRAR_RECEPCION_SIIGO' })
}
const receiptOperations = [
  { name: 'crear recepción', run: createReceipt, expected: [createWrite] },
  { name: 'crear y timbrar recepción', run: createAndStampReceipt, expected: [createWrite, stampWrite] },
  { name: 'timbrar recepción existente', run: stampExistingReceipt, expected: [stampWrite] }
]

/** Toda llamada a Siigo que no sea de lectura. */
const siigoWrites = () => mocks.request.mock.calls.filter(([, options]) => options?.method && options.method !== 'GET')

function expectNoSideEffects() {
  expect(mocks.request).not.toHaveBeenCalled()
  for (const write of [
    mocks.syncProducts, mocks.transaction, mocks.invoiceCreate, mocks.invoiceClaim, mocks.invoiceUpdate,
    mocks.orderUpdate, mocks.paymentReserve, mocks.paymentUpdate, mocks.event
  ]) expect(write).not.toHaveBeenCalled()
}

async function expectInvoiceBlocked() {
  await expect(postInvoice()).rejects.toMatchObject({
    statusCode: 503, statusMessage: expect.stringContaining('creación de facturas está deshabilitada')
  })
  expect(mocks.order).not.toHaveBeenCalled()
  expect(mocks.invoiceFind).not.toHaveBeenCalled()
  expectNoSideEffects()
}

async function expectReceiptBlocked(run: () => Promise<unknown>) {
  await expect(run()).rejects.toMatchObject({
    statusCode: 503, statusMessage: expect.stringContaining('recepciones de Siigo están deshabilitadas')
  })
  expectNoSideEffects()
}

function setSwitches(values: Record<string, unknown>) {
  mocks.config = values
}

afterEach(() => vi.useRealTimers())
beforeEach(() => {
  vi.setSystemTime(new Date('2026-10-13T18:00:00Z'))
  vi.clearAllMocks()
  setSwitches({})
  payment = {
    id: 'payment-1', orderId: 'order-1', requestId: '19ee1240-591d-4b72-87da-ee034838553c',
    provider: 'local', externalStatus: 'not_applicable', externalError: null,
    amount: 50, paymentMethod: 'transferencia', paymentDate: new Date('2026-10-13T00:00:00Z'),
    observations: null, reference: null, currencyCode: 'MXN',
    createdByName: 'Admin', createdByEmail: 'admin@example.com', createdAt: new Date(),
    siigoVoucherId: null, externalPayload: null
  }
  mocks.order.mockResolvedValue({
    folio: 1, observations: null, discountAmount: 0, total: 108, requiresInvoice: true, cvrWorkshop: null,
    status: { key: 'confirmado' }, customer: { id: customerId, rfc }, siigoReference: invoiceId,
    items: [{
      productId: 'product-1', code: 'P1', description: null, quantity: 1, unitPrice: 108, taxIncluded: true,
      discountAmount: 0, subtotal: 100, taxAmount: 8, total: 108
    }]
  })
  mocks.syncProducts.mockResolvedValue([
    { id: 'product-1', code: 'P1', name: 'Pintura', active: true, taxes: [{ id: 8, percentage: 8 }] }
  ])
  mocks.invoiceFind.mockResolvedValue(null)
  mocks.invoiceCreate.mockResolvedValue({})
  mocks.invoiceUpdate.mockImplementation(async ({ data }) => ({
    invoiceDate: new Date('2026-10-13T00:00:00Z'), createdByName: 'Admin', createdByEmail: 'admin@example.com',
    requestedAt: new Date(), ...data
  }))
  mocks.paymentFind.mockImplementation(async () => ({ ...payment }))
  mocks.paymentAggregate.mockResolvedValue({ _sum: { amount: 0 } })
  mocks.paymentReserve.mockImplementation(async ({ data }) => {
    Object.assign(payment, data)
    return { count: 1 }
  })
  mocks.paymentUpdate.mockImplementation(async ({ data }) => {
    Object.assign(payment, data)
    return { ...payment }
  })
  mocks.request.mockImplementation(async (path: string, options?: { method?: string }) => {
    const operation = `${options?.method ?? 'GET'} ${path}`
    const responses: Record<string, unknown> = {
      'POST /v1/invoices': { id: invoiceId, name: 'FV-1-68', total: 108 },
      'POST /v1/vouchers': { id: voucherId, name: 'RC-2-22' },
      [`PUT /v1/vouchers/${voucherId}/stamp`]: { status: 'sent' },
      [`GET /v1/customers/${customerId}`]: {
        id: customerId, name: ['Cliente'], active: true, rfc_id: rfc, contacts: [{ email: 'actual@cliente.com' }]
      },
      [`GET /v1/invoices/${invoiceId}`]: {
        id: invoiceId, name: 'FV-1-68', number: 68, date: '2026-10-13', total: 108, balance: 108,
        stamp: { status: 'Accepted', uuid: 'CE0EEAA3-C254-46C9-854D-29CE002802A9' },
        payment: { method: 'PPD', conditions: [{ value: 108 }] }, customer: { id: customerId, rfc_id: rfc, branch_office: 0 }
      },
      [`GET /v1/vouchers/${voucherId}`]: {
        id: voucherId, name: 'RC-2-22', number: 22, document: { id: 7714 }, date: '2026-10-13',
        customer: { id: customerId, rfc_id: rfc }, cost_center: 235,
        items: [{ due: { prefix: 'FV-1', consecutive: 68, quote: 1 }, value: 50 }],
        payments: [{ method: 'PPD', cfdi: { code: '03' }, conditions: [{ id: 5636, value: 50 }] }],
        stamp: { status: 'Draft' }
      },
      'GET /v1/document-types': [
        { id: 59625, code: '1', name: 'Factura', active: true, automatic_number: true, discount_type: 'Percentage' },
        { id: 7714, code: '2', name: 'Recepción', active: true, automatic_number: true }
      ],
      'GET /v1/users': [{ id: 35071, first_name: 'Ana', active: true }],
      'GET /v1/payment-types': [{ id: 5636, name: 'Transferencia', active: true }],
      'GET /v1/cost-centers': [{ id: 235, name: 'Matriz', active: true }],
      'GET /v1/warehouses': []
    }
    if (!(operation in responses)) throw new Error(`Solicitud inesperada: ${operation}`)
    return responses[operation]
  })
})

describe('interruptor apagado', () => {
  beforeEach(() => setSwitches({ invoiceWritesEnabled: false, fiscalWritesEnabled: false }))

  it('factura: responde 503 sin leer el pedido, reservar ni llamar a Siigo', async () => {
    await expectInvoiceBlocked()
  })

  it.each(receiptOperations)('$name: responde 503 sin reservar, actualizar el pago, registrar historial ni llamar a Siigo', async ({ run }) => {
    await expectReceiptBlocked(run)
  })
})

describe('interruptor encendido', () => {
  it('factura: reserva y envía un solo POST con timbrado y correo desactivados', async () => {
    setSwitches({ invoiceWritesEnabled: true, fiscalWritesEnabled: false })
    expect(await postInvoice()).toMatchObject({ status: 'created', siigoInvoiceId: invoiceId })
    expect(siigoWrites()).toEqual([invoiceWrite])
    expect(mocks.invoiceCreate).toHaveBeenCalledOnce()
  })

  it.each(receiptOperations)('$name: reserva el pago y envía solo su escritura', async ({ run, expected }) => {
    setSwitches({ invoiceWritesEnabled: false, fiscalWritesEnabled: true })
    expect(await run()).toMatchObject({ externalStatus: 'synced', siigo: { voucherId } })
    expect(siigoWrites()).toEqual(expected)
    expect(mocks.paymentReserve).toHaveBeenCalledOnce()
    expect(mocks.event).toHaveBeenCalledOnce()
  })
})

describe('valor del interruptor', () => {
  it.each([
    ['ausente', {}],
    ['null', { value: null }],
    ['false', { value: false }],
    ['\'false\'', { value: 'false' }],
    ['\'1\'', { value: '1' }],
    ['\'TRUE\'', { value: 'TRUE' }]
  ])('%s bloquea factura y recepción', async (_label, setting) => {
    const configured = 'value' in setting
    setSwitches(configured ? { invoiceWritesEnabled: setting.value } : {})
    await expectInvoiceBlocked()
    setSwitches(configured ? { fiscalWritesEnabled: setting.value } : {})
    await expectReceiptBlocked(createReceipt)
    await expectReceiptBlocked(stampExistingReceipt)
  })

  it.each([['true', true], ['\'true\'', 'true']])('%s permite factura y recepción', async (_label, value) => {
    setSwitches({ invoiceWritesEnabled: value })
    await postInvoice()
    expect(siigoWrites()).toEqual([invoiceWrite])
    mocks.request.mockClear()
    setSwitches({ fiscalWritesEnabled: value })
    await createReceipt()
    expect(siigoWrites()).toEqual([createWrite])
  })
})

describe('interruptor cruzado', () => {
  it('el de recepciones no habilita la factura', async () => {
    setSwitches({ invoiceWritesEnabled: false, fiscalWritesEnabled: true })
    await expectInvoiceBlocked()
  })

  it.each(receiptOperations)('el de facturas no habilita $name', async ({ run }) => {
    setSwitches({ invoiceWritesEnabled: true, fiscalWritesEnabled: false })
    await expectReceiptBlocked(run)
  })
})

import { describe, expect, it } from 'vitest'
import Decimal from 'decimal.js'
import { orderLineAmounts, orderAmounts } from '../../shared/utils/orderAmounts'
import type { CreateOrderSiigoInvoiceInput } from '../../app/types/siigo-invoices'
import {
  assertInvoiceReferences,
  assertHistoricalInvoiceMatchesOrder,
  assignHistoricalSiigoInvoiceSchema,
  buildSiigoInvoiceDraftPayload,
  createOrderSiigoInvoiceSchema,
  isSiigoInvoiceWriteEnabled,
  isUsableFiscalRfc,
  missingInvoiceCustomerFields,
  normalizeCreatedInvoice,
  normalizeInvoiceDocumentTypes,
  normalizeHistoricalInvoiceDetail,
  normalizeHistoricalInvoiceOptions,
  normalizeInvoiceProduct,
  normalizeSiigoSellers
} from '../../server/utils/siigo-invoices'

const input: CreateOrderSiigoInvoiceInput = {
  documentTypeId: 59625,
  sellerId: 35071,
  paymentTypeId: 5636,
  useCfdi: 'G03',
  paymentMethod: 'PPD',
  date: '2026-07-28',
  dueDate: '2026-07-28',
  confirmation: 'CREAR_BORRADOR_SIIGO'
}

const documentType = {
  id: 59625,
  code: '1',
  name: 'Factura',
  active: true,
  automatic_number: true,
  cost_center: false,
  cost_center_mandatory: false,
  cost_center_default: null,
  discount_type: 'Percentage' as const
}

// Recalculate from the serialized API values, independently of the order
// amount helper, so a correct payment alone cannot hide incorrect item totals.
function payloadTotal(payload: ReturnType<typeof buildSiigoInvoiceDraftPayload>, rate: number, discountType = 'Percentage') {
  return payload.items.reduce((sum, item) => {
    const subtotal = new Decimal(item.price).mul(item.quantity)
    const discount = discountType === 'Value'
      ? new Decimal(item.discount ?? 0)
      : subtotal.mul(item.discount ?? 0).div(100)
    const base = subtotal.minus(discount)
    return sum.plus(base.toDecimalPlaces(2, Decimal.ROUND_HALF_UP)).plus(base.mul(rate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP))
  }, new Decimal(0)).toNumber()
}

describe('Siigo invoice drafts', () => {
  it('factura PED-001175 por 1341.63 conservando el medio centavo de la partida fraccionada', () => {
    const rows = [
      ['218SM', 1, 615], ['31370', 2, 50], ['31371', 2, 50],
      ['2322S', 0.25, 1226.50], ['34490', 2, 50], ['34492', 2, 60]
    ] as const
    const items = rows.map(([code, quantity, unitPrice]) => {
      const amounts = orderLineAmounts(quantity, unitPrice, 8, true)
      return {
        code, quantity, unitPrice, taxIncluded: true, description: null, discountAmount: 0,
        subtotal: amounts.subtotal.toNumber(), taxAmount: amounts.taxAmount.toNumber(), total: amounts.total.toNumber()
      }
    })
    const products = new Map(items.map(line => [line.code, {
      id: line.code, code: line.code, name: line.code, active: true, taxes: [{ id: 8, percentage: 8 }]
    }]))
    const payload = buildSiigoInvoiceDraftPayload({
      input, customerRfc: 'MELM8305281H0', products, documentType, costCenterId: null,
      order: { folio: 1175, observations: null, discountAmount: 0, total: 1341.63, items }
    })
    expect(payloadTotal(payload, 8)).toBe(1341.63)
    expect(payload.payment.conditions[0]!.value).toBe(1341.63)
    expect(payloadTotal({ ...payload, items: [payload.items[3]!] }, 8)).toBe(306.63)
  })

  it('factura PED-001219 por 3970.00 sin acumular los diez centavos del redondeo unitario', () => {
    const rows = [
      ['THINNER-GL', 1, 195, 180.56, 14.44, 195],
      ['REDUCTOR-GL', 1, 350, 324.07, 25.93, 350],
      ['KIT-IW500-4L', 1, 2200, 2037.04, 162.96, 2200],
      ['34492', 5, 60, 277.78, 22.22, 300],
      ['31483', 5, 45, 208.33, 16.67, 225],
      ['31373', 5, 45, 208.33, 16.67, 225],
      ['31371', 5, 50, 231.48, 18.52, 250],
      ['31481', 5, 45, 208.33, 16.67, 225]
    ] as const
    const items = rows.map(([code, quantity, unitPrice, subtotal, taxAmount, total]) => ({
      code, quantity, unitPrice, subtotal, taxAmount, total,
      description: null, discountAmount: 0, taxIncluded: true
    }))
    const products = new Map(items.map(line => [line.code, {
      id: line.code, code: line.code, name: line.code, active: true,
      taxes: [{ id: 8, percentage: 8 }]
    }]))
    const payload = buildSiigoInvoiceDraftPayload({
      input, customerRfc: 'MELM8305281H0', products, documentType, costCenterId: null,
      order: { folio: 1219, observations: null, discountAmount: 0, total: 3970, items }
    })

    expect(payload.items).toHaveLength(8)
    expect(payload.items[4]).toMatchObject({ quantity: 5, price: 41.666667 })
    expect(payloadTotal(payload, 8)).toBe(3970)
    expect(payload.payment.conditions[0]!.value).toBe(3970)
    expect(payload.stamp.send).toBe(false)
    expect(payload.mail.send).toBe(false)
  })
  it('factura el compuesto como una partida propia sin bodega ni desglose de componentes', () => {
    const product = { id: 'kit', code: 'KIT-1', name: 'Kit', type: 'Product', stock_control: false,
      internal: { composition: { kind: 'composite' as const, version: 1, components: [{ productId: 'base', quantity: '0.25' }] } } }
    const payload = buildSiigoInvoiceDraftPayload({
      input: { ...input, warehouseId: 439 }, customerRfc: 'MELM8305281H0', products: new Map([['KIT-1', product]]), documentType, costCenterId: null,
      order: { folio: 1, observations: null, discountAmount: 0, total: 300,
        items: [{ code: 'KIT-1', description: 'Kit a precio propio', quantity: 2, unitPrice: 150, subtotal: 300, discountAmount: 0, taxAmount: 0, total: 300 }] }
    })
    expect(payload.items).toEqual([{ code: 'KIT-1', description: 'Kit a precio propio', quantity: 2, price: 150 }])
    expect(payload.payment.conditions[0]!.value).toBe(300)
    expect(normalizeInvoiceProduct({ id: 'legacy', code: 'OLD', name: 'Histórico', stock_control: true }).stock_control).toBe(true)
  })
  // Los pedidos históricos conservan sus importes; no recalcularlos al facturar.
  it.each([
    [8, 277.77, 22.22, 299.99],
    [16, 258.63, 41.38, 300.01]
  ])('conserva los totales históricos con base unitaria redondeada (IVA %s)', (rate, subtotal, taxAmount, total) => {
    const product = normalizeInvoiceProduct({ id: 'product', code: 'P1', name: 'Pintura', taxes: [{ id: 1, percentage: rate }] })
    const payload = buildSiigoInvoiceDraftPayload({
      input, customerRfc: 'MELM8305281H0', products: new Map([['P1', product]]), documentType, costCenterId: null,
      order: { folio: 1, observations: null, discountAmount: 0, total,
        items: [{ code: 'P1', description: null, quantity: 3, unitPrice: 100, subtotal, discountAmount: 0, taxAmount, total }] }
    })
    expect(payload.items[0]!.price).toBe(Number((subtotal / 3).toFixed(6)))
    expect(payload.payment.conditions[0]!.value).toBe(total)
  })

  it.each([[8, 3, 100], [16, 3, 100], [8, 20, 1940], [8, 5, 45], [16, 5, 45], [0, 5, 45], [8, 0.25, 100],
    [8, 0.25, 1226.50], [16, 0.25, 1226.50], [0, 0.25, 1226.50], [8, 0.33, 45.50], [16, 0.15, 45.50]])(
    'conserva el importe pactado sin redondear antes de multiplicar (IVA %s, cantidad %s)', (rate, quantity, unitPrice) => {
      const amounts = orderLineAmounts(quantity, unitPrice, rate, true)
      const product = normalizeInvoiceProduct({ id: 'product', code: 'P1', name: 'Pintura', taxes: [{ id: 1, percentage: rate }] })
      const payload = buildSiigoInvoiceDraftPayload({
        input, customerRfc: 'MELM8305281H0', products: new Map([['P1', product]]), documentType, costCenterId: null,
        order: { folio: 1, observations: null, discountAmount: 0, total: amounts.total.toNumber(),
          items: [{ code: 'P1', description: null, quantity, unitPrice, taxIncluded: true,
            subtotal: amounts.subtotal.toNumber(), discountAmount: 0,
            taxAmount: amounts.taxAmount.toNumber(), total: amounts.total.toNumber() }] }
      })
      expect(payload.payment.conditions[0]!.value).toBe(amounts.total.toNumber())
      expect(payload.items[0]!.price).toBe(new Decimal(unitPrice).mul(quantity).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        .div(quantity).div(new Decimal(rate).div(100).plus(1)).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber())
      expect(payloadTotal(payload, rate)).toBe(amounts.total.toNumber())
    }
  )

  it.each(['Percentage', 'Value'] as const)('conserva descuentos de partidas y globales en comprobantes %s', (discountType) => {
    const amounts = orderLineAmounts(2, 100, 16, false, 'porcentaje', 10)
    const totals = orderAmounts([amounts], 'porcentaje', 5)
    const product = normalizeInvoiceProduct({ id: 'product', code: 'P1', name: 'Pintura', taxes: [{ id: 1, percentage: 16 }] })
    const payload = buildSiigoInvoiceDraftPayload({
      input, customerRfc: 'MELM8305281H0', products: new Map([['P1', product]]),
      documentType: { ...documentType, discount_type: discountType }, costCenterId: null,
      order: { folio: 1, observations: null, discountAmount: totals.discountAmount.toNumber(), total: totals.total.toNumber(),
        items: [{ code: 'P1', description: null, quantity: 2, unitPrice: 100,
          subtotal: 200, discountAmount: 20, taxAmount: 28.8, total: 208.8 }] }
    })
    expect(payload.items[0]!.discount).toBe(discountType === 'Percentage' ? 14.5 : 29)
    expect(payload.payment.conditions[0]!.value).toBe(198.36)
    expect(payloadTotal(payload, 16, discountType)).toBe(198.36)
  })

  it.each(['Percentage', 'Value'] as const)('conserva descuentos con IVA incluido y precio periódico (%s)', (discountType) => {
    const amounts = orderLineAmounts(5, 45, 8, true, 'porcentaje', 10)
    const product = normalizeInvoiceProduct({ id: 'p', code: 'P1', name: 'Pintura', taxes: [{ id: 8, percentage: 8 }] })
    const payload = buildSiigoInvoiceDraftPayload({
      input, customerRfc: 'MELM8305281H0', products: new Map([['P1', product]]),
      documentType: { ...documentType, discount_type: discountType }, costCenterId: null,
      order: { folio: 1, observations: null, discountAmount: 0, total: 202.5,
        items: [{ code: 'P1', description: null, quantity: 5, unitPrice: 45, taxIncluded: true,
          subtotal: amounts.subtotal.toNumber(), discountAmount: amounts.discountAmount.toNumber(),
          taxAmount: amounts.taxAmount.toNumber(), total: amounts.total.toNumber() }] }
    })
    expect(payloadTotal(payload, 8, discountType)).toBe(202.5)
    expect(payload.payment.conditions[0]!.value).toBe(202.5)
  })

  it.each([99.9, 99.99, 100.01])('rechaza un total distinto de %s sin ampliar la tolerancia', (total) => {
    const product = normalizeInvoiceProduct({ id: 'p', code: 'P1', name: 'Pintura', taxes: [] })
    expect(() => buildSiigoInvoiceDraftPayload({
      input, customerRfc: 'MELM8305281H0', products: new Map([['P1', product]]), documentType, costCenterId: null,
      order: { folio: 1, observations: null, discountAmount: 0, total,
        items: [{ code: 'P1', description: null, quantity: 1, unitPrice: 100, taxIncluded: false,
          subtotal: 100, discountAmount: 0, taxAmount: 0, total: 100 }] }
    })).toThrow('no coincide')
  })

  it('detecta cambios de impuestos antes de crear una factura externa', () => {
    const product = normalizeInvoiceProduct({ id: 'product', code: 'P1', name: 'Pintura', taxes: [{ id: 1, percentage: 16 }] })
    expect(() => buildSiigoInvoiceDraftPayload({
      input, customerRfc: 'MELM8305281H0', products: new Map([['P1', product]]), documentType, costCenterId: null,
      order: { folio: 1, observations: null, discountAmount: 0, total: 108,
        items: [{ code: 'P1', description: null, quantity: 1, unitPrice: 100, subtotal: 100, discountAmount: 0, taxAmount: 8, total: 108 }] }
    })).toThrow('no coincide')
  })
  it.each([undefined, null, ''])('rechaza un impuesto sin porcentaje (%j) aunque el total coincida con IVA 0', (percentage) => {
    const product = normalizeInvoiceProduct({ id: 'product', code: 'P1', name: 'Pintura', taxes: [{ id: 1, percentage }] })
    let error: unknown
    try {
      buildSiigoInvoiceDraftPayload({
        input, customerRfc: 'MELM8305281H0', products: new Map([['P1', product]]), documentType, costCenterId: null,
        order: { folio: 1, observations: null, discountAmount: 0, total: 100,
          items: [{ code: 'P1', description: null, quantity: 1, unitPrice: 100, subtotal: 100, discountAmount: 0, taxAmount: 0, total: 100 }] }
      })
    } catch (cause) {
      error = cause
    }
    expect(error).toMatchObject({
      statusCode: 422,
      statusMessage: 'El producto P1 tiene un impuesto sin porcentaje. Actualiza el producto desde Siigo antes de facturar.'
    })
  })
  it('lista únicamente facturas históricas timbradas del mismo cliente y total', () => {
    const accepted = {
      id: '63f918c2-ca65-4edc-a7db-66bcdd5159fb',
      name: 'FV-A-253',
      date: '2026-08-18',
      total: 110,
      customer: { id: '6b6ceb28-b2eb-4b98-b3dd-26648a933c81', rfc_id: 'VAGR8902073DA' },
      stamp: { status: 'Accepted' }
    }
    expect(normalizeHistoricalInvoiceOptions({
      results: [
        accepted,
        { ...accepted, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', stamp: { status: 'Draft' } },
        { ...accepted, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', total: 120 },
        {
          ...accepted,
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          customer: { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', rfc_id: 'OTRO010101AA1' }
        }
      ]
    }, {
      customerId: '6b6ceb28-b2eb-4b98-b3dd-26648a933c81',
      customerRfc: 'VAGR8902073DA',
      orderTotal: 110.01
    })).toEqual([expect.objectContaining({ id: accepted.id, stampStatus: 'Accepted' })])
  })

  it('revalida el detalle antes de asociar una factura histórica', () => {
    const raw = {
      id: '63f918c2-ca65-4edc-a7db-66bcdd5159fb',
      document: { id: 59625 },
      number: 253,
      name: 'FV-A-253',
      date: '2026-08-18',
      customer: { id: '6b6ceb28-b2eb-4b98-b3dd-26648a933c81', rfc_id: 'VAGR8902073DA' },
      cost_center: 25,
      seller: 788,
      use: { code: 'G03' },
      total: 110,
      stamp: { status: 'Accepted' },
      items: [{ warehouse: { id: 439 } }],
      payment: {
        method: 'PPD',
        conditions: [{ id: 3564, value: 110, due_date: '2026-08-18' }]
      }
    }
    const invoice = normalizeHistoricalInvoiceDetail(raw)
    expect(invoice).toMatchObject({
      id: raw.id,
      documentTypeId: 59625,
      sellerId: 788,
      paymentTypeId: 3564,
      warehouseId: 439,
      stampStatus: 'Accepted'
    })
    expect(() => assertHistoricalInvoiceMatchesOrder(invoice, {
      customerId: raw.customer.id,
      customerRfc: raw.customer.rfc_id,
      total: 110.01
    })).not.toThrow()
    expect(() => assertHistoricalInvoiceMatchesOrder(
      { ...invoice, stampStatus: 'Draft' },
      { customerId: raw.customer.id, customerRfc: raw.customer.rfc_id, total: 110 }
    )).toThrow('Solo puedes asignar una factura timbrada')
  })

  it('exige confirmación explícita para la asociación histórica', () => {
    expect(assignHistoricalSiigoInvoiceSchema.safeParse({
      version: 1,
      invoiceId: '63f918c2-ca65-4edc-a7db-66bcdd5159fb',
      confirmation: 'ASIGNAR_FACTURA_HISTORICA'
    }).success).toBe(true)
    expect(assignHistoricalSiigoInvoiceSchema.safeParse({
      version: 1,
      invoiceId: '63f918c2-ca65-4edc-a7db-66bcdd5159fb'
    }).success).toBe(false)
  })

  it('enables invoice writes only for an explicit true setting', () => {
    expect(isSiigoInvoiceWriteEnabled(true)).toBe(true)
    expect(isSiigoInvoiceWriteEnabled('true')).toBe(true)
    expect(isSiigoInvoiceWriteEnabled(false)).toBe(false)
    expect(isSiigoInvoiceWriteEnabled('false')).toBe(false)
    expect(isSiigoInvoiceWriteEnabled(undefined)).toBe(false)
  })

  it('requires explicit confirmation and valid dates', () => {
    expect(createOrderSiigoInvoiceSchema.safeParse(input).success).toBe(true)
    expect(createOrderSiigoInvoiceSchema.safeParse({
      ...input,
      paymentMethod: 'PUE'
    }).success).toBe(false)
    expect(createOrderSiigoInvoiceSchema.safeParse({
      ...input,
      confirmation: undefined
    }).success).toBe(false)
  })

  it('rejects missing and generic RFCs', () => {
    expect(isUsableFiscalRfc(null)).toBe(false)
    expect(isUsableFiscalRfc('XAXX010101000')).toBe(false)
    expect(isUsableFiscalRfc('XEXX010101000')).toBe(false)
    expect(isUsableFiscalRfc('MELM8305281H0')).toBe(true)
  })

  it('requires only an active customer with a usable RFC before invoicing', () => {
    const completeCustomer = {
      id: '6b6ceb28-b2eb-4b98-b3dd-26648a933c81',
      name: ['Rafael', 'Valenzuela'],
      person_type: 'Physical',
      rfc_id: 'VAGR8902073DA',
      fiscal_regime: '612',
      active: true,
      address: {
        street: 'Calle 5',
        postal_code: '22000',
        city: { country_code: 'Mx', state_code: '2', city_code: '4' }
      }
    }

    expect(missingInvoiceCustomerFields(completeCustomer)).toEqual([])
    expect(missingInvoiceCustomerFields({
      ...completeCustomer,
      active: false,
      fiscal_regime: undefined,
      address: undefined
    })).toEqual(['cliente activo'])
    expect(missingInvoiceCustomerFields({
      ...completeCustomer,
      rfc_id: 'XAXX010101000',
      fiscal_regime: undefined,
      address: undefined
    })).toEqual(['RFC fiscal válido'])
  })

  it('normalizes tenant catalogs without trusting malformed entries', () => {
    expect(normalizeInvoiceDocumentTypes({
      results: [
        documentType,
        { id: 'bad', code: '', name: 'Incompleto' }
      ]
    })).toMatchObject([documentType])
    expect(normalizeSiigoSellers([
      {
        id: 35071,
        first_name: 'Ana',
        last_name: 'Pérez',
        email: 'ana@example.com',
        active: true
      }
    ])).toEqual([{
      id: 35071,
      name: 'Ana Pérez',
      email: 'ana@example.com',
      active: true
    }])
  })

  it('validates all tenant-dependent references', () => {
    expect(assertInvoiceReferences({
      input,
      documentTypes: [documentType],
      sellers: [{ id: 35071, name: 'Ana Pérez', email: null, active: true }],
      paymentTypes: [{ id: 5636, name: 'Contado', active: true }],
      costCenters: [],
      warehouses: []
    })).toMatchObject({ documentType, costCenterId: null })
  })

  it('builds an un-stamped and unsent invoice payload', () => {
    const product = normalizeInvoiceProduct({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      code: 'PINT-01',
      name: 'Pintura blanca',
      active: true,
      taxes: [{ id: 123, name: 'IVA 16%', percentage: 16, type: 'IVA' }]
    })
    const payload = buildSiigoInvoiceDraftPayload({
      input,
      order: {
        folio: 42,
        observations: 'Entregar por la tarde',
        discountAmount: 0,
        total: 232,
        items: [{
          code: 'PINT-01',
          description: 'Pintura blanca',
          quantity: 2,
          unitPrice: 100,
          discountAmount: 0,
          subtotal: 200,
          taxAmount: 32,
          total: 232
        }]
      },
      customerRfc: 'MELM8305281H0',
      customerBranchOffice: 3,
      products: new Map([[product.code, product]]),
      documentType,
      costCenterId: null
    })

    expect(payload).toMatchObject({
      document: { id: 59625 },
      customer: { rfc_id: 'MELM8305281H0', branch_office: 3 },
      seller: 35071,
      use: 'G03',
      stamp: { send: false },
      mail: { send: false },
      items: [{
        code: 'PINT-01',
        quantity: 2,
        price: 100,
        taxes: [{ id: 123 }]
      }],
      payment: {
        method: 'PPD',
        conditions: [{
          id: 5636,
          value: 232,
          due_date: '2026-07-28'
        }]
      }
    })
    expect(Array.isArray(payload.payment.conditions)).toBe(true)
  })

  it('sends the pre-tax base when the displayed product price includes tax', () => {
    const product = normalizeInvoiceProduct({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      code: 'YU700-19L',
      name: 'Producto con IVA incluido',
      active: true,
      tax_included: true,
      taxes: [{ id: 8, name: 'IVA 8%', percentage: 8, type: 'IVA' }]
    })
    const payload = buildSiigoInvoiceDraftPayload({
      input,
      order: {
        folio: 12,
        observations: null,
        discountAmount: 0,
        total: 1780,
        items: [{
          code: 'YU700-19L',
          description: null,
          quantity: 1,
          unitPrice: 1780,
          discountAmount: 0,
          subtotal: 1648.15,
          taxAmount: 131.85,
          total: 1780
        }]
      },
      customerRfc: 'MELM8305281H0',
      products: new Map([[product.code, product]]),
      documentType,
      costCenterId: null
    })

    expect(payload.items[0]).toMatchObject({
      code: 'YU700-19L',
      quantity: 1,
      price: 1648.15,
      taxes: [{ id: 8 }]
    })
    expect(payload.payment.conditions).toEqual([{
      id: 5636,
      value: 1780,
      due_date: '2026-07-28'
    }])
  })

  it('accepts the minimal current create response and rejects invalid ids', () => {
    expect(normalizeCreatedInvoice({
      id: '63f918c2-ca65-4edc-a7db-66bcdd5159fb',
      total: 232
    })).toMatchObject({
      id: '63f918c2-ca65-4edc-a7db-66bcdd5159fb',
      name: null,
      total: 232
    })
    expect(() => normalizeCreatedInvoice({ id: 'not-a-uuid' })).toThrow()
  })
})

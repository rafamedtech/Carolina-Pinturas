import { describe, expect, it } from 'vitest'
import { buildOrderTimeline, diffOrderSnapshots, EVENT_CATEGORY, ORDER_EVENT_TYPES, orderEventData } from '../../server/utils/order-events'
import type { OrderSnapshot, OrderTimelineSources } from '../../server/utils/order-events'

const baseSnapshot: OrderSnapshot = {
  customerName: 'Cliente Demo',
  orderDate: new Date('2026-12-01T00:00:00.000Z'),
  promisedDate: null,
  observations: null,
  requiresInvoice: false,
  tags: ['Urgente'],
  paymentMethod: 'Efectivo',
  repartidorName: 'Juan',
  warehouseName: 'Matriz',
  discountType: 'porcentaje',
  discountValue: '0',
  total: '232',
  lines: [
    { productId: 'p1', name: 'Esmalte', quantity: '2', unitPrice: '100', discountType: 'porcentaje', discountValue: '0', observations: null },
    { productId: 'p2', name: 'Thinner', quantity: '1', unitPrice: '50', discountType: 'porcentaje', discountValue: '0', observations: null }
  ]
}

describe('diferencias al editar un pedido', () => {
  it('no registra cambios si el pedido quedó igual', () => {
    expect(diffOrderSnapshots(baseSnapshot, structuredClone(baseSnapshot))).toEqual([])
  })

  it('describe campos, partidas agregadas, eliminadas y modificadas', () => {
    const after: OrderSnapshot = {
      ...baseSnapshot,
      promisedDate: '2026-12-05',
      observations: 'Entregar en la tarde',
      requiresInvoice: true,
      tags: ['Urgente', 'Mayoreo'],
      repartidorName: 'Pedro',
      warehouseName: 'Sucursal',
      discountValue: '10',
      total: '300',
      lines: [
        { ...baseSnapshot.lines[0]!, quantity: '3', unitPrice: '90', observations: 'Mate' },
        { productId: 'p3', name: 'Brocha', quantity: '4', unitPrice: '20', discountType: 'porcentaje', discountValue: '0', observations: null }
      ]
    }
    expect(diffOrderSnapshots(baseSnapshot, after)).toEqual([
      { label: 'Fecha prometida', before: null, after: '05/12/2026' },
      { label: 'Observaciones', before: null, after: 'Entregar en la tarde' },
      { label: 'Requiere factura', before: 'No', after: 'Sí' },
      { label: 'Etiquetas', before: 'Urgente', after: 'Mayoreo, Urgente' },
      { label: 'Repartidor', before: 'Juan', after: 'Pedro' },
      { label: 'Almacén', before: 'Matriz', after: 'Sucursal' },
      { label: 'Descuento', before: 'Sin descuento', after: '10 %' },
      { label: 'Esmalte · cantidad', before: '2', after: '3' },
      { label: 'Esmalte · precio', before: '$100.00', after: '$90.00' },
      { label: 'Esmalte · observaciones', before: null, after: 'Mate' },
      { label: 'Partida agregada', before: null, after: 'Brocha × 4' },
      { label: 'Partida eliminada', before: 'Thinner × 1', after: null },
      { label: 'Total', before: '$232.00', after: '$300.00' }
    ])
  })
})

describe('datos del evento', () => {
  it('guarda cambios y nota solo cuando existen', () => {
    const user = { name: 'Admin', email: 'admin@example.com', role: 'admin' as const }
    expect(orderEventData('o1', user, { type: 'remision', summary: 'Remisión actualizada' }).details).toEqual({})
    expect(orderEventData('o1', user, {
      type: 'remision',
      summary: 'Remisión actualizada',
      note: '  nota  ',
      changes: [{ label: 'Remisión', before: null, after: 'R-1' }]
    })).toMatchObject({
      orderId: 'o1',
      type: 'remision',
      details: { note: 'nota', changes: [{ label: 'Remisión', before: null, after: 'R-1' }] },
      actorName: 'Admin',
      actorEmail: 'admin@example.com',
      actorRole: 'admin'
    })
  })
})

const at = (minute: number) => new Date(Date.UTC(2026, 11, 10, 18, minute))
const person = { changedByName: 'Ana', changedByEmail: 'ana@example.com', changedByRole: 'mostrador' }

function sources(overrides: Partial<OrderTimelineSources> = {}): OrderTimelineSources {
  return {
    statusHistory: [
      { id: 1n, fromStatusKey: null, toStatusKey: 'ingresado', note: 'Pedido creado.', changedAt: at(0), fromStatus: null, toStatus: { label: 'Ingresado' }, ...person },
      { id: 2n, fromStatusKey: null, toStatusKey: 'ingresado', note: 'Pedido actualizado.', changedAt: at(5), fromStatus: null, toStatus: { label: 'Ingresado' }, ...person },
      { id: 3n, fromStatusKey: 'ingresado', toStatusKey: 'surtido', note: 'Listo', changedAt: at(30), fromStatus: { label: 'Ingresado' }, toStatus: { label: 'Surtido' }, ...person }
    ],
    items: [{
      name: 'Esmalte',
      priceHistory: [
        // Precio distinto al de lista capturado en el alta.
        { id: 10n, previousPrice: '100', newPrice: '90', note: null, changedAt: at(0), ...person },
        { id: 11n, previousPrice: '90', newPrice: '80', note: 'Cliente frecuente', changedAt: at(10), ...person }
      ]
    }],
    events: [{
      id: 20n,
      type: 'remision',
      summary: 'Remisión actualizada',
      details: { changes: [{ label: 'Remisión', before: null, after: 'R-9' }] },
      actorName: 'Ana',
      actorEmail: 'ana@example.com',
      actorRole: 'mostrador',
      createdAt: at(20)
    }],
    payments: [{
      id: 'pay-1',
      amount: '500',
      currencyCode: 'MXN',
      paymentMethod: 'cash',
      paymentDate: new Date('2026-12-10T00:00:00.000Z'),
      reference: null,
      receiptId: null,
      createdByName: 'Ana',
      createdByEmail: 'ana@example.com',
      createdByRole: 'mostrador',
      createdAt: at(40),
      voidedAt: at(45),
      voidedByEmail: 'admin@example.com',
      voidReason: 'Capturado dos veces'
    }],
    siigoInvoice: null,
    creditAudits: [{
      id: 'audit-1',
      action: 'create',
      actorEmail: 'admin@example.com',
      actorRole: 'admin',
      createdAt: at(50),
      snapshot: { issueDate: '2026-12-10T00:00:00.000Z', dueDate: '2027-01-09T00:00:00.000Z' },
      changes: null
    }],
    ...overrides
  }
}

describe('línea de tiempo del pedido', () => {
  it('une estados, ediciones, precios, eventos, pagos y crédito en orden', () => {
    const timeline = buildOrderTimeline(sources(), 'admin')
    expect(timeline.map(entry => [entry.category, entry.title])).toEqual([
      ['estado', 'Pedido creado · Ingresado'],
      ['partida', 'Precio modificado · Esmalte'],
      ['pedido', 'Pedido actualizado'],
      ['partida', 'Precio modificado · Esmalte'],
      ['logistica', 'Remisión actualizada'],
      ['estado', 'Ingresado → Surtido'],
      ['pago', 'Pago registrado · $500.00'],
      ['pago', 'Pago anulado · $500.00'],
      ['credito', 'Crédito registrado']
    ])
    expect(timeline.find(entry => entry.title === 'Pago anulado · $500.00')?.description).toBe('Capturado dos veces')
    expect(timeline.find(entry => entry.title === 'Crédito registrado')?.changes).toEqual([
      { label: 'Emisión', before: null, after: '10/12/2026' },
      { label: 'Vencimiento', before: null, after: '09/01/2027' }
    ])
    expect(timeline.find(entry => entry.id === 'status-3')?.status).toEqual({ from: 'ingresado', to: 'surtido' })
    expect(timeline.find(entry => entry.id === 'status-2')?.status).toBeUndefined()
  })

  it.each([
    ['partida_precio', false],
    // La edición completa no guarda la nota del precio: la fila con nota se conserva.
    ['pedido_editado', true]
  ] as const)('con el evento %s en el mismo instante, muestra el precio con nota: %s', (type, shown) => {
    const event = { id: 21n, type, summary: 'x', details: {}, actorName: 'Ana', actorEmail: 'ana@example.com', actorRole: 'mostrador', createdAt: at(10) }
    expect(buildOrderTimeline(sources({ events: [event] }), 'admin').some(entry => entry.id === 'price-11')).toBe(shown)
    const withoutNote = sources({ events: [event] })
    withoutNote.items[0]!.priceHistory[1]!.note = null
    expect(buildOrderTimeline(withoutNote, 'admin').some(entry => entry.id === 'price-11')).toBe(false)
  })

  it('cada tipo de evento tiene categoría y un tipo desconocido no se muestra', () => {
    for (const type of ORDER_EVENT_TYPES) expect(EVENT_CATEGORY[type]).toBeTruthy()
    const timeline = buildOrderTimeline(sources({
      events: [{ id: 30n, type: 'otro', summary: 'Desconocido', details: {}, actorName: 'A', actorEmail: 'a@example.com', actorRole: 'admin', createdAt: at(1) }]
    }), 'repartidor')
    expect(timeline.some(entry => entry.id === 'event-30')).toBe(false)
  })

  it.each([
    ['admin', 'admin@example.com'],
    ['consulta', 'admin@example.com'],
    ['vendedor', ''],
    ['mostrador', '']
  ] as const)('el crédito muestra el correo de quien lo registró solo a admin y consulta (%s)', (role, email) => {
    const credit = buildOrderTimeline(sources(), role).find(entry => entry.category === 'credito')
    expect(credit?.actor?.email).toBe(email)
  })

  it.each(['repartidor', 'igualaciones'] as const)('oculta pagos, cobros, factura y crédito al rol %s', (role) => {
    const timeline = buildOrderTimeline(sources({
      events: [{
        id: 22n,
        type: 'factura_siigo_asignada',
        summary: 'Factura de Siigo asignada · FV-1',
        details: {},
        actorName: 'Admin',
        actorEmail: 'admin@example.com',
        actorRole: 'admin',
        createdAt: at(15)
      }]
    }), role)
    expect(timeline.map(entry => entry.category)).not.toContain('pago')
    expect(timeline.map(entry => entry.category)).not.toContain('credito')
    expect(timeline.map(entry => entry.category)).not.toContain('factura')
    expect(timeline.map(entry => entry.category)).toContain('estado')
  })

  it('no repite como solicitud la factura asignada a mano', () => {
    const invoice = {
      id: 'inv-1',
      status: 'created',
      siigoInvoiceName: 'FV-1-68',
      total: '1000',
      lastError: null,
      createdByName: 'Admin',
      createdByEmail: 'admin@example.com',
      createdByRole: 'admin',
      requestedAt: at(15)
    }
    const assigned = buildOrderTimeline(sources({
      siigoInvoice: invoice,
      events: [{ id: 23n, type: 'factura_siigo_asignada', summary: 'Factura de Siigo asignada · FV-1-68', details: {}, actorName: 'Admin', actorEmail: 'admin@example.com', actorRole: 'admin', createdAt: at(15) }]
    }), 'admin')
    expect(assigned.filter(entry => entry.category === 'factura')).toHaveLength(1)

    const requested = buildOrderTimeline(sources({ siigoInvoice: invoice, events: [] }), 'admin')
    expect(requested.find(entry => entry.id === 'invoice-inv-1')).toMatchObject({
      title: 'Factura solicitada · FV-1-68',
      changes: [{ label: 'Estado', before: null, after: 'Creada' }, { label: 'Total', before: null, after: '$1,000.00' }]
    })
  })

  it('marca como cobro el pago que viene de un cobro multi-pedido', () => {
    const [payment] = sources().payments
    const timeline = buildOrderTimeline(sources({ payments: [{ ...payment!, receiptId: 'rec-1', voidedAt: null }] }), 'consulta')
    expect(timeline.find(entry => entry.id === 'payment-pay-1')).toMatchObject({ category: 'cobro', title: 'Cobro aplicado · $500.00' })
  })
})

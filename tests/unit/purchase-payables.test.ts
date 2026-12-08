import { describe, expect, it } from 'vitest'
import type { PayableInvoiceView } from '../../app/types/purchases'
import { distributePayment, inPayablePeriod, payableReference, payableRows, payablePeriodEnd, payableBalance } from '../../app/utils/purchasePayables'

function order(dueDate: string, balance = 100, overrides: Partial<PayableInvoiceView> = {}): PayableInvoiceView {
  return {
    id: dueDate, folio: 'F-1', date: '2026-10-01', dueDate, amount: 100, balance, status: 'pendiente', voidedAt: null, voidReason: null, payments: [],
    opening: false, orderId: 'order', orderFolio: 10, providerId: 'provider', providerName: 'Proveedor', currencyCode: 'MXN',
    ...overrides
  }
}

describe('planeación de cuentas por pagar', () => {
  const today = '2026-11-04'
  it('cierra la semana el domingo y respeta los límites del mes y año', () => {
    expect(payablePeriodEnd(today, 'week')).toBe('2026-11-08')
    expect(payablePeriodEnd('2026-11-08', 'week')).toBe('2026-11-08')
    expect(payablePeriodEnd('2026-12-31', 'week')).toBe('2027-01-03')
    expect(payablePeriodEnd('2028-02-10', 'month')).toBe('2028-02-29')
    expect(payablePeriodEnd('2026-12-31', 'month')).toBe('2026-12-31')
  })
  it('separa vencidas, hoy, semana y mes sin incluir facturas liquidadas', () => {
    const rows = payableRows(['2026-11-03', today, '2026-11-08', '2026-11-09', '2026-11-30', '2026-12-01'].map(date => order(date)).concat(order(today, 0)), today)
    expect(rows.filter(row => inPayablePeriod(row, 'overdue', today)).map(row => row.dueDate)).toEqual(['2026-11-03'])
    expect(rows.filter(row => inPayablePeriod(row, 'week', today)).map(row => row.dueDate)).toEqual([today, '2026-11-08'])
    expect(rows.filter(row => inPayablePeriod(row, 'month', today))).toHaveLength(4)
    expect(rows[0]?.daysUntilDue).toBe(-1)
    expect(rows[0]?.status).toBe('vencida')
  })
  it('excluye anuladas; recalcula estados al cambiar el día', () => {
    const active = order(today)
    const voided = order(today, 100, { voidedAt: today })
    expect(payableRows([active, voided, order(today, 100, { status: 'anulada' })], '2026-11-05')).toHaveLength(1)
    expect(payableRows([active], '2026-11-05')[0]?.status).toBe('vencida')
  })
  it('suma saldos con precisión decimal', () => {
    expect(payableBalance([{ balance: 0.1 }, { balance: 0.2 }])).toBe(0.3)
  })
  it('identifica las facturas de apertura sin orden', () => {
    expect(payableReference({ folio: 'A-1', orderFolio: null })).toBe('A-1 / Saldo inicial')
    expect(payableReference({ folio: 'F-1', orderFolio: 10 })).toBe('F-1 / OC-10')
  })
  it('reparte un abono de la factura que vence primero a la última sin superar saldos', () => {
    const rows = [{ id: 'b', balance: 120, dueDate: '2026-11-20' }, { id: 'a', balance: 100, dueDate: '2026-11-10' }, { id: 'c', balance: 0, dueDate: '2026-11-01' }]
    expect(distributePayment(150, rows)).toEqual({ applications: [{ invoiceId: 'a', amount: 100 }, { invoiceId: 'b', amount: 50 }], remainder: 0 })
    expect(distributePayment(300.1, rows)).toEqual({ applications: [{ invoiceId: 'a', amount: 100 }, { invoiceId: 'b', amount: 120 }], remainder: 80.1 })
    expect(distributePayment(0, rows).applications).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { daysBetween, paymentCountsAsOf, receivableBucket } from '../../shared/utils/receivables'
import { distributeReceipt, receivableTiming } from '../../app/utils/receivables'

describe('antigüedad de cuentas por cobrar', () => {
  it.each([
    [null, 'no_credit'],
    ['2027-02-10', 'current'],
    ['2027-01-31', 'current'],
    ['2027-01-30', 'days_1_30'],
    ['2027-01-01', 'days_1_30'],
    ['2026-12-31', 'days_31_60'],
    ['2026-12-02', 'days_31_60'],
    ['2026-12-01', 'days_61_90'],
    ['2026-11-02', 'days_61_90'],
    ['2026-11-01', 'days_over_90']
  ] as const)('vencimiento %s al 31/01/2027 → %s', (dueDate, bucket) => {
    expect(receivableBucket('2027-01-31', dueDate)).toBe(bucket)
  })

  it('cuenta días entre fechas calendario sin zona horaria', () => {
    expect(daysBetween('2027-01-31', '2027-03-01')).toBe(29)
    expect(daysBetween('2027-03-01', '2027-01-31')).toBe(-29)
  })
})

describe('saldo a una fecha (asOf)', () => {
  const asOf = '2027-01-31'
  it('el cobro de febrero no cambia el saldo al cierre de enero', () => {
    expect(paymentCountsAsOf({ paymentDate: '2027-02-01', voidedDate: null }, asOf)).toBe(false)
    expect(paymentCountsAsOf({ paymentDate: '2027-01-31', voidedDate: null }, asOf)).toBe(true)
  })

  it('un pago anulado después del cierre cuenta en el cierre; anulado antes o ese día, no', () => {
    expect(paymentCountsAsOf({ paymentDate: '2027-01-15', voidedDate: '2027-02-03' }, asOf)).toBe(true)
    expect(paymentCountsAsOf({ paymentDate: '2027-01-15', voidedDate: '2027-01-31' }, asOf)).toBe(false)
    expect(paymentCountsAsOf({ paymentDate: '2027-01-15', voidedDate: '2027-01-20' }, asOf)).toBe(false)
  })
})

describe('reparto del cobro', () => {
  const rows = [
    { orderId: 'b', balance: 300, dueDate: '2027-02-15', issueDate: '2027-01-15' },
    { orderId: 'a', balance: 100.5, dueDate: '2027-02-01', issueDate: '2027-01-01' },
    { orderId: 'c', balance: 50, dueDate: null, issueDate: '2027-01-20' },
    { orderId: 'paid', balance: 0, dueDate: '2027-01-01', issueDate: '2027-01-01' }
  ]

  it('aplica del vencimiento (o emisión sin crédito) más antiguo sin superar saldos', () => {
    expect(distributeReceipt(200.5, rows)).toEqual({
      applications: [{ orderId: 'c', amount: 50 }, { orderId: 'a', amount: 100.5 }, { orderId: 'b', amount: 50 }],
      remainder: 0
    })
  })

  it('reporta el excedente sin aplicarlo', () => {
    const result = distributeReceipt(500, rows)
    expect(result.applications.reduce((sum, item) => sum + item.amount, 0)).toBe(450.5)
    expect(result.remainder).toBe(49.5)
  })

  it('describe el vencimiento visible', () => {
    const credit = {} as never
    expect(receivableTiming({ balance: 10, daysOverdue: 5, credit })).toBe('5 días vencido')
    expect(receivableTiming({ balance: 10, daysOverdue: -1, credit })).toBe('Vence en 1 día')
    expect(receivableTiming({ balance: 10, daysOverdue: null, credit: null })).toBe('Saldo sin crédito')
    expect(receivableTiming({ balance: 0, daysOverdue: 3, credit })).toBe('Liquidado')
  })
})

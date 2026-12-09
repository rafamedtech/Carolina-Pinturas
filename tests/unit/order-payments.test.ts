import { describe, expect, it } from 'vitest'
import {
  assertOrderPaymentVoidRole,
  assertPaymentFitsBalance,
  createOrderPaymentSchema,
  orderPaymentTotals,
  paymentMethodFromCfdi,
  paymentStatus
} from '../../server/utils/order-payments'
import { createOrderSchema } from '../../server/utils/order-validation'
import { canDeletePaymentRecord } from '../../app/utils/orderPayment'

const requestId = '19ee1240-591d-4b72-87da-ee034838553c'
const orderInput = {
  customerId: '048fac97-d25e-4724-bbea-c9c731c22656',
  repartidorId: '86ea1868-3756-48d2-91a2-e5454f328b3c',
  statusKey: 'ingresado',
  orderDate: '2026-07-28',
  requiresInvoice: false,
  lines: [{
    productId: '5575199d-2c56-4eb8-b470-2acbdaab41be',
    quantity: 1,
    discountType: 'porcentaje' as const,
    discountValue: 0
  }]
}

describe('pagos unificados de pedidos', () => {
  it.each([
    [758.505, [], { orderTotal: 758.51, paidTotal: 0, balance: 758.51 }],
    [758.505, [100.1, 200.2], { orderTotal: 758.51, paidTotal: 300.3, balance: 458.21 }],
    [0.3, [0.1, 0.2], { orderTotal: 0.3, paidTotal: 0.3, balance: 0 }],
    [758.505, [758.5], { orderTotal: 758.51, paidTotal: 758.5, balance: 0.01 }],
    [758.505, [758.51], { orderTotal: 758.51, paidTotal: 758.51, balance: 0 }],
    [1.005, [], { orderTotal: 1.01, paidTotal: 0, balance: 1.01 }],
    [10, [-0.005, 0.005], { orderTotal: 10, paidTotal: 0, balance: 10 }],
    [10, [11], { orderTotal: 10, paidTotal: 11, balance: 0 }]
  ])('calcula el saldo de %s en centavos sin residuos binarios', (total, amounts, expected) => {
    expect(orderPaymentTotals(total, amounts.map(amount => ({ amount })))).toEqual(expected)
    if (expected.balance > 0) {
      expect(() => assertPaymentFitsBalance(expected.balance, expected.paidTotal, total)).not.toThrow()
      expect(() => assertPaymentFitsBalance(expected.balance + 0.01, expected.paidTotal, total)).toThrow()
      expect(paymentStatus(expected.paidTotal + expected.balance, total)).toBe('pago_recibido')
      expect(createOrderPaymentSchema.safeParse({
        destination: 'local', requestId, paymentMethod: 'efectivo', amount: expected.balance, date: '2026-10-20'
      }).success).toBe(true)
    }
  })
  it('rechaza un día inexistente antes de persistir el pago', () => {
    expect(createOrderPaymentSchema.safeParse({
      destination: 'local', requestId, paymentMethod: 'efectivo', amount: 100, date: '2026-02-29'
    }).success).toBe(false)
  })
  it('acepta pagos locales sin RFC ni referencias fiscales', () => {
    expect(createOrderPaymentSchema.safeParse({
      destination: 'local',
      requestId,
      paymentMethod: 'efectivo',
      amount: 250.50,
      date: '2026-07-28',
      reference: 'CAJA-123',
      observations: null
    }).success).toBe(true)
  })

  it('obliga a registrar primero el pago local antes de enviarlo a Siigo', () => {
    expect(createOrderPaymentSchema.safeParse({
      destination: 'siigo',
      requestId,
      invoiceId: '63f918c2-ca65-4edc-a7db-66bcdd5159fb',
      amount: 250.50,
      date: '2026-07-28'
    }).success).toBe(false)
  })

  it('rechaza importes con más de dos decimales y claves idempotentes inválidas', () => {
    expect(createOrderPaymentSchema.safeParse({
      destination: 'local',
      requestId,
      paymentMethod: 'transferencia',
      amount: 10.001,
      date: '2026-07-28'
    }).success).toBe(false)
    expect(createOrderPaymentSchema.safeParse({
      destination: 'local',
      requestId: 'repetible-pero-no-uuid',
      paymentMethod: 'transferencia',
      amount: 10,
      date: '2026-07-28'
    }).success).toBe(false)
  })

  it('calcula el estado del pedido con pagos parciales y completos', () => {
    expect(paymentStatus(0, 500)).toBe('pendiente_pago')
    expect(paymentStatus(100, 500)).toBe('abonado')
    expect(paymentStatus(500, 500)).toBe('pago_recibido')
  })

  it('clasifica por importe pagado aunque existan movimientos', () => {
    const { paidTotal } = orderPaymentTotals(0, [{ amount: 1 }, { amount: -1 }])
    expect(paymentStatus(paidTotal, 0)).toBe('pendiente_pago')
    expect(paymentStatus(-1, 500)).toBe('pendiente_pago')
  })

  it('impide registrar más que el saldo pendiente', () => {
    expect(() => assertPaymentFitsBalance(300, 200, 500)).not.toThrow()
    expect(() => assertPaymentFitsBalance(300.01, 200, 500)).toThrow()
  })

  it('reconoce el pago completo en centavos y conserva saldos de un centavo', () => {
    expect(paymentStatus(300, 300.01)).toBe('abonado')
    expect(paymentStatus(300.01, 300.01)).toBe('pago_recibido')
    expect(paymentStatus(299.99, 299.99)).toBe('pago_recibido')
    expect(() => assertPaymentFitsBalance(0.1, 0.2, 0.3)).not.toThrow()
    expect(() => assertPaymentFitsBalance(0.02, 300, 300.01)).toThrow()
  })

  it('conserva una traducción local para las formas CFDI de Siigo', () => {
    expect(paymentMethodFromCfdi('01')).toBe('efectivo')
    expect(paymentMethodFromCfdi('02')).toBe('cheque')
    expect(paymentMethodFromCfdi('03')).toBe('transferencia')
    expect(paymentMethodFromCfdi('04')).toBe('tarjeta_credito')
    expect(paymentMethodFromCfdi('28')).toBe('tarjeta_debito')
    expect(paymentMethodFromCfdi('99')).toBe('otro')
  })

  it('acepta la instrucción idempotente de pago inicial sin recibir el importe del navegador', () => {
    const result = createOrderSchema.safeParse({
      ...orderInput,
      initialPayment: {
        requestId,
        paymentMethod: 'tarjeta',
        date: '2026-07-28'
      }
    })

    expect(result.success).toBe(true)
    if (result.success) expect(result.data.initialPayment).not.toHaveProperty('amount')
  })

  it('permite el pago inicial local aunque el pedido requiera factura', () => {
    expect(createOrderSchema.safeParse({
      ...orderInput,
      requiresInvoice: true,
      initialPayment: {
        requestId,
        paymentMethod: 'efectivo',
        date: '2026-07-28'
      }
    }).success).toBe(true)
  })

  it.each(['mostrador', 'vendedor', 'repartidor', 'igualaciones', 'consulta'] as const)('reserva la anulación de pagos al administrador (%s)', (role) => {
    expect(() => assertOrderPaymentVoidRole('admin')).not.toThrow()
    expect(() => assertOrderPaymentVoidRole(role)).toThrowError(
      'Solo un administrador puede anular pagos.'
    )
  })

  it('permite eliminar pagos locales y bloquea recepciones posiblemente creadas en Siigo', () => {
    expect(canDeletePaymentRecord('local', 'not_applicable', null)).toBe(true)
    expect(canDeletePaymentRecord('siigo', 'failed', null)).toBe(true)
    expect(canDeletePaymentRecord('siigo', 'synced', '19ee1240-591d-4b72-87da-ee034838553c')).toBe(false)
    expect(canDeletePaymentRecord('siigo', 'unknown', null)).toBe(false)
  })
})

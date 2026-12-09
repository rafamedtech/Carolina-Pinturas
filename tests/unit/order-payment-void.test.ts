import { beforeEach, describe, expect, it, vi } from 'vitest'
import { voidOrderPayment } from '../../server/utils/order-payments'
import type { AppUser } from '../../app/types/siigo'

const mocks = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    salesOrder: { findUnique: vi.fn(), update: vi.fn() },
    auditEvent: { create: vi.fn() },
    salesOrderPayment: { findFirst: vi.fn(), update: vi.fn(), aggregate: vi.fn() }
  }
  return { tx, transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)) }
})

vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({ $transaction: mocks.transaction })
}))

const admin: AppUser = { id: 'admin-1', name: 'Administrador', email: 'admin@example.com', role: 'admin', repartidorId: null }
const basePayment = {
  id: 'payment-1',
  requestId: '19ee1240-591d-4b72-87da-ee034838553c',
  orderId: 'order-1',
  provider: 'local',
  externalStatus: 'not_applicable',
  externalError: null,
  paymentMethod: 'efectivo',
  amount: { toString: () => '150' },
  currencyCode: 'MXN',
  paymentDate: new Date('2026-08-01T00:00:00.000Z'),
  reference: null,
  observations: null,
  siigoVoucherId: null,
  createdByName: 'Admin',
  createdByEmail: 'admin@example.com',
  createdAt: new Date('2026-08-01T12:00:00.000Z'),
  receiptId: null,
  voidedAt: null,
  voidedByEmail: null,
  voidReason: null
}

describe('anulación de pagos de pedido', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.tx.salesOrder.findUnique.mockResolvedValue({ total: { toString: () => '500' } })
    mocks.tx.salesOrderPayment.findFirst
      .mockResolvedValueOnce(basePayment)
      .mockResolvedValueOnce({ paymentMethod: 'transferencia', paymentDate: new Date('2026-08-03T00:00:00.000Z') })
    mocks.tx.salesOrderPayment.aggregate.mockResolvedValue({ _sum: { amount: { toString: () => '100' } } })
  })

  it('anula sin borrar, guarda motivo y recalcula con pagos vigentes', async () => {
    const result = await voidOrderPayment('order-1', 'payment-1', 'Captura duplicada', admin)

    expect(result).toMatchObject({ id: 'payment-1', voidReason: 'Captura duplicada', voidedByEmail: admin.email })
    expect(result.voidedAt).toBeTruthy()
    expect(mocks.tx.$queryRaw).toHaveBeenCalled()
    expect(mocks.tx.salesOrderPayment.update).toHaveBeenCalledWith({
      where: { id: 'payment-1' },
      data: expect.objectContaining({ voidedByEmail: admin.email, voidReason: 'Captura duplicada', voidedAt: expect.any(Date) })
    })
    expect(mocks.tx.salesOrderPayment.aggregate).toHaveBeenCalledWith({ where: { orderId: 'order-1', voidedAt: null }, _sum: { amount: true } })
    expect(mocks.tx.salesOrder.update).toHaveBeenCalledWith({
      where: { id: 'order-1' },
      data: {
        paymentStatus: 'abonado',
        paymentMethod: 'transferencia',
        paymentDate: new Date('2026-08-03T00:00:00.000Z'),
        updatedByEmail: admin.email,
        version: { increment: 1 }
      }
    })
  })

  it('registra la anulación en la bitácora con la foto previa y el motivo', async () => {
    await voidOrderPayment('order-1', 'payment-1', 'Captura duplicada', admin)
    expect(mocks.tx.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityType: 'sales_order_payment',
        entityId: 'payment-1',
        action: 'void',
        reason: 'Captura duplicada',
        sourceType: 'sales_order',
        sourceId: 'order-1',
        snapshot: expect.objectContaining({ id: 'payment-1', voidedAt: null })
      })
    })
  })

  it('limpia método y fecha cuando no quedan pagos vigentes', async () => {
    mocks.tx.salesOrderPayment.findFirst.mockReset()
      .mockResolvedValueOnce(basePayment)
      .mockResolvedValueOnce(null)
    mocks.tx.salesOrderPayment.aggregate.mockResolvedValue({ _sum: { amount: null } })
    await voidOrderPayment('order-1', 'payment-1', 'Error', admin)
    expect(mocks.tx.salesOrder.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ paymentStatus: 'pendiente_pago', paymentMethod: null, paymentDate: null })
    }))
  })

  it.each([
    ['ya anulado', { voidedAt: new Date() }, 'El pago ya está anulado.'],
    ['de un cobro', { receiptId: 'receipt-1' }, 'Anula el cobro completo'],
    ['vinculado a Siigo', { provider: 'siigo', externalStatus: 'synced', siigoVoucherId: '0f0e3c8b-1c6a-4a55-9a43-3c3f1d6f5b51' }, 'recepción en Siigo']
  ])('rechaza un pago %s con 409', async (_label, patch, message) => {
    mocks.tx.salesOrderPayment.findFirst.mockReset().mockResolvedValueOnce({ ...basePayment, ...patch })
    await expect(voidOrderPayment('order-1', 'payment-1', 'Motivo', admin)).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringContaining(message) })
    expect(mocks.tx.salesOrderPayment.update).not.toHaveBeenCalled()
  })

  it('solo admin anula', async () => {
    await expect(voidOrderPayment('order-1', 'payment-1', 'Motivo', { ...admin, role: 'mostrador' })).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})

import { randomUUID } from 'node:crypto'
import { expect, test } from './support/fixtures'
import { addPayment, cancelOrder, cents, createDeliveryOrder, getOrder, ok, PAINT, payments } from './support/api'
import { openPayments, payFromModal } from './support/ui'

test('dos abonos dejan el saldo exacto; no se cobra de más ni dos veces', async ({ openAs, apiAs }) => {
  const api = await apiAs('mostrador')
  const order = await createDeliveryOrder(api, [{ productId: PAINT.id, quantity: 2 }])
  try {
    expect(order.total).toBe(1600.8)
    const page = await openAs('mostrador')
    const modal = await openPayments(page, order.id)

    const first = await payFromModal(page, modal, 500.15)
    expect((await payments(api, order.id)).balance).toBe(1100.65)
    expect((await getOrder(api, order.id)).paymentStatus).toBe('abonado')

    // Mayor al saldo: se rechaza y no cambia nada.
    const excess = await addPayment(api, order.id, 1100.66, randomUUID())
    expect(excess.status()).toBe(422)
    expect(await excess.text()).toContain('El importe supera el saldo pendiente de 1100.65.')
    // La misma petición repetida devuelve el pago original.
    await ok(addPayment(api, order.id, 500.15, first.requestId))
    const afterRetry = await payments(api, order.id)
    expect(afterRetry.payments).toHaveLength(1)
    expect(afterRetry.balance).toBe(1100.65)

    await payFromModal(page, modal, 1100.65)
    const settled = await payments(api, order.id)
    expect(settled.balance).toBe(0)
    expect(cents(settled.paidTotal)).toBe(1600.8)
    expect((await getOrder(api, order.id)).paymentStatus).toBe('pago_recibido')
    await expect(modal.getByRole('button', { name: 'Agregar pago' })).toBeDisabled()
  } finally {
    await cancelOrder(await apiAs('admin'), order.id)
  }
})

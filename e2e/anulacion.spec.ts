import { expect, test } from './support/fixtures'
import { addPayment, cancelOrder, createDeliveryOrder, getOrder, ok, PAINT, payments, stock } from './support/api'
import { openPayments, visit } from './support/ui'

test('admin anula un abono y cancela el pedido; mostrador no puede anular', async ({ openAs, apiAs }) => {
  const admin = await apiAs('admin')
  const mostrador = await apiAs('mostrador')
  const before = await stock(admin, PAINT.id)
  const order = await createDeliveryOrder(mostrador, [{ productId: PAINT.id, quantity: 2 }])
  try {
    expect((await stock(admin, PAINT.id)).reserved - before.reserved).toBe(2)
    await ok(addPayment(mostrador, order.id, 200))
    const paymentId = (await payments(admin, order.id)).payments[0]!.id

    const forbidden = await mostrador.post(`/api/orders/${order.id}/payments/${paymentId}/void`, { data: { reason: 'Sin permiso' } })
    expect(forbidden.status()).toBe(403)
    expect((await payments(admin, order.id)).balance).toBe(1400.8)

    const page = await openAs('admin')
    const modal = await openPayments(page, order.id)
    await modal.getByRole('button', { name: /^Anular pago de/ }).click()
    const confirm = page.getByRole('dialog', { name: 'Anular pago' })
    await expect(confirm.getByRole('button', { name: 'Anular pago' })).toBeDisabled()
    await confirm.getByRole('textbox', { name: /Motivo/ }).fill('Cobro capturado por error')
    await confirm.getByRole('button', { name: 'Anular pago' }).click()
    await expect(confirm).toBeHidden()

    const voided = await payments(admin, order.id)
    expect(voided.balance).toBe(1600.8)
    expect(voided.payments[0]!.voidedAt).not.toBeNull()
    expect((await getOrder(admin, order.id)).paymentStatus).toBe('pendiente_pago')

    await visit(page, `/ventas/${order.id}`)
    await page.getByRole('button', { name: 'Opciones' }).click()
    await page.getByRole('menuitem', { name: 'Cancelar pedido' }).click()
    const cancel = page.getByRole('dialog', { name: 'Cancelar pedido' })
    await cancel.getByRole('button', { name: 'Cancelar pedido' }).click()
    await expect(cancel).toBeHidden()

    expect((await getOrder(admin, order.id)).status.key).toBe('cancelado')
    expect(await stock(admin, PAINT.id)).toEqual(before)
  } finally {
    await cancelOrder(admin, order.id)
  }
})

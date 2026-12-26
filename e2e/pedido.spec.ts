import type { Page, Request } from '@playwright/test'
import { expect, test } from './support/fixtures'
import { cancelOrder, cents, CUSTOMER, findOrders, getOrder, PAINT, stock, THINNER } from './support/api'
import { setSiigoDown } from './support/siigo'
import { choose, fillNumber, visit } from './support/ui'

const lines = [{ product: PAINT, quantity: 2 }, { product: THINNER, quantity: 3 }]
const subtotal = cents(lines.reduce((sum, line) => sum + line.product.price * line.quantity, 0))
const tax = cents(subtotal * 0.16)

const isOrderPost = (request: Request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/orders'

async function captureOrder(page: Page, marker: string) {
  await visit(page, '/ventas/nuevo-pedido?tipo=domicilio')
  await choose(page, page.getByRole('button', { name: /^Cliente/ }), new RegExp(CUSTOMER.name), CUSTOMER.name)
  await choose(page, page.getByRole('combobox', { name: 'Repartidor' }), 'Repartidor Demo')
  await page.getByRole('textbox', { name: 'Observaciones', exact: true }).fill(marker)

  await page.getByRole('button', { name: 'Agregar producto' }).first().click()
  const modal = page.getByRole('dialog', { name: 'Agregar producto' })
  for (const line of lines) {
    await choose(page, modal.locator('[data-product-select-trigger]'), new RegExp(line.product.name), line.product.code)
    await fillNumber(modal.getByRole('spinbutton', { name: 'Cantidad' }), line.quantity)
    await modal.getByRole('button', { name: 'Agregar', exact: true }).click()
  }
  await modal.getByRole('button', { name: 'Listo' }).click()

  await page.getByRole('button', { name: 'Revisar pedido' }).click()
  return page.getByRole('dialog', { name: 'Resumen del pedido' })
}

test('mostrador crea un pedido: total, IVA, reserva y un solo pedido con doble clic', async ({ openAs, apiAs }) => {
  const api = await apiAs('mostrador')
  const marker = `E2E pedido ${Date.now()}`
  const before = await Promise.all(lines.map(line => stock(api, line.product.id)))
  const page = await openAs('mostrador')
  const review = await captureOrder(page, marker)

  let sent = 0
  page.on('request', (request) => {
    if (isOrderPost(request)) sent++
  })
  try {
    await review.getByRole('button', { name: 'Enviar' }).dblclick()
    await expect(page.getByText('¡Enviado con éxito!')).toBeVisible()

    expect(sent, 'El doble clic debe enviar una sola petición').toBe(1)
    const created = await findOrders(api, marker)
    expect(created, 'El doble clic debe crear un solo pedido').toHaveLength(1)
    const order = await getOrder(api, created[0]!.id)
    expect(order.status.key).toBe('confirmado')
    expect(order.subtotal).toBe(subtotal)
    expect(order.taxTotal).toBe(tax)
    expect(order.total).toBe(cents(subtotal + tax))
    for (const [index, line] of lines.entries()) {
      const after = await stock(api, line.product.id)
      expect(after.reserved - before[index]!.reserved, `Reserva de ${line.product.code}`).toBe(line.quantity)
      expect(after.quantity, 'Confirmar reserva, no descuenta existencia').toBe(before[index]!.quantity)
    }
  } finally {
    const admin = await apiAs('admin')
    for (const order of await findOrders(admin, marker)) await cancelOrder(admin, order.id)
  }
})

test('con Siigo caído no se crea el pedido y el formulario conserva los datos', async ({ openAs, apiAs }) => {
  const api = await apiAs('mostrador')
  const marker = `E2E sin Siigo ${Date.now()}`
  const page = await openAs('mostrador')
  const review = await captureOrder(page, marker)

  await setSiigoDown(true)
  const answered = page.waitForResponse(response => isOrderPost(response.request()))
  await review.getByRole('button', { name: 'Enviar' }).click()
  // El fallo debe venir de Siigo, no de una validación del formulario.
  const response = await answered
  expect(response.status()).toBe(502)
  expect(await response.text()).toContain('Siigo')
  await expect(page.getByText('No se pudo guardar el pedido', { exact: true }).first()).toBeVisible()
  await expect(review.getByRole('button', { name: 'Enviar' })).toBeEnabled()
  await review.getByRole('button', { name: /^Editar/ }).click()
  await expect(page.getByRole('textbox', { name: 'Observaciones', exact: true })).toHaveValue(marker)
  for (const line of lines) await expect(page.getByRole('textbox', { name: `Observaciones de ${line.product.name}` })).toBeVisible()

  expect(await findOrders(api, marker)).toHaveLength(0)
})

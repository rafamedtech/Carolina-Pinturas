import type { Page, Request } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { expect, test } from './support/fixtures'
import type { Order } from './support/api'
import { cancelOrder, cents, CUSTOMER, findOrders, getOrder, ok, PAINT, stock, THINNER, today } from './support/api'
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

test('el cliente MOSTRADOR solo se usa en ventas de mostrador', async ({ apiAs }) => {
  // Cliente de mostrador del catálogo local: se busca primero y, si no existe, se crea
  // con el alta básica idempotente (mismo flujo que el alta rápida del editor).
  const api = await apiAs('vendedor')
  const counterName = (customer: { name?: string[] | null, commercial_name?: string | null }) =>
    ((customer.name ?? []).filter(Boolean).join(' ') || customer.commercial_name || '')
      .trim().replace(/\s+/g, ' ').toLocaleUpperCase('es-MX')
  const catalog = await ok<{ results: { id: string, name?: string[] | null, commercial_name?: string | null }[] }>(
    api.get('/api/siigo/customers', { params: { all: 'true' } })
  )
  let mostradorCustomer = catalog.results.find(item => ['MOSTRADOR', 'MOSTRADOR .'].includes(counterName(item)))
  if (!mostradorCustomer) {
    const createCustomer = (confirmDuplicate: boolean) => api.post('/api/siigo/customers', { data: {
      billingMode: 'basic', name: 'MOSTRADOR', domicilio: 'Mostrador E2E', ...(confirmDuplicate ? { confirmDuplicate: true } : {})
    } })
    const firstAttempt = await createCustomer(false)
    if (firstAttempt.ok()) {
      mostradorCustomer = await firstAttempt.json()
    } else {
      const body = await firstAttempt.json()
      if (body?.data?.code !== 'possible_duplicate') {
        throw new Error(`No se pudo crear el cliente MOSTRADOR: ${firstAttempt.status()} ${JSON.stringify(body)}`)
      }
      // Tras una corrida interrumpida el nombre queda reservado: confirmar termina el alta.
      mostradorCustomer = await ok<{ id: string }>(createCustomer(true))
    }
  }
  expect(mostradorCustomer.id).toBeTruthy()

  // La ruta dedicada resuelve al cliente con el mismo criterio que el editor.
  const counterApi = await apiAs('mostrador')
  const resolved = await ok<{ id: string }>(counterApi.get('/api/orders/counter-customer'))
  expect(['MOSTRADOR', 'MOSTRADOR .']).toContain(counterName(resolved as unknown as { name?: string[] }))

  const repartidores = await ok<{ id: string, esMostrador: boolean }[]>(api.get('/api/repartidores'))
  const delivery = repartidores.find(item => !item.esMostrador)
  const counter = repartidores.find(item => item.esMostrador)
  expect(delivery, 'El seed no tiene un repartidor de reparto.').toBeTruthy()
  expect(counter, 'El seed no tiene repartidor Mostrador.').toBeTruthy()

  const marker = `E2E mostrador ${Date.now()}`
  const lines = [{ productId: PAINT.id, quantity: 1 }]

  // Rompe la regla por API: crear con repartidor de reparto, o sin repartidor (cotización).
  // Se usa el cliente que resuelve la ruta dedicada, como hace la venta de mostrador real.
  for (const repartidorId of [delivery!.id, undefined]) {
    const response = await api.post('/api/orders', { data: {
      requestId: randomUUID(),
      customerId: resolved.id,
      repartidorId,
      statusKey: 'borrador',
      orderDate: today(),
      observations: marker,
      lines
    } })
    expect(response.status()).toBe(422)
    expect(await response.text()).toContain('solo se usa en ventas de mostrador')
  }
  expect(await findOrders(api, marker)).toHaveLength(0)

  // La venta de mostrador con el repartidor Mostrador sí se crea (queda entregada:
  // la venta en mostrador se completa al momento, según `resolveCreatedOrderStatusKey`).
  const order = await ok<Order>(counterApi.post('/api/orders', { data: {
    requestId: randomUUID(),
    customerId: resolved.id,
    repartidorId: counter!.id,
    statusKey: 'confirmado',
    orderDate: today(),
    observations: marker,
    lines
  } }))
  expect(order.status.key).toBe('entregado')

  const admin = await apiAs('admin')
  await cancelOrder(admin, order.id)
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

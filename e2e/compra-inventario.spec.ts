import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect, test } from './support/fixtures'
import { ok, PAINT, stock, SUPPLIER, THINNER, today, WAREHOUSE_MOSTRADOR } from './support/api'
import { choose, fillNumber, visit } from './support/ui'

interface Purchase {
  id: string
  version: number
  status: string
  receiptStatus: string
  total: number
  financialsHidden?: boolean
  items: { id: string, productId: string, quantity: number, received: number, unitCost: number }[]
}

const lines = [{ product: PAINT, quantity: 5 }, { product: THINNER, quantity: 4 }]

async function receive(page: Page, quantities?: { name: string, quantity: number }[]) {
  await page.getByRole('button', { name: 'Registrar recepción' }).click()
  // El de la recepción es el único selector de almacén de la pantalla.
  await choose(page, page.getByRole('combobox', { name: 'Almacén de inventario interno' }), /Mostrador/)
  if (quantities) {
    for (const item of quantities) await fillNumber(page.getByRole('spinbutton', { name: new RegExp(item.name) }), item.quantity)
  } else {
    await page.getByRole('button', { name: 'Recibir todo lo pendiente' }).click()
  }
  await page.getByRole('button', { name: 'Guardar recepción' }).click()
  await expect(page.getByRole('button', { name: 'Guardar recepción' })).toBeHidden()
}

test('compra confirmada y recibida en dos partes sube solo lo recibido; mostrador no ve costos', async ({ openAs, apiAs }) => {
  const admin = await apiAs('admin')
  const mostrador = await apiAs('mostrador')
  const before = await Promise.all(lines.map(line => stock(admin, line.product.id)))
  const assertStock = async (received: number[]) => {
    for (const [index, line] of lines.entries()) {
      expect((await stock(admin, line.product.id)).quantity - before[index]!.quantity, line.product.code).toBe(received[index])
    }
  }

  const page = await openAs('admin')
  await visit(page, '/compras/nueva')
  await choose(page, page.getByRole('button', { name: /^Proveedor/ }), new RegExp(SUPPLIER.name), SUPPLIER.name)
  for (const line of lines) {
    await choose(page, page.getByRole('button', { name: 'Producto', exact: true }), new RegExp(line.product.name), line.product.code)
    await fillNumber(page.getByRole('spinbutton', { name: 'Cantidad' }).first(), line.quantity)
    await fillNumber(page.getByRole('spinbutton', { name: 'Costo unitario (antes de impuestos)' }).first(), line.product.cost)
    await page.getByRole('button', { name: 'Agregar', exact: true }).click()
  }
  await page.getByRole('button', { name: 'Guardar borrador' }).click()
  await page.waitForURL(/\/compras\/[0-9a-f-]{36}/)
  const id = new URL(page.url()).pathname.split('/').pop()!
  await page.getByRole('button', { name: 'Confirmar orden' }).click()
  await page.getByRole('button', { name: 'Confirmar definitivamente' }).click()
  await expect(page.getByRole('dialog', { name: 'Confirmar orden' })).toBeHidden()
  await assertStock([0, 0])
  // Admin sí ve los costos: así las ausencias de mostrador prueban algo.
  await expect(page.getByText('Costo unitario').first()).toBeVisible()
  await expect(page.getByText('Total de la orden').first()).toBeVisible()

  const counter = await openAs('mostrador')
  await visit(counter, `/compras/${id}`)
  await expect(counter.getByRole('heading', { name: 'Partidas' })).toBeVisible()
  await expect(counter.getByText('Costo unitario')).toHaveCount(0)
  await expect(counter.getByText('Total de la orden')).toHaveCount(0)
  await expect(counter.getByRole('button', { name: 'Imprimir orden' })).toHaveCount(0)

  await receive(counter, lines.map((line, index) => ({ name: line.product.name, quantity: [2, 1][index]! })))
  await assertStock([2, 1])

  const view = await ok<Purchase>(mostrador.get(`/api/purchases/${id}`))
  expect(view.financialsHidden).toBe(true)
  expect(view.total).toBe(0)
  expect(view.items.map(item => item.unitCost)).toEqual([0, 0])
  expect(view.receiptStatus).toBe('parcial')

  // No se puede recibir de más: 4 cuando solo faltan 3.
  const item = view.items.find(entry => entry.productId === PAINT.id)!
  const excess = await mostrador.post(`/api/purchases/${id}/actions`, { data: {
    requestId: randomUUID(),
    version: view.version,
    command: { action: 'receive', warehouseId: WAREHOUSE_MOSTRADOR, date: today(), items: [{ itemId: item.id, quantity: 4 }] }
  } })
  // El conflicto de versión también es 409: el mensaje confirma la causa.
  expect(excess.status()).toBe(409)
  expect(await excess.text()).toContain('La recepción supera la cantidad pendiente.')
  await assertStock([2, 1])

  await receive(counter)
  await assertStock([5, 4])
  expect((await ok<Purchase>(admin.get(`/api/purchases/${id}`))).receiptStatus).toBe('completa')
  await expect(counter.getByRole('button', { name: 'Registrar recepción' })).toHaveCount(0)

  // Vendedor no consulta compras.
  expect((await (await apiAs('vendedor')).get(`/api/purchases/${id}`)).status()).toBe(403)
})

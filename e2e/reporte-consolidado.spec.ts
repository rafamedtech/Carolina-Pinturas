import type { Page } from '@playwright/test'
import { expect, test } from './support/fixtures'
import { cancelOrder, cents, createDeliveryOrder, PAINT, today } from './support/api'
import { openPayments, payFromModal, visit } from './support/ui'

interface ReportData {
  status: string
  consolidation: { status: string } | null
  report: { metrics: { sales: number, collections: number } } | null
}

/** Abre /reportes de CVR y devuelve las cifras que la página recibió y muestra. */
async function readReport(page: Page, business: 'carolina-pinturas' | 'all') {
  const month = today().slice(0, 7)
  const received = page.waitForResponse(response => response.url().includes('/api/reports/summary') && response.url().includes(`business=${business}`))
  await visit(page, `/reportes?business=${business}&month=${month}`)
  const response = await received
  expect(response.ok(), `El reporte respondió ${response.status()}`).toBeTruthy()
  const data = await response.json() as ReportData
  expect(data.status, `Estado del reporte (${business})`).toBe('connected')
  expect(data.consolidation?.status).toBe('connected')
  const { sales, collections } = data.report!.metrics
  const money = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })
  await expect(page.getByText(money.format(sales)).first()).toBeVisible()
  return { sales, collections }
}

async function readBoth(page: Page) {
  return { carolina: await readReport(page, 'carolina-pinturas'), all: await readReport(page, 'all') }
}

test('una venta con cobro parcial sube ventas sin IVA y cobros con IVA, y revertirla los regresa', async ({ openAs, apiAs }) => {
  const admin = await apiAs('admin')
  const cvr = await openAs('cvr-admin')
  const before = await readBoth(cvr)
  const paid = 500

  // Una cotización no es venta: el reporte no se mueve.
  const quote = await createDeliveryOrder(admin, [{ productId: PAINT.id, quantity: 2 }], 'borrador')
  try {
    expect(await readBoth(cvr)).toEqual(before)
  } finally {
    await cancelOrder(admin, quote.id)
  }

  const order = await createDeliveryOrder(admin, [{ productId: PAINT.id, quantity: 2 }])
  try {
    expect(order.total).toBe(1600.8)
    const page = await openAs('admin')
    await payFromModal(page, await openPayments(page, order.id), paid)

    const after = await readBoth(cvr)
    for (const business of ['carolina', 'all'] as const) {
      expect(cents(after[business].sales - before[business].sales), `Ventas netas (${business})`).toBe(order.subtotal)
      expect(cents(after[business].collections - before[business].collections), `Cobros con IVA (${business})`).toBe(paid)
    }
  } finally {
    // Anula el cobro y cancela el pedido.
    await cancelOrder(admin, order.id)
  }

  expect(await readBoth(cvr)).toEqual(before)
})

import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

/** Navega y espera a que Nuxt hidrate: antes de eso los clics no hacen nada. */
export async function visit(page: Page, path: string) {
  await page.goto(path)
  await page.waitForFunction(() => {
    const app = (window as unknown as { useNuxtApp?: () => { isHydrating?: boolean } }).useNuxtApp?.()
    const root = document.querySelector('#__nuxt') as (Element & { __vue_app__?: unknown }) | null
    return Boolean(root?.__vue_app__) && !app?.isHydrating
  })
}

/** Abre un selector de Nuxt UI, busca si aplica y elige la opción. */
export async function choose(page: Page, trigger: Locator, option: string | RegExp, search?: string) {
  await trigger.click()
  if (search) await page.keyboard.type(search)
  const item = page.getByRole('option', { name: option }).first()
  await item.click()
  await expect(item).toBeHidden()
}

/** Escribe en un campo numérico de Nuxt UI y confirma el valor al salir. */
export async function fillNumber(field: Locator, value: number) {
  await field.fill(String(value))
  await field.press('Tab')
}

export async function openPayments(page: Page, orderId: string) {
  await visit(page, `/ventas/${orderId}`)
  await page.getByRole('button', { name: /^(Pago|Pendiente de pago|Abonado)/ }).click()
  return page.getByRole('dialog', { name: /^Pagos ·/ })
}

export async function payFromModal(page: Page, payments: Locator, amount: number) {
  await payments.getByRole('button', { name: 'Agregar pago' }).click()
  const form = page.getByRole('dialog', { name: 'Agregar pago' })
  await fillNumber(form.getByRole('spinbutton', { name: 'Importe' }), amount)
  const sent = page.waitForResponse(response => response.request().method() === 'POST' && /\/api\/orders\/[^/]+\/payments$/.test(response.url()))
  await form.getByRole('button', { name: 'Guardar pago' }).click()
  const response = await sent
  expect(response.ok(), `El cobro respondió ${response.status()}`).toBeTruthy()
  await expect(form).toBeHidden()
  return response.request().postDataJSON() as { requestId: string }
}

// @vitest-environment nuxt
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { createError, readBody } from 'h3'
import { clearNuxtData } from '#app'
import type { VueWrapper } from '@vue/test-utils'
import type { CashAccountRulesResponse } from '#shared/schemas/cash-account-rules'
import CashAccounts from '~/components/settings/CashAccounts.vue'

const CAJA = '10000000-0000-4000-8000-00000000000a'
const BANCO = '10000000-0000-4000-8000-00000000000b'
const accounts: CashAccountRulesResponse['accounts'] = [
  { id: CAJA, name: 'Caja tienda', kind: 'CASH', currency: 'MXN' },
  { id: BANCO, name: 'Banco dólares', kind: 'BANK', currency: 'USD' }
]
const saved: CashAccountRulesResponse['rules'][number] = {
  direction: 'IN', paymentMethod: 'efectivo', currencyCode: 'MXN', cvrAccountId: CAJA, cvrAccountName: 'Caja tienda',
  updatedByName: 'Admin Demo', updatedAt: '2027-01-02T18:00:00.000Z'
}
let response: CashAccountRulesResponse
let body: unknown
let putError: string | null
registerEndpoint('/api/cvr/cash-account-rules', { method: 'GET', handler: () => response })
registerEndpoint('/api/cvr/cash-account-rules', {
  method: 'PUT',
  handler: async (event) => {
    body = await readBody(event)
    if (putError) throw createError({ statusCode: 400, statusMessage: putError })
    return { ...response, rules: [] }
  }
})

let wrapper: VueWrapper | undefined
beforeEach(() => {
  clearNuxtData()
  response = { cvr: 'connected', accounts, rules: [saved] }
  body = undefined
  putError = null
})
afterEach(() => wrapper?.unmount())

const button = (label: string) => wrapper!.findAll('button').find(item => item.text() === label)
const selects = () => wrapper!.findAllComponents({ name: 'USelect' })
async function mount(text: string) {
  wrapper = await mountSuspended(CashAccounts)
  await vi.waitFor(() => expect(wrapper!.text()).toContain(text))
}

describe('Configuración › Cuentas', () => {
  it('muestra ingresos y egresos con las cuentas de cada moneda', async () => {
    await mount('Ingresos')
    expect(wrapper!.text()).toContain('Egresos')
    expect(wrapper!.text()).toContain('Efectivo · USD')
    expect(wrapper!.text()).toContain('Regla vigente más reciente: Admin Demo')
    expect(wrapper!.text()).not.toContain('Condonación')
    // 14 métodos de cobro en pesos y 5 de gasto en dos monedas.
    expect(selects()).toHaveLength(24)
    const labels = (index: number) => (selects()[index]!.props('items') as { label: string }[]).map(item => item.label)
    expect(labels(0)).toEqual(['Sin cuenta', 'Caja tienda'])
    expect(labels(15)).toEqual(['Sin cuenta', 'Banco dólares'])
    expect(button('Guardar cuentas')!.attributes('disabled')).toBeDefined()
  })

  it('envía solo los cambios; quitar la cuenta manda null', async () => {
    await mount('Ingresos')
    selects()[0]!.vm.$emit('update:modelValue', 'none')
    selects()[15]!.vm.$emit('update:modelValue', BANCO)
    await vi.waitFor(() => expect(wrapper!.text()).toContain('2 cambios sin guardar'))
    await button('Guardar cuentas')!.trigger('click')
    await vi.waitFor(() => expect(body).toEqual({
      rules: [
        { direction: 'IN', paymentMethod: 'efectivo', currencyCode: 'MXN', cvrAccountId: null },
        { direction: 'OUT', paymentMethod: 'efectivo', currencyCode: 'USD', cvrAccountId: BANCO }
      ]
    }))
  })

  it('conserva los cambios y muestra el motivo si el servidor los rechaza', async () => {
    putError = 'La cuenta no existe o está inactiva en CVR.'
    await mount('Ingresos')
    selects()[1]!.vm.$emit('update:modelValue', CAJA)
    await vi.waitFor(() => expect(wrapper!.text()).toContain('1 cambio sin guardar'))
    await button('Guardar cuentas')!.trigger('click')
    await vi.waitFor(() => expect(wrapper!.text()).toContain(putError))
    expect(wrapper!.text()).toContain('1 cambio sin guardar')
  })

  it('avisa si la cuenta guardada ya no está disponible', async () => {
    response = { cvr: 'connected', accounts: [accounts[1]!], rules: [saved] }
    await mount('Esta cuenta ya no está disponible en CVR')
  })

  it.each([
    ['not_configured', 'La conexión con CVR no está configurada'],
    ['error', 'No se pudieron consultar las cuentas de CVR']
  ] as const)('con CVR en estado %s muestra lo guardado sin permitir cambios', async (cvr, title) => {
    response = { cvr, accounts: [], rules: [saved] }
    await mount(title)
    expect(selects().every(select => select.props('disabled'))).toBe(true)
    expect(wrapper!.text()).not.toContain('ya no está disponible')
  })

  it('sin cuentas ni reglas explica qué falta', async () => {
    response = { cvr: 'connected', accounts: [], rules: [] }
    await mount('CVR no tiene cuentas para Carolina Pinturas')
    expect(selects()).toHaveLength(0)
  })
})

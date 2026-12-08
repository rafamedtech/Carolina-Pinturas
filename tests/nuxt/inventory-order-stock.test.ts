// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#app'
import InventoryOrderStock from '~/components/inventory/InventoryOrderStock.vue'
import type { VueWrapper } from '@vue/test-utils'

const auth = vi.hoisted(() => ({ role: 'admin' }))
mockNuxtImport('useAuth', () => () => ({ user: { value: { role: auth.role } }, canWrite: { value: true } }))
let activationRequired = true
let wrapper: VueWrapper | undefined
registerEndpoint('/api/orders/in-delivery/inventory', () => ({ managed: true, activationRequired: false, warehouseId: null, dispatched: false, locked: true, movements: [], stocks: [] }))
registerEndpoint('/api/orders/activation-quote/inventory', () => ({ managed: true, activationRequired, warehouseId: null, dispatched: false, locked: false, movements: [], stocks: [] }))
afterEach(() => {
  wrapper?.unmount()
  clearNuxtData()
  activationRequired = true
  auth.role = 'admin'
})

describe('asignación de almacén del pedido', () => {
  it.each([['admin', true], ['mostrador', false], ['vendedor', false]])('%s ve «Asignar almacén»: %s', async (role, visible) => {
    auth.role = role
    wrapper = await mountSuspended(InventoryOrderStock, {
      props: { orderId: 'activation-quote', version: 1 },
      global: { stubs: { InventoryWarehousePicker: true, InventoryStockTable: true } }
    })
    await vi.waitFor(() => expect(wrapper?.text()).toContain('Inventario interno'))
    expect(wrapper.text().includes('Asignar almacén')).toBe(visible)
  })
})

describe('inventario de un pedido en reparto', () => {
  it('muestra la reserva y no permite cambiar el almacén', async () => {
    wrapper = await mountSuspended(InventoryOrderStock, {
      props: { orderId: 'in-delivery', version: 1 },
      global: { stubs: { InventoryWarehousePicker: true, InventoryStockTable: true } }
    })
    await vi.waitFor(() => expect(wrapper?.text()).toContain('Reservado en reparto'))
    expect(wrapper.text()).not.toContain('Asignar almacén')
  })
})

describe('inventario de una cotización con compuestos', () => {
  it('avisa que se puede operar sin descontar antes de activar y actualiza el aviso después', async () => {
    wrapper = await mountSuspended(InventoryOrderStock, {
      props: { orderId: 'activation-quote', version: 1 },
      global: { stubs: { InventoryWarehousePicker: true, InventoryStockTable: true } }
    })
    await vi.waitFor(() => expect(wrapper?.text()).toContain('Inventario pendiente de activación'))
    expect(wrapper.text()).toContain('Puedes crear, confirmar y surtir pedidos con productos compuestos')
    expect(wrapper.text()).toContain('Las existencias solo se reservarán o descontarán al operar el pedido con el inventario interno activado')
    expect(wrapper.text()).not.toContain('Histórico sin control interno')
    activationRequired = false
    await wrapper.setProps({ version: 2 })
    await vi.waitFor(() => expect(wrapper?.text()).not.toContain('Inventario pendiente de activación'))
  })
})

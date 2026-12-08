// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import OrderEditor from '~/components/orders/OrderEditor.vue'
import InventoryWarehousePicker from '~/components/inventory/InventoryWarehousePicker.vue'
import type { UserRole } from '~/types/siigo'

const auth = vi.hoisted(() => ({ role: 'admin' as UserRole }))
mockNuxtImport('useAuth', () => () => {
  const user = { id: 'user-1', name: 'Usuario', email: 'user@example.com', role: auth.role, repartidorId: null }
  return {
    user: { value: user },
    canWrite: { value: true },
    disabled: { value: false },
    fetchSession: vi.fn(async () => user)
  }
})

const MAIN = '4f1f0f1e-5c55-4d3b-9a3f-0b7a4f3c2a11'
const COUNTER = '8a3e3f0c-2b8e-4f4b-9b5e-6c3d2e1f0a22'
registerEndpoint('/api/orders/inventory-context', () => ({
  settings: { enabledAt: '2026-11-04T00:00:00.000Z', version: 2, defaultOrderWarehouseId: COUNTER },
  warehouses: [
    { id: MAIN, code: '1', name: 'Almacén principal', address: null, active: true, version: 1 },
    { id: COUNTER, code: '2', name: 'Mostrador', address: null, active: true, version: 1 }
  ]
}))
registerEndpoint('/api/siigo/customers', () => ({ results: [], pagination: { page: 1, page_size: 0, total_results: 0 } }))
registerEndpoint('/api/siigo/products', () => ({ results: [], pagination: { page: 1, page_size: 0, total_results: 0 } }))
registerEndpoint('/api/orders/statuses', () => [])
registerEndpoint('/api/repartidores', () => [])
registerEndpoint('/api/orders/tags', () => [])

let wrapper: VueWrapper | null = null
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  clearNuxtData()
})

describe('almacén de los pedidos', () => {
  it('un pedido nuevo de mostrador sale del almacén por omisión sin poder cambiarlo', async () => {
    auth.role = 'mostrador'
    wrapper = await mountSuspended(OrderEditor, { props: { mode: 'order', saleType: 'delivery' } })
    const picker = wrapper.findComponent(InventoryWarehousePicker)
    await vi.waitFor(() => {
      expect(picker.props('modelValue')).toBe(COUNTER)
      expect(wrapper!.find('[data-testid="warehouse-readonly"]').text()).toBe('2 · Mostrador')
    })
    expect(picker.props('readonly')).toBe(true)
    expect(wrapper.text()).toContain('Solo administración puede cambiar el almacén del pedido.')
  })

  it('administración ve el selector con el almacén por omisión ya elegido', async () => {
    auth.role = 'admin'
    wrapper = await mountSuspended(OrderEditor, { props: { mode: 'order', saleType: 'delivery' } })
    const picker = wrapper.findComponent(InventoryWarehousePicker)
    await vi.waitFor(() => expect(picker.props('modelValue')).toBe(COUNTER))
    expect(picker.props('readonly')).toBe(false)
    expect(wrapper.find('[data-testid="warehouse-readonly"]').exists()).toBe(false)
  })

  it('el modo de solo lectura muestra el almacén actual, un almacén inactivo o la falta de almacén', async () => {
    wrapper = await mountSuspended(InventoryWarehousePicker, { props: { modelValue: MAIN, readonly: true } })
    await vi.waitFor(() => expect(wrapper!.find('[data-testid="warehouse-readonly"]').text()).toBe('1 · Almacén principal'))
    await wrapper.setProps({ modelValue: '0b5c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d' })
    expect(wrapper.find('[data-testid="warehouse-readonly"]').text()).toBe('Almacén inactivo')
    await wrapper.setProps({ modelValue: '' })
    expect(wrapper.find('[data-testid="warehouse-readonly"]').text()).toBe('Sin almacén asignado')
  })
})

// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import OrderEditor from '~/components/orders/OrderEditor.vue'
import OrderHistoryPanel from '~/components/orders/OrderHistoryPanel.vue'
import OrderLinesTable from '~/components/orders/OrderLinesTable.vue'
import OrderProductAddModal from '~/components/orders/OrderProductAddModal.vue'
import type { SiigoProduct } from '~/types/siigo'

const { useAuthMock } = vi.hoisted(() => ({
  useAuthMock: vi.fn(() => {
    const user = {
      id: 'admin-1',
      name: 'Administrador',
      email: 'admin@example.com',
      role: 'admin' as const,
      repartidorId: null
    }
    return {
      user: { value: user },
      canWrite: { get value() { return true } },
      disabled: { value: false },
      fetchSession: vi.fn(async () => user)
    }
  })
}))

mockNuxtImport('useAuth', () => useAuthMock)

const product = {
  id: 'a5f82d29-09b5-43e9-a771-064a6e148172',
  code: 'PINTURA',
  name: 'Pintura de prueba',
  unit: 'Pieza'
} as unknown as SiigoProduct

registerEndpoint('/api/siigo/customers', () => ({
  results: [],
  pagination: { page: 1, page_size: 0, total_results: 0 }
}))
registerEndpoint('/api/siigo/products', () => ({
  results: [product],
  pagination: { page: 1, page_size: 1, total_results: 1 }
}))
registerEndpoint('/api/orders/statuses', () => [])
registerEndpoint('/api/repartidores', () => [])
registerEndpoint('/api/orders/tags', () => [])
registerEndpoint('/api/orders/with-history', () => ({
  id: 'with-history',
  version: 2,
  status: { key: 'ingresado', name: 'Ingresado' },
  isCounterSale: false,
  customer: { id: '6b6ceb28-b2eb-4b98-b3dd-26648a933c81' },
  orderDate: '2026-12-01',
  paymentStatus: 'pendiente',
  requiresInvoice: false,
  tags: [],
  discountType: 'porcentaje',
  discountValue: 0,
  total: 0,
  items: [],
  timeline: [{
    id: 'status-1',
    category: 'estado',
    title: 'Pedido ingresado',
    description: null,
    changes: [],
    actor: { name: 'Administrador', email: 'admin@example.com', role: 'admin' },
    at: '2026-12-01T18:00:00.000Z'
  }]
}))

let wrapper: VueWrapper | null = null

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  clearNuxtData()
})

describe('OrderEditor · agregar producto en modal e historial', () => {
  it('abre el modal desde el header de partidas y agrega la partida', async () => {
    wrapper = await mountSuspended(OrderEditor, { props: { mode: 'order', saleType: 'delivery' } })

    const table = wrapper.findComponent(OrderLinesTable)
    // El header de partidas ya no muestra el total; ahí vive el botón del modal.
    const addButton = table.findAll('button').find(button => button.text().trim() === 'Agregar producto')
    expect(addButton).toBeDefined()

    const modal = wrapper.findComponent(OrderProductAddModal)
    expect(modal.props('open')).toBe(false)
    await addButton!.trigger('click')
    expect(modal.props('open')).toBe(true)
    await vi.waitFor(() => expect(document.body.textContent).toContain('Busca un producto y agrégalo'))

    modal.vm.$emit('add', product, 2)
    await vi.waitFor(() => expect(table.text()).toContain('1 producto agregado'))
    // El modal sigue abierto para agregar más productos.
    expect(modal.props('open')).toBe(true)
  })

  it('no agrega un producto con un impuesto sin porcentaje y explica el motivo', async () => {
    wrapper = await mountSuspended(OrderEditor, { props: { mode: 'order', saleType: 'delivery' } })
    const table = wrapper.findComponent(OrderLinesTable)
    const modal = wrapper.findComponent(OrderProductAddModal)

    modal.vm.$emit('add', { ...product, taxes: [{ id: 1, name: 'IVA 16%' }] }, 1)
    await vi.waitFor(() => expect(useToast().toasts.value).toContainEqual(expect.objectContaining({
      color: 'error',
      description: 'El producto PINTURA tiene un impuesto sin porcentaje. Actualiza el producto desde Siigo antes de guardar el pedido.'
    })))
    expect(table.props('lines')).toEqual([])

    // IVA 0 % es válido.
    modal.vm.$emit('add', { ...product, taxes: [{ id: 2, name: 'IVA 0%', percentage: 0 }] }, 1)
    await vi.waitFor(() => expect(table.text()).toContain('1 producto agregado'))
  })

  it('en una cotización, el motivo del rechazo habla de la cotización', async () => {
    wrapper = await mountSuspended(OrderEditor, { props: { mode: 'quote', saleType: 'delivery' } })

    wrapper.findComponent(OrderProductAddModal).vm.$emit('add', { ...product, taxes: [{ id: 1 }] }, 1)
    await vi.waitFor(() => expect(useToast().toasts.value).toContainEqual(expect.objectContaining({
      color: 'error',
      description: 'El producto PINTURA tiene un impuesto sin porcentaje. Actualiza el producto desde Siigo antes de guardar la cotización.'
    })))
  })

  it('muestra el historial vacío en un pedido nuevo', async () => {
    wrapper = await mountSuspended(OrderEditor, { props: { mode: 'order', saleType: 'delivery' } })

    const history = wrapper.findComponent(OrderHistoryPanel)
    expect(history.text()).toContain('Historial del pedido')
    expect(history.text()).toContain('El historial aparecerá cuando guardes el pedido.')
  })

  it('muestra el historial del pedido al editar', async () => {
    wrapper = await mountSuspended(OrderEditor, { props: { orderId: 'with-history' } })

    await vi.waitFor(() => {
      const history = wrapper!.findComponent(OrderHistoryPanel)
      expect(history.text()).toContain('Pedido ingresado')
      expect(history.text()).toContain('Ver todos')
    })
  })
})

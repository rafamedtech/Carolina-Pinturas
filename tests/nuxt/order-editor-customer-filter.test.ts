// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'
import OrderEditor from '~/components/orders/OrderEditor.vue'
import OrderCustomerFields from '~/components/orders/OrderCustomerFields.vue'
import type { SiigoCustomer } from '~/types/siigo'

const { useAuthMock } = vi.hoisted(() => ({
  useAuthMock: vi.fn(() => {
    const user = { id: 'admin-1', name: 'Administrador', email: 'admin@example.com', role: 'admin' as const, repartidorId: null }
    return {
      user: { value: user },
      canWrite: { get value() { return true } },
      disabled: { value: false },
      fetchSession: vi.fn(async () => user)
    }
  })
}))

mockNuxtImport('useAuth', () => useAuthMock)

const regular: SiigoCustomer = { id: '70f666a5-a877-4db1-8be7-98c8878598a4', name: ['Cliente regular'], active: true }
const mostrador: SiigoCustomer = { id: '6b6ceb28-b2eb-4b98-b3dd-26648a933c81', name: ['MOSTRADOR', '.'], active: true }

registerEndpoint('/api/siigo/customers', () => ({
  results: [regular, mostrador],
  pagination: { page: 1, page_size: 2, total_results: 2 }
}))
registerEndpoint('/api/siigo/products', () => ({ results: [], pagination: { page: 1, page_size: 0, total_results: 0 } }))
registerEndpoint('/api/orders/statuses', () => [])
registerEndpoint('/api/repartidores', () => [])
registerEndpoint('/api/orders/tags', () => [])

const storedOrder = (id: string, status: string) => () => ({
  id, version: 1, status: { key: status, name: status },
  customer: { id: mostrador.id, name: 'MOSTRADOR' }, orderDate: '2026-10-15',
  paymentStatus: 'pendiente_pago', requiresInvoice: false, tags: [], isCounterSale: false,
  discountType: 'porcentaje', discountValue: 0, total: 0, items: []
})
registerEndpoint('/api/orders/historic-order', storedOrder('historic-order', 'confirmado'))
registerEndpoint('/api/orders/historic-quote', storedOrder('historic-quote', 'borrador'))
registerEndpoint('/api/orders/counter-customer', () => mostrador)

let wrapper: VueWrapper | null = null

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  clearNuxtData()
})

async function mountEditor(props: Record<string, unknown>) {
  wrapper = await mountSuspended(OrderEditor, { props })
  return wrapper.findComponent(OrderCustomerFields)
}

const ids = (customers: SiigoCustomer[]) => customers.map(customer => customer.id)

describe('OrderEditor · cliente MOSTRADOR', () => {
  let restoreRouterPush: (() => void) | null = null
  let pushSpy: ReturnType<typeof vi.fn> | null = null

  // Espía el push del router real (useNuxtApp().$router) sin reemplazar useRouter:
  // un mock global rompe el arranque del entorno de pruebas de Nuxt.
  async function spyRouterPush() {
    const Probe = defineComponent({
      setup() {
        const router = useNuxtApp().$router as unknown as { push: (to?: unknown) => Promise<unknown> }
        pushSpy = vi.fn(async () => undefined)
        const original = router.push.bind(router)
        router.push = pushSpy as unknown as () => Promise<unknown>
        restoreRouterPush = () => {
          router.push = original
        }
        return () => null
      }
    })
    const probe = await mountSuspended(Probe)
    probe.unmount()
  }

  afterEach(() => {
    restoreRouterPush?.()
    restoreRouterPush = null
    pushSpy = null
  })

  it.each([
    ['venta a domicilio', { saleType: 'delivery' }],
    ['pedido sin tipo', {}]
  ])('no lo ofrece en %s y conserva el botón de cambio', async (_caso, props) => {
    const fields = await mountEditor(props)

    await vi.waitFor(() => expect(ids(fields.props('customers'))).toEqual([regular.id]))
    expect(fields.text()).toContain('Cambiar a Mostrador')
  })

  it('no lo ofrece ni ofrece el botón de cambio en cotización', async () => {
    const fields = await mountEditor({ mode: 'quote' })

    await vi.waitFor(() => expect(ids(fields.props('customers'))).toEqual([regular.id]))
    expect(fields.text()).not.toContain('Cambiar a Mostrador')
  })

  it.each([
    ['venta a domicilio', { saleType: 'delivery' }],
    ['pedido sin tipo', {}]
  ])('«Cambiar a Mostrador» convierte en venta de mostrador desde %s', async (_caso, props) => {
    await spyRouterPush()
    const fields = await mountEditor(props)

    await vi.waitFor(() => expect(fields.text()).toContain('Cambiar a Mostrador'))
    const button = fields.findAll('button').find(item => item.text().includes('Cambiar a Mostrador'))
    await button!.trigger('click')

    await vi.waitFor(() => expect(pushSpy).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ tipo: 'mostrador' })
    })))
  })

  it.each(['historic-order', 'historic-quote'])('lo conserva al editar un pedido que ya lo usa (%s)', async (orderId) => {
    const fields = await mountEditor({ orderId })

    await vi.waitFor(() => {
      expect(fields.props('customerId')).toBe(mostrador.id)
      expect(ids(fields.props('customers'))).toContain(mostrador.id)
    })
  })

  it('lo descarta al volver atrás de una venta de mostrador a domicilio', async () => {
    const fields = await mountEditor({ saleType: 'counter' })

    // En venta de mostrador el cliente se fija por la ruta dedicada.
    await vi.waitFor(() => expect(fields.props('customerId')).toBe(mostrador.id))

    // Nuxt reutiliza el editor al cambiar solo ?tipo= (botón atrás del navegador).
    await wrapper!.setProps({ saleType: 'delivery' })
    await vi.waitFor(() => {
      expect(fields.props('customerId')).toBe('')
      expect(ids(fields.props('customers'))).toEqual([regular.id])
    })
  })
})

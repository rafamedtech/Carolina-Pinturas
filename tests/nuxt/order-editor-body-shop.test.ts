// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { readBody } from 'h3'
import { CustomerPicker } from '#components'
import CvrServiceOrderPicker from '~/components/orders/CvrServiceOrderPicker.vue'
import OrderCustomerFields from '~/components/orders/OrderCustomerFields.vue'
import OrderProductAddModal from '~/components/orders/OrderProductAddModal.vue'
import NewOrderPage from '~/pages/ventas/nuevo-pedido.vue'
import type { SiigoCustomer } from '~/types/siigo'
import type { CvrServiceOrderOption } from '~/utils/cvrServiceOrder'
import { createOrderSchema } from '../../server/utils/order-validation'

const { useAuthMock } = vi.hoisted(() => ({
  useAuthMock: vi.fn(() => {
    const user = {
      id: 'mostrador-1',
      name: 'Mostrador',
      email: 'mostrador@example.com',
      role: 'mostrador' as const,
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

const bodyShopCustomer: SiigoCustomer = {
  id: '1f0c3d1e-5f43-4f43-9d6f-2a8a0c1b7e10',
  name: ['CARROCERIA CVR'],
  active: true,
  phones: [{ number: '6641234567' }],
  address: {
    street: 'Calle Taller 10',
    city: {
      country_code: 'MX',
      state_code: '2',
      city_code: '4',
      city_name: 'Tijuana',
      state_name: 'Baja California'
    }
  },
  internal: {
    code: null,
    notes: null,
    tags: [],
    internal_orders: true,
    requires_invoice: false,
    cvr_workshop: 'carroceria',
    sync_status: 'synced',
    sync_version: 1,
    synced_at: '2026-12-10T00:00:00.000Z'
  }
}

const serviceOrder: CvrServiceOrderOption = {
  id: '8d4b7c1a-3e2f-4a5b-9c6d-7e8f9a0b1c2d',
  orderNumber: 'OTP-2026-0050',
  status: 'IN_PROGRESS',
  createdAt: '2026-12-09T18:00:00.000Z',
  workshop: { slug: 'carroceria', name: 'Carrocería' },
  customerName: 'Cliente del taller',
  vehicle: { make: 'Nissan', model: 'Versa', year: 2020, licensePlate: 'ABC-123' }
}

// Carrocería no descarga el catálogo de clientes: si el editor lo pidiera, esta ruta lo delataría.
const customersCatalog = vi.fn(() => ({
  results: [bodyShopCustomer],
  pagination: { page: 1, page_size: 1, total_results: 1 }
}))
registerEndpoint('/api/siigo/customers', customersCatalog)
registerEndpoint('/api/orders/body-shop-customer', () => bodyShopCustomer)
registerEndpoint('/api/siigo/products', () => ({
  results: [],
  pagination: { page: 1, page_size: 0, total_results: 0 }
}))
registerEndpoint('/api/orders/statuses', () => [])
registerEndpoint('/api/repartidores', () => [
  { id: '0b9a2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', nombre: 'MOSTRADOR', esMostrador: true, activo: true }
])
registerEndpoint('/api/orders/tags', () => [])
registerEndpoint('/api/cvr/service-orders', () => [serviceOrder])

const createOrder = vi.fn()
registerEndpoint('/api/orders', {
  method: 'POST',
  handler: async (event) => {
    const data = createOrderSchema.parse(await readBody(event))
    createOrder(data)
    return { id: 'body-shop-order', number: 200, status: { key: 'ingresado' } }
  }
})

let wrapper: VueWrapper | null = null

afterEach(() => {
  customersCatalog.mockClear()
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  clearNuxtData()
})

describe('Nuevo pedido · Carrocería', () => {
  it('une orden de trabajo e información general y crea el pedido sin método de pago', async () => {
    wrapper = await mountSuspended(NewOrderPage, {
      route: '/ventas/nuevo-pedido?tipo=carroceria&returnTo=/ventas?view=internos'
    })
    const fields = wrapper.findComponent(OrderCustomerFields)
    await vi.waitFor(() => expect(fields.props('customerId')).toBe(bodyShopCustomer.id))

    // Cliente fijo con su nombre, sin selector, y sin cargar el catálogo completo de Siigo.
    await vi.waitFor(() => expect(fields.text()).toContain('CARROCERIA CVR'))
    expect(fields.findComponent(CustomerPicker).exists()).toBe(false)
    expect(customersCatalog).not.toHaveBeenCalled()

    // El selector de OT vive dentro de la tarjeta de información general.
    expect(fields.findComponent(CvrServiceOrderPicker).exists()).toBe(true)
    const cardText = fields.text()
    expect(cardText).toContain('Orden de trabajo e información general')
    expect(cardText).not.toContain('Domicilio')
    expect(cardText).not.toContain('Teléfono')
    expect(cardText).not.toContain('Método de pago')

    wrapper.findComponent(CvrServiceOrderPicker).vm.$emit('update:modelValue', serviceOrder)
    wrapper.findComponent(OrderProductAddModal).vm.$emit('add', {
      id: 'a5f82d29-09b5-43e9-a771-064a6e148172', code: 'PINTURA', name: 'Pintura de prueba', unit: 'Pieza'
    }, 1)
    await nextTick()

    const review = wrapper.findAll('button').find(button => button.text().trim() === 'Revisar pedido')!
    await vi.waitFor(() => expect(review.element.disabled).toBe(false))
    await wrapper.find('form').trigger('submit')

    await vi.waitFor(() => expect(document.body.textContent).toContain('Resumen del pedido'))
    expect(document.body.textContent).toContain('OTP-2026-0050')
    expect(document.body.textContent).not.toContain('Método de pago')
    expect(document.body.textContent).not.toContain('Guardar y pagar')

    const save = [...document.body.querySelectorAll('button')]
      .find(button => button.textContent?.trim() === 'Guardar pedido')!
    save.click()

    await vi.waitFor(() => expect(createOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      customerId: bodyShopCustomer.id,
      cvrServiceOrderId: serviceOrder.id,
      paymentMethod: null,
      paymentDate: null
    })))
    expect(createOrder.mock.calls[0]![0]).not.toHaveProperty('initialPayment')
  })
})

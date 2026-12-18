// @vitest-environment nuxt
import { describe, expect, it } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, readBody } from 'h3'
import { USelectMenu } from '#components'
import OrderWorkshopJobCard from '~/components/orders/OrderWorkshopJobCard.vue'

// Trabajo del taller (OT de CVR) en pedidos internos de Carrocería.

const linked = {
  id: '3f2b6c1e-8a4d-4f7e-9b2a-1c5d7e9f0a12',
  folio: 'CAR-0007',
  vehicle: 'Nissan Versa 2020',
  plate: 'ABC123',
  customerName: 'Cliente Demo',
  linkedAt: '2026-12-09T20:00:00.000Z',
  linkedByEmail: 'mostrador@example.test'
}

describe('OrderWorkshopJobCard', () => {
  it('muestra el selector en pedidos del cliente de Carrocería', async () => {
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 1, cvrWorkshop: 'carroceria', cvrServiceOrder: null, canEdit: true }
    })
    expect(wrapper.findComponent(USelectMenu).exists()).toBe(true)
    expect(wrapper.text()).toContain('Sin orden de trabajo vinculada')
  })

  it('tras cambiar el cliente conserva el folio vinculado sin selector', async () => {
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 2, cvrWorkshop: null, cvrServiceOrder: linked, canEdit: true }
    })
    expect(wrapper.text()).toContain('CAR-0007')
    expect(wrapper.findComponent(USelectMenu).exists()).toBe(false)
  })

  it('sin permiso de escritura solo muestra el folio', async () => {
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 2, cvrWorkshop: 'carroceria', cvrServiceOrder: linked, canEdit: false }
    })
    expect(wrapper.text()).toContain('CAR-0007')
    expect(wrapper.findComponent(USelectMenu).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Quitar')
  })

  it('Quitar envía null con la versión y emite saved', async () => {
    let body: unknown
    registerEndpoint('/api/orders/pedido/cvr-order', {
      method: 'PATCH',
      handler: defineEventHandler(async (event) => {
        body = await readBody(event)
        return { id: 'pedido' }
      })
    })
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 4, cvrWorkshop: 'carroceria', cvrServiceOrder: linked, canEdit: true }
    })
    const quitar = wrapper.find('button[aria-label="Quitar vínculo con CAR-0007"]')
    expect(quitar.exists()).toBe(true)
    await quitar.trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(body).toEqual({ cvrServiceOrderId: null, version: 4 })
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('muestra vehículo y cliente del taller sin placas; sin copia muestra guiones', async () => {
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 1, cvrWorkshop: 'carroceria', cvrServiceOrder: linked, canEdit: false }
    })
    expect(wrapper.text()).toContain('Trabajo del taller')
    expect(wrapper.text()).toContain('Nissan Versa 2020')
    expect(wrapper.text()).toContain('Cliente Demo')
    expect(wrapper.text()).not.toContain('Placas')
    expect(wrapper.text()).not.toContain('ABC123')

    const legacy = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 1, cvrWorkshop: 'carroceria', cvrServiceOrder: { ...linked, vehicle: null, plate: null, customerName: null }, canEdit: false }
    })
    expect(legacy.text()).toContain('CAR-0007')
    expect(legacy.text()).not.toContain('Nissan')
  })
})

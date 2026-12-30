// @vitest-environment nuxt
import { describe, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, readBody } from 'h3'
import { USelectMenu } from '#components'
import OrderWorkshopJobCard from '~/components/orders/OrderWorkshopJobCard.vue'

// Trabajo del taller (OT de CVR) en pedidos internos de Carrocería.

const linked = {
  id: '3f2b6c1e-8a4d-4f7e-9b2a-1c5d7e9f0a12',
  folio: 'CAR-0007',
  vehicle: 'Nissan Versa 2020',
  unit: 'Unidad 12',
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

  it('sin vínculo, el selector dice «Seleccionar orden» y no hay Quitar', async () => {
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 1, cvrWorkshop: 'carroceria', cvrServiceOrder: null, canEdit: true }
    })
    expect(wrapper.text()).toContain('Seleccionar orden')
    expect(wrapper.text()).not.toContain('Quitar')
  })

  it('con vínculo y sin admin no hay selector ni Quitar', async () => {
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 2, cvrWorkshop: 'carroceria', cvrServiceOrder: linked, canEdit: true }
    })
    expect(wrapper.text()).toContain('CAR-0007')
    expect(wrapper.findComponent(USelectMenu).exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Quitar vínculo con CAR-0007"]').exists()).toBe(false)
  })

  it('con vínculo y admin muestra «Cambiar orden» y Quitar', async () => {
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 2, cvrWorkshop: 'carroceria', cvrServiceOrder: linked, canEdit: true, canChangeLinkedOrder: true }
    })
    expect(wrapper.findComponent(USelectMenu).exists()).toBe(true)
    expect(wrapper.text()).toContain('Cambiar orden')
    expect(wrapper.find('button[aria-label="Quitar vínculo con CAR-0007"]').exists()).toBe(true)
  })

  it('no muestra «Vinculada» ni el correo de quien vinculó', async () => {
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 2, cvrWorkshop: 'carroceria', cvrServiceOrder: linked, canEdit: true, canChangeLinkedOrder: true }
    })
    expect(wrapper.text()).not.toContain('Vinculada')
    expect(wrapper.text()).not.toContain('mostrador@example.test')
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
      props: { orderId: 'pedido', version: 4, cvrWorkshop: 'carroceria', cvrServiceOrder: linked, canEdit: true, canChangeLinkedOrder: true }
    })
    const quitar = wrapper.find('button[aria-label="Quitar vínculo con CAR-0007"]')
    expect(quitar.exists()).toBe(true)
    await quitar.trigger('click')
    await vi.waitFor(() => expect(wrapper.emitted('saved')).toBeDefined())
    expect(body).toEqual({ cvrServiceOrderId: null, version: 4 })
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('muestra Unidad, vehículo y cliente del taller; sin Unidad queda el vehículo y sin copia, guiones', async () => {
    const wrapper = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 1, cvrWorkshop: 'carroceria', cvrServiceOrder: linked, canEdit: false }
    })
    expect(wrapper.text()).toContain('Trabajo del taller')
    expect(wrapper.text()).toContain('Nissan Versa 2020')
    expect(wrapper.text()).toContain('Cliente Demo')
    expect(wrapper.text()).toContain('Unidad 12')
    expect(wrapper.text()).not.toContain('Placas')

    const withoutUnit = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 1, cvrWorkshop: 'carroceria', cvrServiceOrder: { ...linked, unit: null }, canEdit: false }
    })
    expect(withoutUnit.text()).toContain('Nissan Versa 2020')
    expect(withoutUnit.text()).not.toContain('·')

    const legacy = await mountSuspended(OrderWorkshopJobCard, {
      props: { orderId: 'pedido', version: 1, cvrWorkshop: 'carroceria', cvrServiceOrder: { ...linked, vehicle: null, unit: null, customerName: null }, canEdit: false }
    })
    expect(legacy.text()).toContain('CAR-0007')
    expect(legacy.text()).not.toContain('Nissan')
  })
})

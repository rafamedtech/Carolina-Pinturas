// @vitest-environment nuxt
import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { USelectMenu } from '#components'
import CvrServiceOrderPicker from '~/components/orders/CvrServiceOrderPicker.vue'
import InternalOrderTypeModal from '~/components/orders/InternalOrderTypeModal.vue'

// Pedido interno: modal de tipo y orden de trabajo obligatoria para Carrocería.

const serviceOrder = {
  id: '3f2b6c1e-8a4d-4f7e-9b2a-1c5d7e9f0a12',
  orderNumber: 'CAR-0007',
  status: 'IN_PROGRESS',
  createdAt: '2026-12-01T10:00:00.000Z',
  workshop: { slug: 'carroceria', name: 'Carrocería' },
  customerName: 'Cliente Demo',
  vehicle: { make: 'Nissan', model: 'Versa', year: 2020, unitAlias: 'Unidad 12' }
}

describe('CvrServiceOrderPicker', () => {
  it('sin orden avisa que es obligatoria', async () => {
    const wrapper = await mountSuspended(CvrServiceOrderPicker, { props: { modelValue: null } })
    expect(wrapper.findComponent(USelectMenu).exists()).toBe(true)
    expect(wrapper.text()).toContain('Es obligatoria para guardar el pedido')
  })

  it('con orden muestra Unidad, vehículo, cliente y folio, sin estado', async () => {
    const wrapper = await mountSuspended(CvrServiceOrderPicker, { props: { modelValue: serviceOrder } })
    expect(wrapper.text()).toContain('CAR-0007')
    expect(wrapper.text()).toContain('Nissan Versa 2020')
    expect(wrapper.text()).toContain('Unidad 12')
    expect(wrapper.text()).toContain('Cliente Demo')
    expect(wrapper.text()).not.toContain('Estado en CVR')
    expect(wrapper.text()).not.toContain('En proceso')
  })

  it('sin Unidad identifica la orden por marca, modelo y año', async () => {
    const wrapper = await mountSuspended(CvrServiceOrderPicker, {
      props: { modelValue: { ...serviceOrder, vehicle: { ...serviceOrder.vehicle, unitAlias: null } } }
    })
    expect(wrapper.text()).toContain('Nissan Versa 2020')
    expect(wrapper.text()).not.toContain('·')
    expect(wrapper.text()).not.toContain('null')
  })
})

describe('InternalOrderTypeModal', () => {
  it('ofrece cliente interno y Carrocería con su ruta', async () => {
    const wrapper = await mountSuspended(InternalOrderTypeModal, {
      props: { open: true, returnTo: '/ventas?view=internos' },
      attachTo: document.body
    })
    const links = [...document.body.querySelectorAll('a')].map((link) => {
      const url = new URL(link.getAttribute('href') ?? '', 'http://localhost')
      return { path: url.pathname, tipo: url.searchParams.get('tipo'), returnTo: url.searchParams.get('returnTo') }
    })
    expect(links).toEqual(expect.arrayContaining([
      { path: '/ventas/nuevo-pedido', tipo: 'interno', returnTo: '/ventas?view=internos' },
      { path: '/ventas/nuevo-pedido', tipo: 'carroceria', returnTo: '/ventas?view=internos' }
    ]))
    expect(document.body.textContent).toContain('Taller de Carrocería')
    wrapper.unmount()
  })
})

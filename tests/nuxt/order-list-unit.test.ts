// @vitest-environment nuxt
import { afterEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import type { VNode } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import OrderListCards from '~/components/orders/OrderListCards.vue'
import { useOrderListTable } from '~/composables/useOrderListTable'
import type { SalesOrderListItem } from '~/types/orders'

// CVR-22.1 · La lista «Internos» identifica el vehículo por su Unidad, con respaldo en marca, modelo y año.
type ServiceOrder = NonNullable<SalesOrderListItem['cvrServiceOrder']>

const linked: ServiceOrder = { folio: 'CAR-0007', vehicle: 'Nissan Versa 2020', unit: 'Unidad 12', customerName: 'Cliente Demo' }
const order = (cvrServiceOrder: ServiceOrder | null) => ({
  id: 'pedido', folio: 1, number: 'PED-1',
  status: { key: 'confirmado', label: 'Confirmado', color: 'primary', sortOrder: 1, isTerminal: false },
  customer: { id: 'carroceria', name: 'Carrocería CVR', rfc: null },
  orderDate: '2026-12-10', promisedDate: null, total: 100, itemCount: 0, paymentStatus: 'pendiente_pago', partidas: [],
  createdAt: '2026-12-10T12:00:00Z', updatedAt: '2026-12-10T12:00:00Z', cvrServiceOrder
}) as unknown as SalesOrderListItem

let wrapper: VueWrapper | undefined
afterEach(() => wrapper?.unmount())

const cases = [
  ['con Unidad', linked, 'Unidad 12'],
  ['sin Unidad usa el vehículo', { ...linked, unit: null }, 'Nissan Versa 2020'],
  ['sin Unidad ni vehículo', { ...linked, unit: null, vehicle: null }, '—']
] as const

describe('Unidad en la lista «Internos»', () => {
  it.each(cases)('tabla: %s', async (_name, serviceOrder, expected) => {
    let table!: ReturnType<typeof useOrderListTable>
    wrapper = await mountSuspended(defineComponent({
      setup() {
        table = useOrderListTable({ returnTo: '/ventas', internal: true })
        return () => h('div')
      }
    }))
    const column = table.columns.value.find(item => item.id === 'cvrVehicleUnit')
    const cell = (column?.cell as (context: unknown) => string | VNode)({ row: { original: order(serviceOrder) } })
    expect(typeof cell === 'string' ? cell : cell.children).toBe(expected)
  })

  it.each(cases)('tarjeta móvil: %s', async (_name, serviceOrder, expected) => {
    wrapper = await mountSuspended(OrderListCards, {
      props: { orders: [order(serviceOrder)], loading: false, returnTo: '/ventas', internal: true }
    })
    const text = wrapper.text()
    expect(text).toContain('Unidad')
    expect(text).toContain(expected)
    // El vehículo aparece una sola vez: junto a la Unidad o en su lugar.
    expect(text.split('Nissan Versa 2020')).toHaveLength(serviceOrder.vehicle ? 2 : 1)
  })

  it('un pedido interno sin orden de trabajo conserva su cliente', async () => {
    wrapper = await mountSuspended(OrderListCards, {
      props: { orders: [order(null)], loading: false, returnTo: '/ventas', internal: true }
    })
    expect(wrapper.text()).toContain('Carrocería CVR')
    expect(wrapper.text()).not.toContain('Unidad')
  })
})

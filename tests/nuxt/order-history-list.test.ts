// @vitest-environment nuxt
import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import OrderHistoryList from '~/components/orders/OrderHistoryList.vue'
import type { SalesOrderTimelineItem } from '~/types/orders'

const actor = { name: 'Ana', email: 'ana@example.com', role: 'mostrador' }

const entries: SalesOrderTimelineItem[] = [
  { id: 'status-1', category: 'estado', title: 'Pedido creado · Ingresado', description: null, changes: [], actor, at: '2026-12-10T18:00:00.000Z', status: { from: null, to: 'ingresado' } },
  {
    id: 'event-1',
    category: 'pedido',
    title: 'Pedido actualizado',
    description: null,
    changes: [
      { label: 'Observaciones', before: null, after: 'Entregar por la tarde' },
      { label: 'Esmalte · cantidad', before: '2', after: '3' },
      { label: 'Partida eliminada', before: 'Thinner × 1', after: null },
      { label: 'Total', before: '$232.00', after: '$300.00' }
    ],
    actor,
    at: '2026-12-10T18:10:00.000Z'
  },
  { id: 'payment-1', category: 'pago', title: 'Pago registrado · $500.00', description: null, changes: [], actor, at: '2026-12-10T18:20:00.000Z' },
  { id: 'status-2', category: 'estado', title: 'Ingresado → Surtido', description: 'Listo', changes: [], actor, at: '2026-12-10T20:30:00.000Z', status: { from: 'ingresado', to: 'surtido' } }
]

describe('historial del pedido', () => {
  it('muestra lo más reciente primero, el tiempo entre estados y antes → después', async () => {
    const wrapper = await mountSuspended(OrderHistoryList, { props: { entries } })
    const titles = wrapper.findAll('ol > li p.font-medium').map(node => node.text().replace(/\s+/g, ' '))
    expect(titles[0]).toBe('Ingresado → Surtido (3 h)')
    expect(titles.at(-1)).toBe('Pedido creado · Ingresado')
    expect(wrapper.text()).toContain('Esmalte · cantidad: antes: 2 → después: 3')
  })

  it('colapsa los cambios largos y los expande', async () => {
    const wrapper = await mountSuspended(OrderHistoryList, { props: { entries } })
    expect(wrapper.text()).not.toContain('Total: ')
    const more = wrapper.findAll('button').find(button => button.text() === 'Ver 1 cambio más')!
    expect(more.attributes('aria-expanded')).toBe('false')
    await more.trigger('click')
    expect(wrapper.text()).toContain('Total: ')
    expect(wrapper.text()).toContain('Ver menos')
  })

  it('filtra por categoría y vuelve a «Todo» si la categoría desaparece', async () => {
    const wrapper = await mountSuspended(OrderHistoryList, { props: { entries, filterable: true } })
    const pagos = wrapper.findAll('[role=group] button').find(button => button.text() === 'Pagos')!
    await pagos.trigger('click')
    expect(pagos.attributes('aria-pressed')).toBe('true')
    expect(wrapper.findAll('ol > li p.font-medium').map(node => node.text())).toEqual(['Pago registrado · $500.00'])

    await wrapper.setProps({ entries: entries.filter(entry => entry.category !== 'pago') })
    expect(wrapper.findAll('ol > li p.font-medium')).toHaveLength(3)
  })

  it('distingue historial vacío', async () => {
    const wrapper = await mountSuspended(OrderHistoryList, { props: { entries: [] } })
    expect(wrapper.text()).toContain('Sin cambios registrados.')
  })
})

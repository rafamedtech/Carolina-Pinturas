// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, defineComponent, h, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { ListTable } from '#components'
import OrderLinesTable from '~/components/orders/OrderLinesTable.vue'
import OrderDetailItems from '~/components/orders/OrderDetailItems.vue'
import type { SalesOrderItem } from '~/types/orders'

// Renderiza en "servidor" y luego hidrata el mismo HTML en el DOM, con el
// contexto de la app Nuxt del entorno de prueba (componentes globales,
// provides de Nuxt UI). Devuelve los errores de hidratación de Vue.
async function hydrationErrors(component: Component, props: Record<string, unknown>) {
  const nuxtVueApp = useNuxtApp().vueApp
  const createApp = () => {
    const app = createSSRApp({ render: () => h(component, props) })
    Object.assign(app._context.components, nuxtVueApp._context.components)
    Object.assign(app._context.directives, nuxtVueApp._context.directives)
    Object.assign(app._context.provides, nuxtVueApp._context.provides)
    Object.assign(app.config.globalProperties, nuxtVueApp.config.globalProperties)
    return app
  }

  const html = await renderToString(createApp())
  const container = document.createElement('div')
  container.innerHTML = html
  document.body.appendChild(container)

  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const app = createApp()
  try {
    app.mount(container)
    return [...error.mock.calls, ...warn.mock.calls]
      .map(args => String(args[0]))
      .filter(message => /hydration/i.test(message))
  } finally {
    error.mockRestore()
    warn.mockRestore()
    app.unmount()
    container.remove()
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('hidratación de las tablas de partidas', () => {
  // Una columna con `header: ''` hace que el SSR no emita nodo para el
  // encabezado y Vue pierda el cierre del fragmento del slot al hidratar
  // («Hydration completed but contains mismatches.» en /ventas/nuevo-pedido).
  it('OrderLinesTable hidrata sin mismatches con el pedido vacío', async () => {
    expect(await hydrationErrors(OrderLinesTable, {
      lines: [],
      total: 0,
      discountType: 'porcentaje',
      discountValue: 0,
      discountAmount: 0,
      grandTotal: 0
    })).toEqual([])
  })

  it('OrderDetailItems hidrata sin mismatches', async () => {
    const item: SalesOrderItem = {
      id: 'item-1',
      position: 1,
      productId: 'product-1',
      code: 'P-001',
      name: 'Pintura blanca',
      description: null,
      reference: null,
      unit: { code: 'PZA', name: 'Pieza' },
      quantity: 1,
      unitPrice: 100,
      discountType: 'porcentaje',
      discountValue: 0,
      discountPercentage: 0,
      discountAmount: 0,
      subtotal: 100,
      taxAmount: 8,
      total: 108,
      observations: null,
      priceHistory: []
    }

    expect(await hydrationErrors(OrderDetailItems, {
      orderId: 'order-1',
      currencyCode: 'MXN',
      version: 1,
      items: [item],
      deletable: true
    })).toEqual([])
  })

  // Control: confirma que el detector sigue viendo el defecto original. Va al
  // final porque Vue solo registra «Hydration completed but contains
  // mismatches.» la primera vez por módulo; si corriera antes, silenciaría a
  // las pruebas anteriores.
  it('detecta el mismatch de una columna con header vacío', async () => {
    const EmptyHeaderTable = defineComponent({
      setup: () => () => h(ListTable as Component, {
        data: [],
        columns: [{ accessorKey: 'name', header: 'Producto' }, { id: 'actions', header: '' }]
      })
    })
    expect(await hydrationErrors(EmptyHeaderTable, {})).not.toEqual([])
  })
})

// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import type { ComponentPublicInstance } from 'vue'
import { CustomerPicker, USelectMenu } from '#components'
import OrderCustomerFields from '~/components/orders/OrderCustomerFields.vue'
import CustomerCreateModal from '~/components/customers/CustomerCreateModal.vue'
import OrderDatePicker from '~/components/orders/OrderDatePicker.vue'
import type { SiigoCustomer } from '~/types/siigo'

const existingCustomer: SiigoCustomer = {
  id: 'existente-id',
  name: ['Pinturas', 'Centro'],
  rfc_id: 'PIN900101AB1',
  phones: [{ number: '5551234567' }],
  address: {
    street: 'Calle 5',
    city: {
      country_code: 'MX',
      state_code: '9',
      city_code: '1',
      city_name: 'Ciudad de México',
      state_name: 'CDMX'
    }
  }
}

const commercialNameCustomer: SiigoCustomer = {
  id: '048fac97-d25e-4724-bbea-c9c731c22656',
  name: [],
  commercial_name: 'INDUSTRIAS POLYPLASTIC LA FORTUNA',
  rfc_id: 'IPF1611092Z3'
}

const counterCustomer: SiigoCustomer = {
  id: 'mostrador-id',
  name: ['MOSTRADOR', '.'],
  rfc_id: 'XAXX010101000'
}

let wrapper: VueWrapper | null = null
type DisabledFieldWrapper = VueWrapper<ComponentPublicInstance<{
  disabled?: boolean
}>>
type TagFieldWrapper = VueWrapper<ComponentPublicInstance<{
  disabled?: boolean
  modelValue?: string[]
}>>

async function mountFields(options: {
  counterSale?: boolean
  customerId?: string
  lockOrderFields?: boolean
  showPaymentSelectors?: boolean
  tags?: string[]
  bodyShop?: boolean
  quoteMode?: boolean
} = {}) {
  wrapper = await mountSuspended(OrderCustomerFields, {
    props: {
      customers: [existingCustomer, commercialNameCustomer, counterCustomer],
      statuses: [],
      repartidores: [],
      tagOptions: [],
      loading: false,
      disabled: false,
      lockOrderFields: options.lockOrderFields || false,
      customerId: options.customerId || '',
      statusKey: 'borrador',
      repartidorId: '',
      orderDate: '2026-07-06',
      promisedDate: '',
      paymentStatus: 'pendiente_pago',
      paymentMethod: '',
      paymentDate: '',
      requiresInvoice: false,
      tags: options.tags || [],
      observations: '',
      counterSale: options.counterSale || false,
      quoteMode: options.quoteMode || false,
      showPaymentSelectors: options.showPaymentSelectors ?? true,
      ...(options.bodyShop
        ? { bodyShop: true, fixedCustomerName: 'Carrocería' }
        : {})
    },
    ...(options.bodyShop ? { slots: { lead: '<p>Selector de OT</p>' } } : {})
  })
  return wrapper
}

function customerSelect(mounted: VueWrapper) {
  // El primer USelectMenu del formulario es el selector de cliente.
  return mounted.findAllComponents(USelectMenu)[0] as unknown as DisabledFieldWrapper
}

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('OrderCustomerFields', () => {
  it('conserva visible la forma de pago de Siigo al editar un pedido', async () => {
    const mounted = await mountFields()
    await mounted.setProps({ paymentMethod: 'tarjeta_credito' })
    const field = mounted.findAllComponents({ name: 'UFormField' }).find(component => component.props('name') === 'paymentMethod')!
    const select = field.findComponent({ name: 'USelect' })
    expect(select.props('modelValue')).toBe('tarjeta_credito')
    expect(select.props('items')).toContainEqual({ label: 'Tarjeta de crédito', value: 'tarjeta_credito' })
  })

  it('muestra un cliente fijo y oculta buscador y contacto en una venta de mostrador', async () => {
    const mounted = await mountFields({
      counterSale: true,
      customerId: existingCustomer.id
    })

    expect(mounted.text()).toContain('Cliente')
    expect(mounted.text()).toContain('MOSTRADOR')
    expect(mounted.find('[placeholder="Buscar cliente"]').exists()).toBe(false)
    expect(mounted.text()).not.toContain('Teléfono')
    expect(mounted.text()).not.toContain('Domicilio')
    expect(mounted.text()).not.toContain('Repartidor')
    expect(mounted.text()).not.toContain('Fecha de pago')
    expect(mounted.text()).not.toContain('Fecha de entrega')
    expect(mounted.text()).not.toContain('Estado de pago')
    expect(mounted.text()).not.toContain('Requiere factura')
    expect(mounted.text()).not.toContain('Etiquetas')
    expect(mounted.findComponent(CustomerCreateModal).exists()).toBe(false)
  })

  it('une la orden de trabajo e información general sin contacto ni método de pago en Carrocería', async () => {
    const mounted = await mountFields({ bodyShop: true, customerId: existingCustomer.id })
    const text = mounted.text()

    expect(text).toContain('Orden de trabajo e información general')
    expect(text).toContain('Carrocería CVR')
    expect(text.indexOf('Selector de OT')).toBeLessThan(text.indexOf('Cliente'))
    expect(text).toContain('Fecha del pedido')
    expect(text).toContain('Etiquetas')
    expect(text).toContain('Observaciones')
    expect(text).not.toContain('Teléfono')
    expect(text).not.toContain('Domicilio')
    expect(text).not.toContain('Método de pago')
    expect(text).not.toContain('Repartidor')
    expect(text).not.toContain('Requiere factura')
  })

  it('muestra el cliente de Carrocería fijo, con texto de reserva, sin selector', async () => {
    const mounted = await mountFields({ bodyShop: true, customerId: '' })
    await mounted.setProps({ fixedCustomerName: undefined })

    expect(mounted.text()).toContain('Taller de Carrocería')
    expect(mounted.findComponent(CustomerPicker).exists()).toBe(false)
    expect(mounted.text()).not.toContain('Cambiar a Mostrador')
  })

  it('conserva teléfono, domicilio y método de pago fuera de Carrocería', async () => {
    const mounted = await mountFields({ customerId: existingCustomer.id })
    const text = mounted.text()

    expect(text).toContain('Información general')
    expect(text).not.toContain('Orden de trabajo e información general')
    expect(text).toContain('Teléfono')
    expect(text).toContain('Domicilio')
    expect(text).toContain('Método de pago')
  })

  it('oculta los selectores de pago sin ocultar la fecha de pago', async () => {
    const mounted = await mountFields({ showPaymentSelectors: false })

    expect(mounted.text()).toContain('Fecha de pago')
    expect(mounted.text()).not.toContain('Estado de pago')
    expect(mounted.text()).not.toContain('Método de pago')
  })

  it('ordena las fechas y el repartidor en las posiciones solicitadas', async () => {
    const mounted = await mountFields()
    const text = mounted.text()

    expect(text.indexOf('Fecha del pedido')).toBeLessThan(text.indexOf('Fecha de pago'))
    expect(text.indexOf('Fecha de pago')).toBeLessThan(text.indexOf('Fecha de entrega'))
    expect(text.indexOf('Fecha de entrega')).toBeLessThan(text.indexOf('Repartidor'))
  })

  it('mantiene editables las etiquetas al editar un pedido', async () => {
    const mounted = await mountFields({
      customerId: existingCustomer.id,
      lockOrderFields: true,
      tags: ['urgente']
    })

    const orderDatePicker = mounted.findAllComponents(OrderDatePicker)[0] as unknown as DisabledFieldWrapper

    expect(customerSelect(mounted).props('disabled')).toBe(true)
    expect(orderDatePicker.props('disabled')).toBe(true)
    expect(mounted.text()).not.toContain('Estado de pago')
    expect(mounted.text()).not.toContain('Método de pago')
    expect(mounted.text()).not.toContain('Facturación')
    expect(mounted.text()).not.toContain('Requiere factura')
    expect(mounted.text()).toContain('Etiquetas')
    const tagSelect = mounted.findAllComponents(USelectMenu)[1] as unknown as TagFieldWrapper
    expect(tagSelect?.props('disabled')).toBe(false)
    expect(tagSelect?.props('modelValue')).toEqual(['urgente'])
    expect(mounted.findComponent(CustomerCreateModal).exists()).toBe(false)
    expect(mounted.text()).not.toContain('Cambiar a Mostrador')
  })

  it('muestra al cliente de mostrador como MOSTRADOR, sin el punto', async () => {
    const mounted = await mountFields({ customerId: counterCustomer.id })

    expect(mounted.findComponent(CustomerPicker).props('items')).toContainEqual(
      expect.objectContaining({ label: 'MOSTRADOR', value: counterCustomer.id })
    )
  })

  it('conserva «Cambiar a Mostrador» cuando el selector no incluye al cliente MOSTRADOR', async () => {
    const mounted = await mountFields()
    await mounted.setProps({ customers: [existingCustomer], counterCustomerOption: counterCustomer })
    const button = mounted.findAll('button')
      .find(item => item.text().includes('Cambiar a Mostrador'))

    await button!.trigger('click')

    expect(mounted.emitted('counterCustomerSelected')).toEqual([[counterCustomer]])
  })

  it('selecciona al cliente MOSTRADOR desde la acción de cliente genérico', async () => {
    const mounted = await mountFields()
    const button = mounted.findAll('button')
      .find(item => item.text().includes('Cambiar a Mostrador'))

    expect(button).toBeTruthy()
    await button!.trigger('click')

    expect(mounted.emitted('update:customerId')).toEqual([['mostrador-id']])
    expect(mounted.emitted('counterCustomerSelected')).toEqual([[counterCustomer]])
  })

  it('oculta «Cambiar a Mostrador» en una cotización', async () => {
    const mounted = await mountFields({ quoteMode: true })

    expect(mounted.findAll('button').find(item => item.text().includes('Cambiar a Mostrador'))).toBeUndefined()
  })

  it('permite encontrar un cliente por su nombre comercial cuando la razón social viene vacía', async () => {
    const mounted = await mountFields()

    await customerSelect(mounted).find('[data-slot="base"]').trigger('click')
    await nextTick()

    const searchInput = await vi.waitFor(() => {
      const input = document.body.querySelector('[data-slot="content"] input')
      if (!(input instanceof HTMLInputElement)) throw new Error('El buscador del menú aún no aparece.')
      return input
    })

    searchInput.value = 'POLYPLASTIC'
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))

    await vi.waitFor(() => {
      const text = document.body.querySelector('[data-slot="content"]')?.textContent || ''
      if (!text.includes('INDUSTRIAS POLYPLASTIC LA FORTUNA')) {
        throw new Error(`Contenido actual: "${text}"`)
      }
    })

    expect(document.body.querySelector('[data-slot="content"]')?.textContent)
      .toContain('IPF1611092Z3')
  })

  it('habilita crear cliente incluso con coincidencias parciales, con position explícito', async () => {
    // `when: 'empty'` solo la muestra si el filtro no arroja NADA: un cliente
    // existente con nombre/RFC parecido la esconde y bloquea el alta. `always`
    // la deja disponible salvo que el texto sea un duplicado exacto.
    // `position` es obligatorio: en esta versión de Nuxt UI, createItemPosition
    // solo cae en "bottom" cuando createItem NO es objeto; con objeto sin
    // position explícito queda undefined y el ítem nunca se renderiza (ver el
    // siguiente test, que lo prueba contra el DOM real).
    const mounted = await mountFields()
    expect(customerSelect(mounted).props()).toMatchObject({
      createItem: { when: 'always', position: 'bottom' }
    })
  })

  it('muestra "Crear cliente" en el menú real aunque el texto coincida parcialmente con un cliente existente', async () => {
    // El cliente existente se llama "Pinturas Centro": buscar solo "Pinturas"
    // produce una coincidencia parcial. Con when:'empty' esto escondería la
    // opción de crear aunque no exista ningún cliente llamado solo "Pinturas".
    const mounted = await mountFields()

    await customerSelect(mounted).find('[data-slot="base"]').trigger('click')
    await nextTick()

    const searchInput = await vi.waitFor(() => {
      const input = document.body.querySelector('[data-slot="content"] input')
      if (!(input instanceof HTMLInputElement)) throw new Error('El buscador del menú aún no aparece.')
      return input
    })

    searchInput.value = 'Pinturas'
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))

    await vi.waitFor(() => {
      const text = document.body.querySelector('[data-slot="content"]')?.textContent || ''
      if (!text.includes('Crear cliente')) throw new Error(`Contenido actual: "${text}"`)
    })

    const content = document.body.querySelector('[data-slot="content"]')
    expect(content?.textContent).toContain('Pinturas Centro')
    expect(content?.textContent).toContain('Crear cliente')
    expect(content?.textContent).toContain('Pinturas')

    // La opción debe ser accionable (dos grupos: coincidencia + crear), no
    // solo texto decorativo.
    expect(content?.querySelectorAll('[role="group"]')).toHaveLength(2)

    const createOption = [...(content?.querySelectorAll('[role="option"]') || [])]
      .find(option => option.textContent?.includes('Crear cliente'))
    expect(createOption).toBeTruthy()

    createOption!.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
    createOption!.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }))
    await nextTick()

    const modal = mounted.findComponent(CustomerCreateModal)
    expect(modal.props('open')).toBe(true)
    expect(modal.props('initialName')).toBe('PINTURAS')
  })

  it('abre el modal de alta con el texto buscado al elegir crear', async () => {
    const mounted = await mountFields()

    customerSelect(mounted).vm.$emit('create', '  Nueva Pintura  ')
    await nextTick()

    const modal = mounted.findComponent(CustomerCreateModal)
    expect(modal.props('open')).toBe(true)
    expect(modal.props('initialName')).toBe('Nueva Pintura')
  })

  it('selecciona en el pedido al cliente recién creado y notifica al editor', async () => {
    const mounted = await mountFields()
    const created: SiigoCustomer = { id: 'nuevo-id', name: ['María', 'López'] }

    customerSelect(mounted).vm.$emit('create', 'María')
    await nextTick()
    mounted.findComponent(CustomerCreateModal).vm.$emit('created', created)
    await nextTick()

    expect(mounted.emitted('update:customerId')).toEqual([['nuevo-id']])
    expect(mounted.emitted('customerCreated')).toEqual([[created]])
  })

  it('no altera la selección del pedido mientras el alta no se complete', async () => {
    const mounted = await mountFields()

    customerSelect(mounted).vm.$emit('create', 'María')
    await nextTick()

    // El modal quedó abierto sin emitir `created` (p. ej. un error de Siigo):
    // los datos del pedido no deben cambiar.
    expect(mounted.findComponent(CustomerCreateModal).props('open')).toBe(true)
    expect(mounted.emitted('update:customerId')).toBeUndefined()
    expect(mounted.emitted('customerCreated')).toBeUndefined()
  })
})

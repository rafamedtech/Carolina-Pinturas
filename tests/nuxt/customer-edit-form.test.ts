// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import CustomerEditForm from '~/components/customers/CustomerEditForm.vue'
import type { SiigoCustomer } from '~/types/siigo'
import { SAT_FISCAL_REGIMES } from '~/utils/satFiscalRegimes'
import { siigoMexicoCityOptions } from '~/utils/siigoMexicoCities'
import { SIIGO_MEXICO_STATES } from '~/utils/siigoMexicoStates'

const customer: SiigoCustomer = {
  id: '6b6ceb28-b2eb-4b98-b3dd-26648a933c81',
  name: ['Pinturas Industriales SA de CV'],
  person_type: 'Moral',
  rfc_id: 'PIN900101AB1',
  active: true,
  commercial_name: 'Pinturas Industriales',
  fiscal_regime: '601',
  contacts: [{ email: 'ventas@example.com' }],
  phones: [{ number: '6641234567' }],
  address: {
    street: 'Calle 5',
    city: { country_code: 'US', state_code: '02', city_code: '004' }
  },
  internal: {
    code: 'CLI-001',
    notes: 'Cuenta de mayoreo',
    tags: ['mayoreo', 'crédito'],
    internal_orders: false,
    requires_invoice: true,
    sync_status: 'synced',
    sync_version: 1,
    synced_at: '2026-08-18T00:00:00.000Z'
  }
}

let wrapper: VueWrapper | null = null

function inputByLabel(text: string): HTMLInputElement | HTMLTextAreaElement {
  const label = wrapper?.findAll('label')
    .find(item => item.text().trim().startsWith(text))
  const id = label?.attributes('for')
  const input = id && wrapper?.element.querySelector(`[id="${id}"]`)
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) throw new Error(`No se encontró ${text}.`)
  return input
}

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('CustomerEditForm', () => {
  it('precarga PostgreSQL y emite el payload completo para guardar en ambos sistemas', async () => {
    wrapper = await mountSuspended(CustomerEditForm, {
      props: { customer, activeOverride: false }
    })

    expect(inputByLabel('Razón social').value).toBe('Pinturas Industriales SA de CV')
    expect(inputByLabel('Código interno').value).toBe('CLI-001')
    expect(inputByLabel('Etiquetas').value).toBe('mayoreo, crédito')
    const invoiceSwitch = wrapper.findAllComponents({ name: 'USwitch' })
      .find(component => component.props('label') === 'Requiere factura')
    expect(invoiceSwitch?.props('modelValue')).toBe(true)
    expect(wrapper.text()).toContain('601 · General de Ley Personas Morales')
    expect(wrapper.text()).toContain('2 · Baja California')
    expect(wrapper.text()).toContain('4 · Tijuana')
    expect(wrapper.text()).not.toContain('Código de país Siigo')
    expect(wrapper.text()).toContain('Información fiscal y de contacto')
    expect(wrapper.text()).toContain('Dirección')
    expect(wrapper.text()).not.toContain('Contacto y dirección')
    expect(wrapper.text()).toContain('Guardar cambios')
    expect(wrapper.text()).not.toContain('Guardar en Siigo y PostgreSQL')

    const cards = wrapper.findAllComponents({ name: 'UCard' })
    const fiscalAndContactCard = cards.find(card => card.text().includes('Información fiscal y de contacto'))
    const addressCard = cards.find(card => card.text().includes('Dirección'))
    const internalControlCard = cards.find(card => card.text().includes('Control interno'))
    expect(fiscalAndContactCard?.text()).toContain('Correo')
    expect(fiscalAndContactCard?.text()).toContain('Teléfono')
    expect(fiscalAndContactCard?.text()).toContain('Cliente activo')
    expect(fiscalAndContactCard?.text()).toContain('Requiere factura')
    expect(fiscalAndContactCard?.text()).not.toContain('Cliente activo en Siigo')
    expect(fiscalAndContactCard?.text()).not.toContain('Requiere factura por defecto')
    expect(fiscalAndContactCard?.text()).not.toContain('Facturación predeterminada')
    expect(fiscalAndContactCard?.text()).not.toContain('Activa Requiere factura al seleccionar este cliente en un pedido')
    expect(internalControlCard?.text()).not.toContain('Facturación predeterminada')
    const personTypeField = fiscalAndContactCard?.findAllComponents({ name: 'UFormField' })
      .find(field => field.props('name') === 'personType')
    const statusControls = fiscalAndContactCard?.find('[data-testid="customer-status-controls"]')
    expect(personTypeField?.element.parentElement).toBe(statusControls?.element.parentElement)
    const statusControlText = statusControls?.text() || ''
    expect(statusControlText.indexOf('Cliente activo'))
      .toBeLessThan(statusControlText.indexOf('Requiere factura'))
    expect(addressCard?.text()).not.toContain('Correo')
    expect(addressCard?.text()).not.toContain('Teléfono')

    const addressFields = addressCard?.findAllComponents({ name: 'UFormField' }) || []
    const addressFieldLabels = addressFields.map(field => field.props('label'))
    expect(addressFieldLabels.slice(6, 8)).toEqual(['Estado', 'Ciudad'])
    expect(addressFields.find(field => field.props('name') === 'cityCode')?.classes()).not.toContain('sm:col-span-2')

    const phoneInput = inputByLabel('Teléfono')
    expect(phoneInput.value).toBe('6641234567')
    expect(phoneInput.type).toBe('tel')
    expect(phoneInput.inputMode).toBe('numeric')
    expect(phoneInput.maxLength).toBe(10)

    await wrapper.find(`#${phoneInput.id}`).setValue('664a123-4567')
    expect(inputByLabel('Teléfono').value).toBe('6641234567')

    const longColony = 'Fraccionamiento Jardines del Valle Norte'
    await wrapper.find(`#${inputByLabel('Colonia').id}`).setValue(longColony)

    const selectMenus = wrapper.findAllComponents({ name: 'USelectMenu' })
    const fiscalRegimeSelect = selectMenus.find(component => component.props('items') === SAT_FISCAL_REGIMES)
    const stateSelect = selectMenus.find(component => component.props('items') === SIIGO_MEXICO_STATES)
    const citySelect = selectMenus.find(component => component.props('items')?.length === 5)
    if (!fiscalRegimeSelect || !stateSelect || !citySelect) throw new Error('No se encontraron los selectores fiscales y de ubicación.')

    expect(fiscalRegimeSelect.props('items')).toEqual(SAT_FISCAL_REGIMES)
    expect(fiscalRegimeSelect.props('valueKey')).toBe('value')
    expect(SAT_FISCAL_REGIMES).toHaveLength(19)
    expect(stateSelect.props('items')).toEqual(SIIGO_MEXICO_STATES)
    expect(stateSelect.props('valueKey')).toBe('value')
    expect(SIIGO_MEXICO_STATES).toHaveLength(32)
    expect(citySelect.props('items')).toEqual(siigoMexicoCityOptions('2'))
    expect(citySelect.props('modelValue')).toBe('4')

    wrapper.find('form').element.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))

    await vi.waitFor(() => {
      if (!wrapper?.emitted('submit')) throw new Error('Aún no se emite submit.')
    })

    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      personType: 'Moral',
      name: ['PINTURAS INDUSTRIALES SA DE CV'],
      fiscalRegime: '601',
      phone: '6641234567',
      active: false,
      internal: {
        code: 'CLI-001',
        notes: 'Cuenta de mayoreo',
        tags: ['mayoreo', 'crédito'],
        requiresInvoice: true
      },
      address: {
        street: 'Calle 5',
        colony: longColony,
        city: { countryCode: 'Mx', stateCode: '2', cityCode: '4' }
      }
    })
  })

  it('no envía el formulario cuando el teléfono no tiene 10 dígitos', async () => {
    wrapper = await mountSuspended(CustomerEditForm, {
      props: { customer }
    })

    const phoneInput = inputByLabel('Teléfono')
    await wrapper.find(`#${phoneInput.id}`).setValue('6641234')
    wrapper.find('form').element.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))

    await vi.waitFor(() => {
      expect(wrapper?.text()).toContain('Usa un número telefónico de 10 dígitos.')
    })
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  it.each([
    ['+52 (664) 123-4567', '5266412345', '5266412345'],
    ['', '', undefined]
  ])('normaliza y envía el teléfono %j', async (input, displayed, phone) => {
    wrapper = await mountSuspended(CustomerEditForm, { props: { customer } })

    const phoneInput = inputByLabel('Teléfono')
    await wrapper.find(`#${phoneInput.id}`).setValue(input)
    expect(phoneInput.value).toBe(displayed)

    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => {
      expect(wrapper?.emitted('submit')?.[0]?.[0]).toMatchObject({ phone })
    })
  })

  it('habilita guardar únicamente mientras existan cambios', async () => {
    wrapper = await mountSuspended(CustomerEditForm, {
      props: { customer }
    })

    const saveButton = wrapper.findAllComponents({ name: 'UButton' })
      .find(button => button.props('label') === 'Guardar cambios')
    if (!saveButton) throw new Error('No se encontró el botón Guardar cambios.')

    expect(saveButton.props('disabled')).toBe(true)

    const commercialNameInput = inputByLabel('Nombre comercial')
    await wrapper.find(`#${commercialNameInput.id}`).setValue('Nuevo nombre comercial')
    expect(saveButton.props('disabled')).toBe(false)

    await wrapper.find(`#${commercialNameInput.id}`).setValue(customer.commercial_name)
    expect(saveButton.props('disabled')).toBe(true)

    wrapper.find('form').element.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  it('actualiza las ciudades y limpia la selección al cambiar de estado', async () => {
    wrapper = await mountSuspended(CustomerEditForm, {
      props: { customer }
    })

    const selectMenus = wrapper.findAllComponents({ name: 'USelectMenu' })
    const stateSelect = selectMenus.find(component => component.props('items') === SIIGO_MEXICO_STATES)
    const citySelect = selectMenus.find(component => component.props('items')?.length === 5)
    if (!stateSelect || !citySelect) throw new Error('No se encontraron los selectores de ubicación.')

    expect(citySelect.props('modelValue')).toBe('4')
    expect(siigoMexicoCityOptions('9')).toContainEqual(expect.objectContaining({ value: '4' }))

    stateSelect.vm.$emit('update:modelValue', '2')
    await nextTick()
    expect(citySelect.props('modelValue')).toBe('4')

    stateSelect.vm.$emit('update:modelValue', '9')
    await nextTick()

    expect(citySelect.props('items')).toEqual(siigoMexicoCityOptions('9'))
    expect(citySelect.props('modelValue')).toBe('')
  })

  it('carga el domicilio de otro cliente sin limpiar la ciudad', async () => {
    wrapper = await mountSuspended(CustomerEditForm, { props: { customer } })

    await wrapper.setProps({
      customer: {
        ...customer,
        id: '7d679d4c-72d8-4fcc-a78c-cb2360562507',
        address: {
          street: 'Otra calle',
          city: { country_code: 'Mx', state_code: '09', city_code: '004' }
        }
      }
    })

    expect(inputByLabel('Calle').value).toBe('Otra calle')
    expect(wrapper.text()).toContain('9 · Ciudad de México')
    const citySelect = wrapper.findAllComponents({ name: 'USelectMenu' })
      .find(component => component.props('placeholder') === 'Selecciona una ciudad')
    expect(citySelect?.props('modelValue')).toBe('4')
    expect(wrapper.findAllComponents({ name: 'UButton' })
      .find(button => button.props('label') === 'Guardar cambios')?.props('disabled')).toBe(true)
  })

  describe('cliente sin factura', () => {
    const basicCustomer: SiigoCustomer = {
      id: '6b6ceb28-b2eb-4b98-b3dd-26648a933c81',
      name: ['JUAN', 'PÉREZ'],
      commercial_name: 'Pinturas Juan',
      person_type: 'Physical',
      rfc_id: 'XAXX010101000',
      active: true,
      contacts: [{ email: 'xaxx010101000@sincorreo.mx' }],
      phones: [{ number: '6641234567' }],
      address: {
        street: 'Calle 10 #123',
        colony: 'Centro',
        city: { country_code: 'Mx', state_code: '02', city_code: '004' }
      },
      internal: {
        tags: [],
        internal_orders: false,
        requires_invoice: false,
        sync_status: 'synced',
        sync_version: 1,
        synced_at: '2026-12-18T00:00:00.000Z'
      }
    }

    it('edita solo nombre, alias, teléfono y domicilio, sin datos fiscales', async () => {
      wrapper = await mountSuspended(CustomerEditForm, { props: { customer: basicCustomer, basicMode: true } })

      expect(inputByLabel('Nombre').value).toBe('JUAN PÉREZ')
      expect(inputByLabel('Alias').value).toBe('Pinturas Juan')
      expect(wrapper.text()).not.toContain('RFC')
      expect(wrapper.text()).not.toContain('Régimen fiscal')
      expect(wrapper.text()).not.toContain('Control interno')

      await wrapper.find(`#${inputByLabel('Alias').id}`).setValue('Pinturas Juan Centro')
      await wrapper.find('form').trigger('submit')

      await vi.waitFor(() => {
        if (!wrapper?.emitted('submit')) throw new Error('Aún no se emite submit.')
      })
      // Lo que no se edita se conserva: RFC genérico, correo sintético y ciudad.
      expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
        personType: 'Physical',
        name: ['JUAN', 'PÉREZ'],
        commercialName: 'Pinturas Juan Centro',
        rfcId: 'XAXX010101000',
        email: 'xaxx010101000@sincorreo.mx',
        phone: '6641234567',
        internal: { requiresInvoice: false },
        address: { street: 'Calle 10 #123', colony: 'Centro' }
      })
    })

    it('al editar solo el alias conserva el nombre y apellidos vigentes sin repartirlos de nuevo', async () => {
      wrapper = await mountSuspended(CustomerEditForm, {
        props: { customer: { ...basicCustomer, name: ['MARIA', 'DE LA CRUZ'] }, basicMode: true }
      })

      await wrapper.find(`#${inputByLabel('Alias').id}`).setValue('Pinturas Maria')
      await wrapper.find('form').trigger('submit')

      await vi.waitFor(() => {
        if (!wrapper?.emitted('submit')) throw new Error('Aún no se emite submit.')
      })
      expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
        name: ['MARIA', 'DE LA CRUZ'],
        commercialName: 'Pinturas Maria'
      })
    })

    it('al cambiar el domicilio lo guarda como texto libre en la calle', async () => {
      wrapper = await mountSuspended(CustomerEditForm, { props: { customer: basicCustomer, basicMode: true } })

      await wrapper.find(`#${inputByLabel('Domicilio').id}`).setValue('Blvd. Agua Caliente 500, Col. Hipódromo')
      await wrapper.find('form').trigger('submit')

      await vi.waitFor(() => {
        if (!wrapper?.emitted('submit')) throw new Error('Aún no se emite submit.')
      })
      expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
        address: {
          street: 'Blvd. Agua Caliente 500, Col. Hipódromo',
          colony: 'Centro',
          city: { stateCode: '02', cityCode: '004' }
        }
      })
    })

    it('avisa que Siigo Nube abrevia un domicilio de más de 20 caracteres, solo si se cambió', async () => {
      wrapper = await mountSuspended(CustomerEditForm, { props: { customer: basicCustomer, basicMode: true } })

      // El domicilio vigente (calle + colonia) supera 20 caracteres pero no se envía: sin aviso.
      expect(wrapper.find('[data-testid="street-limit-warning"]').exists()).toBe(false)

      await wrapper.find(`#${inputByLabel('Domicilio').id}`).setValue('BOULEVARD (BLVD.) MANUEL J. CLOUTHIER')

      const warning = wrapper.find('[data-testid="street-limit-warning"]')
      expect(warning.exists()).toBe(true)
      expect(warning.text()).toContain('20 caracteres')
      expect(warning.attributes('role')).toBe('status')
      expect(warning.text()).toContain('BLVD MAN. CLOUTHIER')

      // El aviso queda enlazado al textarea del domicilio con aria-describedby.
      const describedBy = wrapper.find(`#${inputByLabel('Domicilio').id}`).attributes('aria-describedby')
      expect(describedBy).toBeTruthy()
      expect(String(describedBy).split(/\s+/).some(id => wrapper!.find(`#${id}`).element.contains(warning.element)))
        .toBe(true)

      await wrapper.find(`#${inputByLabel('Domicilio').id}`).setValue('Calle 5')
      expect(wrapper.find('[data-testid="street-limit-warning"]').exists()).toBe(false)
    })
  })
  describe('proveedor con formulario completo', () => {
    const streetInput = () => wrapper!.find(`#${inputByLabel('Calle').id}`)

    it('avisa qué calle quedará en Siigo solo si se cambió y pasa de 20 caracteres', async () => {
      wrapper = await mountSuspended(CustomerEditForm, {
        props: { customer: { ...customer, address: { ...customer.address, street: 'BOULEVARD (BLVD.) MANUEL J. CLOUTHIER' } }, entityLabel: 'proveedor' }
      })

      // La calle vigente no se tocó: sin aviso aunque exceda 20 caracteres.
      expect(wrapper.find('[data-testid="street-limit-warning"]').exists()).toBe(false)
      expect(streetInput().attributes('aria-describedby')).toBeUndefined()

      await streetInput().setValue('AVENIDA REVOLUCION NUMERO UNO')
      const warning = wrapper.find('[data-testid="street-limit-warning"]')
      expect(warning.exists()).toBe(true)
      expect(warning.attributes('role')).toBe('status')
      expect(warning.text()).toContain('20 caracteres')
      expect(warning.text()).toContain('se guardará «')

      // El aviso queda enlazado al input de «Calle» con aria-describedby.
      const describedBy = streetInput().attributes('aria-describedby')
      expect(describedBy).toBeTruthy()
      expect(String(describedBy).split(/\s+/).some(id => wrapper!.find(`#${id}`).element.contains(warning.element)))
        .toBe(true)

      await streetInput().setValue('Calle 5')
      expect(wrapper.find('[data-testid="street-limit-warning"]').exists()).toBe(false)
      expect(streetInput().attributes('aria-describedby')).toBeUndefined()
    })

    it('«Requiere factura» queda deshabilitado con nota enlazada para un no-admin cuando ya es true', async () => {
      wrapper = await mountSuspended(CustomerEditForm, { props: { customer } })

      const invoiceSwitch = wrapper.findAllComponents({ name: 'USwitch' })
        .find(component => component.props('label') === 'Requiere factura')!
      const control = invoiceSwitch.find('[role="switch"]')
      const note = wrapper.find('[data-testid="invoice-requirement-locked"]')
      expect(control.attributes('disabled')).toBeDefined()
      expect(note.text()).toBe('Solo un administrador puede dejar de requerir factura.')
      // La nota vive en el slot #help de un campo con prop `help`: `aria-describedby`
      // (gestionado por Nuxt UI) apunta al contenedor que envuelve la nota.
      const describedById = control.attributes('aria-describedby')
      expect(describedById).toBeTruthy()
      expect(wrapper.find(`#${describedById}`).find('[data-testid="invoice-requirement-locked"]').exists()).toBe(true)
    })

    it('«Requiere factura» sigue editable si el valor inicial es false', async () => {
      const withoutInvoice = { ...customer, internal: { ...customer.internal!, requires_invoice: false } }
      wrapper = await mountSuspended(CustomerEditForm, { props: { customer: withoutInvoice } })

      const control = wrapper.findAllComponents({ name: 'USwitch' })
        .find(component => component.props('label') === 'Requiere factura')!.find('[role="switch"]')
      expect(control.attributes('disabled')).toBeUndefined()
      expect(wrapper.find('[data-testid="invoice-requirement-locked"]').exists()).toBe(false)
      expect(control.attributes('aria-describedby')).toBeUndefined()
    })
  })
})

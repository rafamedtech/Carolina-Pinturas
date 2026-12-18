// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { createError, defineEventHandler, readBody } from 'h3'
import type { VueWrapper } from '@vue/test-utils'
import CustomerCreateModal from '~/components/customers/CustomerCreateModal.vue'
import type { SiigoCustomer } from '~/types/siigo'

const existingCustomer: SiigoCustomer = {
  id: 'existente-id',
  name: ['Pinturas', 'Centro'],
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

let respond: (body: unknown) => SiigoCustomer | Promise<SiigoCustomer>
let receivedBody: unknown

registerEndpoint('/api/siigo/customers', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    receivedBody = await readBody(event)
    return respond(receivedBody)
  })
})

let wrapper: VueWrapper | null = null

async function mountModal() {
  wrapper = await mountSuspended(CustomerCreateModal, {
    props: {
      open: false,
      customers: [existingCustomer],
      initialName: 'María'
    }
  })
  await wrapper.setProps({ open: true })
  await vi.waitFor(() => {
    if (!document.body.querySelector('form')) throw new Error('El formulario del modal aún no aparece.')
  })
  return wrapper
}

function inputByLabel(text: string): HTMLInputElement | HTMLTextAreaElement {
  const label = [...document.body.querySelectorAll('label')]
    .find(item => item.textContent?.trim().startsWith(text))
  const input = label && document.getElementById(label.htmlFor)
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) {
    throw new Error(`No se encontró el campo "${text}".`)
  }
  return input
}

function fillInput(label: string, value: string) {
  const input = inputByLabel(label)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function selectRegime(mounted: VueWrapper, value: string) {
  const select = mounted.findAllComponents({ name: 'USelectMenu' })
    .find(component => component.props('placeholder') === 'Selecciona el régimen')
  if (!select) throw new Error('No se encontró el selector de régimen fiscal.')
  select.vm.$emit('update:modelValue', value)
}

async function enableInvoice() {
  if (document.body.textContent?.includes('Dirección fiscal')) return
  const toggle = document.body.querySelector('button[role="switch"]')
  if (!(toggle instanceof HTMLElement)) throw new Error('No se encontró el interruptor de factura.')
  toggle.click()
  await nextTick()
  await vi.waitFor(() => {
    if (!document.body.textContent?.includes('Dirección fiscal')) throw new Error('Aún no aparecen los datos fiscales.')
  })
}

async function submitForm() {
  const form = document.body.querySelector('form')!
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

async function fillBasicAndSubmit() {
  fillInput('Alias', 'Pinturas Maria')
  fillInput('Teléfono', '664 123 4567')
  fillInput('Domicilio', 'Calle 10 #123, Col. Centro')
  await nextTick()
  await submitForm()
}

async function fillAndSubmitValidForm(mounted: VueWrapper) {
  // El nombre llega prellenado desde initialName; al pedir factura se reparte en nombres y apellidos.
  await enableInvoice()
  selectRegime(mounted, '616')
  fillInput('Apellidos', 'López')
  fillInput('RFC', 'LOMA850101AB1')
  fillInput('Correo', 'contacto@pinturascentro.mx')
  fillInput('Código postal', '22000')
  fillInput('Calle', 'Av. Reforma 123')
  await nextTick()
  await submitForm()
}

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  receivedBody = undefined
})

describe('CustomerCreateModal', () => {
  it('crea un cliente sin factura con solo la información básica', async () => {
    const created: SiigoCustomer = { id: 'nuevo-id', name: ['MARÍA', '.'] }
    respond = () => created

    const mounted = await mountModal()
    expect(inputByLabel('Nombre').value).toBe('María')
    // Sin factura no se piden datos fiscales.
    expect(document.body.textContent).not.toContain('Régimen fiscal')
    expect(document.body.textContent).not.toContain('RFC')

    await fillBasicAndSubmit()
    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })

    expect(mounted.emitted('created')).toEqual([[created]])
    expect(mounted.emitted('update:open')?.at(-1)).toEqual([false])
    expect(receivedBody).toEqual({
      billingMode: 'basic',
      name: 'María',
      commercialName: 'Pinturas Maria',
      phone: '6641234567',
      domicilio: 'Calle 10 #123, Col. Centro'
    })
  })

  it('exige el domicilio del cliente sin factura y no envía la petición', async () => {
    const mounted = await mountModal()
    await submitForm()

    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('Escribe el domicilio.')) throw new Error('Aún no aparece el error.')
    })

    expect(receivedBody).toBeUndefined()
    expect(mounted.emitted('created')).toBeUndefined()
  })

  it('con factura reparte el nombre, pide los datos fiscales y crea el cliente regular', async () => {
    const created: SiigoCustomer = { id: 'nuevo-id', name: ['María', 'López'] }
    respond = () => created

    const mounted = await mountModal()
    await enableInvoice()
    expect(inputByLabel('Nombres').value).toBe('María')

    await fillAndSubmitValidForm(mounted)
    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })

    expect(mounted.emitted('created')).toEqual([[created]])
    expect(mounted.emitted('update:open')?.at(-1)).toEqual([false])
    // La ciudad se tomó de los clientes existentes y el payload usa el contrato interno.
    expect(receivedBody).toMatchObject({
      billingMode: 'invoice',
      personType: 'Physical',
      name: ['MARÍA', 'LÓPEZ'],
      rfcId: 'LOMA850101AB1',
      fiscalRegime: '616',
      email: 'contacto@pinturascentro.mx',
      internal: { requiresInvoice: true },
      address: {
        street: 'Av. Reforma 123',
        postalCode: '22000',
        city: { countryCode: 'MX', stateCode: '9', cityCode: '1' }
      }
    })
  })

  it('con factura exige el correo y no genera uno automático', async () => {
    const mounted = await mountModal()
    await enableInvoice()
    selectRegime(mounted, '616')
    fillInput('Apellidos', 'López')
    fillInput('RFC', 'LOMA850101AB1')
    fillInput('Código postal', '22000')
    fillInput('Calle', 'Av. Reforma 123')
    await nextTick()
    await submitForm()

    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('Escribe el correo del cliente.')) throw new Error('Aún no aparece el error.')
    })

    expect(receivedBody).toBeUndefined()
  })

  it('muestra el error de Siigo sin cerrar el modal ni perder lo capturado', async () => {
    respond = () => {
      throw createError({ statusCode: 400, statusMessage: 'El RFC no es válido según Siigo.' })
    }

    const mounted = await mountModal()
    await fillAndSubmitValidForm(mounted)

    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('No se pudo crear el cliente')) {
        throw new Error('Aún no aparece la alerta de error.')
      }
    })

    expect(document.body.textContent).toContain('El RFC no es válido según Siigo.')
    // El modal sigue abierto y conserva todos los datos capturados.
    expect(mounted.emitted('update:open')).toBeUndefined()
    expect(mounted.emitted('created')).toBeUndefined()
    expect(inputByLabel('Nombres').value).toBe('María')
    expect(inputByLabel('Apellidos').value).toBe('López')
    expect(inputByLabel('RFC').value).toBe('LOMA850101AB1')
    expect(inputByLabel('Calle').value).toBe('Av. Reforma 123')
  })
})

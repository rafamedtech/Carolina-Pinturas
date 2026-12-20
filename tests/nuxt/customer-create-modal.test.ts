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

let respond: (body: unknown) => (SiigoCustomer & { existing?: boolean }) | Promise<SiigoCustomer & { existing?: boolean }>
let receivedBody: unknown
let requestCount = 0

registerEndpoint('/api/siigo/customers', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    requestCount += 1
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
  requestCount = 0
  useToast().clear()
})

const duplicateConflict = () => createError({
  statusCode: 409,
  statusMessage: 'Ya hay clientes con ese nombre.',
  data: {
    code: 'possible_duplicate',
    candidates: [{ id: 'otro', name: 'MARÍA LÓPEZ', commercialName: 'Pinturas Lupe', phone: '6649999999' }]
  }
})

function confirmButton() {
  return [...document.body.querySelectorAll('button')]
    .find(button => button.textContent?.includes('Crear de todos modos'))
}

async function waitForDuplicateWarning() {
  await vi.waitFor(() => {
    if (!confirmButton()) throw new Error('Aún no aparece la advertencia de duplicado.')
  })
}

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

  it('si el cliente ya existía avisa y selecciona el existente sin la marca existing', async () => {
    respond = () => ({ id: 'ya-existe', name: ['MARÍA', '.'], existing: true })

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })

    expect(mounted.emitted('created')).toEqual([[{ id: 'ya-existe', name: ['MARÍA', '.'] }]])
    expect(mounted.emitted('update:open')?.at(-1)).toEqual([false])
  })

  it('ante un 409 muestra los candidatos y «Crear de todos modos» reenvía confirmDuplicate', async () => {
    const created: SiigoCustomer = { id: 'nuevo-id', name: ['MARÍA', '.'] }
    let calls = 0
    respond = () => {
      calls += 1
      if (calls === 1) {
        throw createError({
          statusCode: 409,
          statusMessage: 'Ya hay clientes con ese nombre.',
          data: {
            code: 'possible_duplicate',
            candidates: [{ id: 'otro', name: 'MARÍA LÓPEZ', commercialName: 'Pinturas Lupe', phone: '6649999999' }]
          }
        })
      }
      return created
    }

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('Ya hay clientes con ese nombre')) throw new Error('Aún no aparece la advertencia.')
    })

    expect(document.body.textContent).toContain('MARÍA LÓPEZ')
    expect(document.body.textContent).toContain('Pinturas Lupe')
    expect(document.body.textContent).toContain('6649999999')
    expect(document.body.textContent).not.toContain('No se pudo crear el cliente')
    expect(receivedBody).not.toHaveProperty('confirmDuplicate')
    expect(mounted.emitted('created')).toBeUndefined()

    const confirm = confirmButton()
    if (!confirm) throw new Error('No se encontró «Crear de todos modos».')
    confirm.click()

    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })
    expect(receivedBody).toMatchObject({ billingMode: 'basic', confirmDuplicate: true })
    expect(mounted.emitted('created')).toEqual([[created]])
  })

  it('el aviso de un cliente existente usa texto informativo y no el de creación', async () => {
    respond = () => ({ id: 'ya-existe', name: ['MARÍA', '.'], existing: true })

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })

    const [toast] = useToast().toasts.value
    expect(toast).toMatchObject({
      title: 'Ya existía; se usó el cliente existente',
      color: 'info',
      description: 'MARÍA ya está en el catálogo.'
    })
  })

  it('un alta nueva usa el aviso de éxito', async () => {
    respond = () => ({ id: 'nuevo-id', name: ['MARÍA', '.'] })

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })

    expect(useToast().toasts.value[0]).toMatchObject({ title: 'Cliente creado en Siigo', color: 'success' })
  })

  it('el reenvío confirmado conserva el resto del payload', async () => {
    let calls = 0
    respond = () => {
      calls += 1
      if (calls === 1) throw duplicateConflict()
      return { id: 'nuevo-id', name: ['MARÍA', '.'] }
    }

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await waitForDuplicateWarning()
    const firstBody = receivedBody
    confirmButton()!.click()
    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })

    expect(receivedBody).toEqual({ ...(firstBody as object), confirmDuplicate: true })
    expect(receivedBody).toMatchObject({
      billingMode: 'basic',
      name: 'María',
      commercialName: 'Pinturas Maria',
      phone: '6641234567',
      domicilio: 'Calle 10 #123, Col. Centro'
    })
  })

  it('la advertencia sigue visible mientras se reenvía y el botón queda cargando', async () => {
    let calls = 0
    let finish!: (customer: SiigoCustomer) => void
    respond = () => {
      calls += 1
      if (calls === 1) throw duplicateConflict()
      return new Promise<SiigoCustomer>((resolve) => {
        finish = resolve
      })
    }

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await waitForDuplicateWarning()
    confirmButton()!.click()
    await vi.waitFor(() => {
      if (requestCount < 2) throw new Error('Aún no se reenvía.')
    })

    expect(confirmButton()).toBeDefined()
    expect(document.body.textContent).toContain('MARÍA LÓPEZ')
    expect(confirmButton()!.disabled).toBe(true)

    finish({ id: 'nuevo-id', name: ['MARÍA', '.'] })
    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })
    expect(confirmButton()).toBeUndefined()
  })

  it('un doble clic en «Crear de todos modos» envía una sola confirmación', async () => {
    let calls = 0
    let finish!: (customer: SiigoCustomer) => void
    respond = () => {
      calls += 1
      if (calls === 1) throw duplicateConflict()
      return new Promise<SiigoCustomer>((resolve) => {
        finish = resolve
      })
    }

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await waitForDuplicateWarning()
    const confirm = confirmButton()!
    confirm.click()
    confirm.click()
    await vi.waitFor(() => {
      if (requestCount < 2) throw new Error('Aún no se reenvía.')
    })
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(requestCount).toBe(2)
    finish({ id: 'nuevo-id', name: ['MARÍA', '.'] })
    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })
    expect(mounted.emitted('created')).toHaveLength(1)
  })

  it('editar un campo tras el 409 oculta la advertencia y descarta la confirmación', async () => {
    let calls = 0
    respond = () => {
      calls += 1
      if (calls <= 2) throw duplicateConflict()
      return { id: 'nuevo-id', name: ['MARÍA', '.'] }
    }

    await mountModal()
    await fillBasicAndSubmit()
    await waitForDuplicateWarning()

    fillInput('Alias', 'Otro alias')
    await vi.waitFor(() => {
      if (confirmButton()) throw new Error('La advertencia sigue visible.')
    })

    // El envío normal que sigue no arrastra confirmDuplicate.
    await submitForm()
    await vi.waitFor(() => {
      if (requestCount < 2) throw new Error('Aún no se envía.')
    })
    expect(receivedBody).not.toHaveProperty('confirmDuplicate')
  })

  it.each([
    ['rate_limited', 'Alcanzaste el límite de 30 clientes nuevos por hora. Intenta más tarde.'],
    ['busy', 'Hay otra alta en curso, intenta en unos segundos.']
  ])('429 %s: muestra el mensaje en la alerta de error, sin candidatos ni botón de confirmar', async (code, message) => {
    respond = () => {
      throw createError({ statusCode: 429, statusMessage: message, data: { code } })
    }

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('No se pudo crear el cliente')) throw new Error('Aún no aparece el error.')
    })

    expect(document.body.textContent).toContain(message)
    expect(document.body.textContent).not.toContain('Ya hay clientes con ese nombre')
    expect(confirmButton()).toBeUndefined()
    expect(mounted.emitted('created')).toBeUndefined()
    expect(inputByLabel('Domicilio').value).toBe('Calle 10 #123, Col. Centro')
  })

  it('409 busy (otra alta con el mismo nombre) se muestra como error, no como duplicado', async () => {
    respond = () => {
      throw createError({
        statusCode: 409,
        statusMessage: 'Hay otra alta con ese nombre en curso, intenta en unos segundos.',
        data: { code: 'busy' }
      })
    }

    await mountModal()
    await fillBasicAndSubmit()
    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('No se pudo crear el cliente')) throw new Error('Aún no aparece el error.')
    })

    expect(document.body.textContent).toContain('Hay otra alta con ese nombre en curso')
    expect(confirmButton()).toBeUndefined()
  })

  it('el modo con factura nunca envía confirmDuplicate aunque antes hubiera una advertencia', async () => {
    let calls = 0
    respond = () => {
      calls += 1
      if (calls === 1) throw duplicateConflict()
      return { id: 'nuevo-id', name: ['María', 'López'] }
    }

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await waitForDuplicateWarning()

    await enableInvoice()
    await vi.waitFor(() => {
      if (confirmButton()) throw new Error('La advertencia sigue visible.')
    })
    await fillAndSubmitValidForm(mounted)
    await vi.waitFor(() => {
      if (!mounted.emitted('created')) throw new Error('Aún no se emite created.')
    })

    expect(receivedBody).toMatchObject({ billingMode: 'invoice' })
    expect(receivedBody).not.toHaveProperty('confirmDuplicate')
  })

  it('la advertencia es un alert accesible con el foco y el botón en sus acciones', async () => {
    respond = () => {
      throw duplicateConflict()
    }

    await mountModal()
    await fillBasicAndSubmit()
    await waitForDuplicateWarning()

    const alert = document.body.querySelector('[role="alert"][tabindex="-1"]')
    expect(alert).not.toBeNull()
    expect(alert!.textContent).toContain('Ya hay clientes con ese nombre')
    expect(alert!.contains(confirmButton()!)).toBe(true)
    await vi.waitFor(() => {
      if (document.activeElement !== alert) throw new Error('El foco aún no está en la advertencia.')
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

// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { createError, defineEventHandler, readBody } from 'h3'
import type { VueWrapper } from '@vue/test-utils'
import CustomerCreateModal from '~/components/customers/CustomerCreateModal.vue'
import type { SiigoCustomer } from '~/types/siigo'
import { flushRequests } from '../support/requests'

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
    await flushRequests()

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
    ['busy', 'Hay otra alta en curso, intenta en unos segundos.'],
    ['failed_attempts', 'Hubo 5 intentos fallidos seguidos al crear clientes. Revisa los datos, confirma en Siigo si algún cliente ya se creó y vuelve a intentar en 10 minutos.']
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

  it.each([504, 502])('%s siigo_unconfirmed: avisa con título neutro (no dice que no se creó), conserva el formulario y no ofrece confirmar duplicado', async (statusCode) => {
    const message = 'Siigo no confirmó el alta del cliente. Antes de reintentar, verifica en Siigo si ya se creó (búscalo por nombre); si existe, usa Actualizar para traerlo y no lo vuelvas a crear.'
    respond = () => {
      throw createError({ statusCode, statusMessage: message, data: { code: 'siigo_unconfirmed' } })
    }

    const mounted = await mountModal()
    await fillBasicAndSubmit()
    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('Siigo no confirmó el alta')) throw new Error('Aún no aparece el aviso.')
    })

    expect(document.body.textContent).toContain(message)
    expect(document.body.textContent).not.toContain('No se pudo crear el cliente')
    expect(confirmButton()).toBeUndefined()
    expect(mounted.emitted('created')).toBeUndefined()
    expect(inputByLabel('Domicilio').value).toBe('Calle 10 #123, Col. Centro')
  })

  describe('conciliación pendiente (Siigo creó el cliente y no se guardó aquí)', () => {
    const pending = (data: object) => createError({
      statusCode: 500,
      statusMessage: 'Siigo guardó el cliente, pero PostgreSQL no pudo guardar sus preferencias internas.',
      data
    })
    const finishButton = () => [...document.body.querySelectorAll('button')]
      .find(button => button.textContent?.includes('Terminar de guardar'))

    async function waitForText(text: string) {
      await vi.waitFor(() => {
        if (!document.body.textContent?.includes(text)) throw new Error(`Aún no aparece «${text}».`)
      })
    }

    it('con ID: lo dice y «Terminar de guardar» reenvía los mismos datos y selecciona el cliente', async () => {
      respond = () => {
        throw pending({ siigoCustomerId: 'creado', synchronization: 'pending' })
      }
      const mounted = await mountModal()
      await fillBasicAndSubmit()
      await waitForText('El cliente ya está en Siigo, falta guardarlo aquí')
      expect(document.body.textContent).not.toContain('No se pudo crear el cliente')
      const firstBody = receivedBody

      respond = () => ({ id: 'creado', name: ['MARÍA', '.'], existing: true })
      finishButton()!.click()
      await vi.waitFor(() => {
        if (!mounted.emitted('created')) throw new Error('Aún no se emite el cliente.')
      })

      expect(requestCount).toBe(2)
      expect(receivedBody).toEqual(firstBody)
      expect(mounted.emitted('created')![0]![0]).toMatchObject({ id: 'creado' })
    })

    it('cambiar los datos retira el aviso: ya no es la misma alta', async () => {
      respond = () => {
        throw pending({ siigoCustomerId: 'creado', synchronization: 'pending' })
      }
      await mountModal()
      await fillBasicAndSubmit()
      await waitForText('El cliente ya está en Siigo')
      await vi.waitFor(() => {
        if (finishButton()?.disabled !== false) throw new Error('Aún se está guardando.')
      })

      fillInput('Nombre', 'Otra persona')
      await vi.waitFor(() => {
        if (finishButton()) throw new Error('El aviso sigue visible.')
      })
    })

    it('sin ID: pide verificar en Siigo y no ofrece terminar de guardar', async () => {
      respond = () => {
        throw pending({ synchronization: 'pending' })
      }
      await mountModal()
      await fillBasicAndSubmit()
      await waitForText('Siigo no confirmó el alta')

      expect(finishButton()).toBeUndefined()
      expect(document.body.textContent).not.toContain('No se pudo crear el cliente')
    })

    it('el aviso de conciliación recibe el foco (puede quedar bajo el scroll del modal)', async () => {
      respond = () => {
        throw pending({ siigoCustomerId: 'creado', synchronization: 'pending' })
      }
      await mountModal()
      await fillBasicAndSubmit()
      await waitForText('El cliente ya está en Siigo, falta guardarlo aquí')
      await vi.waitFor(() => {
        const alert = [...document.body.querySelectorAll('[role="alert"]')]
          .find(element => element.textContent?.includes('Terminar de guardar'))
        if (document.activeElement !== alert) throw new Error('El aviso aún no tiene el foco.')
      })
    })
  })

  it('tras siigo_unconfirmed un reenvío sale limpio (sin confirmDuplicate) y el título vuelve al normal con otro error', async () => {
    respond = () => {
      throw createError({ statusCode: 504, statusMessage: 'Siigo no confirmó el alta del cliente. Verifica en Siigo.', data: { code: 'siigo_unconfirmed' } })
    }

    await mountModal()
    await fillBasicAndSubmit()
    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('Siigo no confirmó el alta')) throw new Error('Aún no aparece el aviso.')
    })

    respond = () => {
      throw createError({ statusCode: 400, statusMessage: 'El campo name es obligatorio', data: { code: 'siigo_rejected' } })
    }
    await submitForm()
    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('No se pudo crear el cliente')) throw new Error('Aún no cambia el título.')
    })

    expect(requestCount).toBe(2)
    expect(receivedBody).not.toHaveProperty('confirmDuplicate')
    expect(document.body.textContent).not.toContain('Siigo no confirmó el alta')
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

  it('no ofrece «Requiere factura» ni campos fiscales y remite a Siigo', async () => {
    await mountModal()

    expect(document.body.querySelector('button[role="switch"]')).toBeNull()
    for (const text of ['Requiere factura', 'RFC', 'Régimen fiscal', 'Dirección fiscal', 'Correo', 'Código postal']) {
      expect(document.body.textContent, text).not.toContain(text)
    }
    expect(document.body.textContent).toContain('Si el cliente factura, créalo en Siigo y pulsa Actualizar.')
  })

  it('muestra el error del servidor sin cerrar el modal ni perder lo capturado', async () => {
    respond = () => {
      throw createError({ statusCode: 400, statusMessage: 'Siigo rechazó el domicilio.' })
    }

    const mounted = await mountModal()
    await fillBasicAndSubmit()

    await vi.waitFor(() => {
      if (!document.body.textContent?.includes('No se pudo crear el cliente')) {
        throw new Error('Aún no aparece la alerta de error.')
      }
    })

    expect(document.body.textContent).toContain('Siigo rechazó el domicilio.')
    // El modal sigue abierto y conserva todos los datos capturados.
    expect(mounted.emitted('update:open')).toBeUndefined()
    expect(mounted.emitted('created')).toBeUndefined()
    expect(inputByLabel('Nombre').value).toBe('María')
    expect(inputByLabel('Alias').value).toBe('Pinturas Maria')
    expect(inputByLabel('Domicilio').value).toBe('Calle 10 #123, Col. Centro')
  })
})

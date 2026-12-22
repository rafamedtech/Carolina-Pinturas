// @vitest-environment nuxt
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { createError, defineEventHandler, readBody } from 'h3'
import { defineComponent, h, shallowRef } from 'vue'
import { UDashboardGroup } from '#components'
import type { VueWrapper } from '@vue/test-utils'
import CustomerDetail from '~/pages/clientes/[id].vue'
import type { SiigoCustomer } from '~/types/siigo'

// Reactivo: un cambio de rol a mitad de la prueba (sesión vieja) debe reevaluar los controles.
const { authUser } = await vi.hoisted(async () => {
  const { shallowRef: ref } = await import('vue')
  return { authUser: ref<{ role: string }>({ role: 'admin' }) }
})
mockNuxtImport('useAuth', () => () => ({
  user: authUser,
  canWrite: shallowRef(true),
  disabled: { value: false },
  fetchSession: async () => authUser.value
}))

const ID = '6b6ceb28-b2eb-4b98-b3dd-26648a933c81'

function internal(overrides: Partial<NonNullable<SiigoCustomer['internal']>> = {}): NonNullable<SiigoCustomer['internal']> {
  return {
    tags: [],
    roles: { customer: true, supplier: false },
    internal_orders: false,
    requires_invoice: false,
    sync_status: 'synced',
    sync_version: 1,
    synced_at: '2026-12-18T00:00:00.000Z',
    ...overrides
  }
}

function customer(overrides: Partial<SiigoCustomer> = {}): SiigoCustomer {
  return {
    id: ID,
    name: ['JUAN', 'PÉREZ'],
    commercial_name: 'Pinturas Juan',
    person_type: 'Physical',
    rfc_id: 'XAXX010101000',
    active: true,
    contacts: [{ email: 'xaxx010101000@sincorreo.mx' }],
    phones: [{ number: '6641234567' }],
    address: { street: 'Calle 10 #123', city: { country_code: 'Mx', state_code: '02', city_code: '004' } },
    internal: internal(),
    ...overrides
  }
}

const basic = customer()
const withInvoice = customer({
  rfc_id: 'PEJU850101AB1',
  fiscal_regime: '616',
  contacts: [{ email: 'juan@example.com' }],
  address: { street: 'Calle 10 #123', postal_code: '22000', city: { country_code: 'Mx', state_code: '02', city_code: '004' } },
  internal: internal({ requires_invoice: true })
})
const internalCustomer = customer({ internal: internal({ internal_orders: true, requires_invoice: true }) })
const supplier = customer({ internal: internal({ roles: { customer: false, supplier: true } }) })
const mixedWithInvoice = customer({ internal: internal({ roles: { customer: true, supplier: true }, requires_invoice: true }) })
const mixedWithoutInvoice = customer({ internal: internal({ roles: { customer: true, supplier: true } }) })
const internalWithoutFlag = customer({ internal: internal({ internal_orders: true, requires_invoice: false }) })
const supplierWithInvoice = customer({ internal: internal({ roles: { customer: false, supplier: true }, requires_invoice: true }) })

// Estado que sirven los endpoints: cada prueba lo reemplaza.
let current: SiigoCustomer = basic
let putResponse: () => SiigoCustomer
let putBodies: unknown[] = []
let invoiceRequirementCalls = 0
let invoiceRequirementResponse: () => unknown = () => internal({ requires_invoice: true })
let rolesCalls = 0
let rolesResponse: () => unknown = () => internal({ roles: { customer: true, supplier: true } })

registerEndpoint(`/api/siigo/customers/${ID}`, defineEventHandler(async (event) => {
  if (event.method === 'PUT') {
    putBodies.push(await readBody(event))
    return putResponse()
  }
  return current
}))
registerEndpoint(`/api/siigo/customers/${ID}/invoice-requirement`, {
  method: 'PATCH',
  handler: defineEventHandler(() => {
    invoiceRequirementCalls += 1
    return invoiceRequirementResponse()
  })
})

registerEndpoint(`/api/siigo/customers/${ID}/roles`, {
  method: 'PATCH',
  handler: defineEventHandler(() => {
    rolesCalls += 1
    return rolesResponse()
  })
})

let wrapper: VueWrapper | null = null

async function mountPage(record: SiigoCustomer, path = `/clientes/${ID}`) {
  current = record
  wrapper = await mountSuspended(defineComponent({
    setup: () => () => h(UDashboardGroup, {}, { default: () => h(CustomerDetail) })
  }), {
    route: path,
    global: { stubs: { CustomersCustomerOrdersTable: true } }
  })
  await vi.waitFor(() => {
    if (!wrapper!.text().includes('Información general')) throw new Error('El detalle aún no carga.')
  })
  return wrapper
}

const invoiceSwitch = () => wrapper!.findAll('[role="switch"]')
  .find(item => item.element.closest('dd')?.textContent?.includes('Requiere factura'))
const actionLabels = () => wrapper!.findAll('button').map(button => button.text())
const hasAction = (text: string) => actionLabels().some(label => label.includes(text))

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  putBodies = []
  invoiceRequirementCalls = 0
  rolesCalls = 0
  authUser.value = { role: 'admin' }
  invoiceRequirementResponse = () => internal({ requires_invoice: true })
  rolesResponse = () => internal({ roles: { customer: true, supplier: true } })
  clearNuxtData()
  useToast().clear()
})

describe('detalle de cliente: gestión en Siigo', () => {
  it('cliente sin factura: ofrece Editar, Desactivar y Archivar y no muestra el aviso', async () => {
    await mountPage(basic)

    expect(hasAction('Editar cliente')).toBe(true)
    expect(hasAction('Desactivar cliente')).toBe(true)
    expect(hasAction('Archivar cliente')).toBe(true)
    expect(wrapper!.text()).not.toContain('se administra en Siigo')
  })

  it.each([
    ['Interno', internalCustomer],
    ['Regular · factura', withInvoice]
  ])('cliente %s: muestra el aviso de Siigo y no ofrece Editar, Desactivar ni Archivar', async (_label, record) => {
    await mountPage(record)

    expect(wrapper!.text()).toContain('Cliente administrado en Siigo')
    expect(wrapper!.text()).toContain('Este cliente factura: se administra en Siigo. Edítalo, actívalo o archívalo allí y pulsa Actualizar aquí.')
    expect(wrapper!.find('[role="status"]').exists()).toBe(true)
    expect(hasAction('Editar cliente')).toBe(false)
    expect(hasAction('Desactivar cliente')).toBe(false)
    expect(hasAction('Archivar cliente')).toBe(false)
    // Roles y bandera «Requiere factura» siguen disponibles.
    expect(wrapper!.text()).toContain('Roles en la aplicación')
    expect(wrapper!.text()).toContain('Facturación predeterminada')
  })

  it.each([
    ['sin requires_invoice', supplier],
    ['con requires_invoice', supplierWithInvoice]
  ])('proveedor %s: conserva los botones y no muestra el aviso', async (_label, record) => {
    await mountPage(record, `/proveedores/${ID}`)

    expect(hasAction('Editar proveedor')).toBe(true)
    expect(hasAction('Desactivar proveedor')).toBe(true)
    expect(hasAction('Archivar proveedor')).toBe(true)
    expect(wrapper!.text()).not.toContain('se administra en Siigo')
  })

  it('un cliente + proveedor sin factura visto en /proveedores abre el formulario básico, sin interruptor de factura ni 409', async () => {
    putResponse = () => ({ ...mixedWithoutInvoice, commercial_name: 'Nuevo alias' })
    await mountPage(mixedWithoutInvoice, `/proveedores/${ID}`)

    await wrapper!.findAll('button').find(button => button.text().includes('Editar proveedor'))!.trigger('click')
    await vi.waitFor(() => {
      if (!wrapper!.find('form').exists()) throw new Error('El formulario aún no abre.')
    })
    const form = wrapper!.find('form')
    expect(form.text()).toContain('Domicilio')
    expect(form.text()).not.toContain('Requiere factura')
    expect(form.text()).not.toContain('RFC')

    const alias = wrapper!.findAll('label').find(label => label.text().startsWith('Alias'))!
    await wrapper!.find(`#${alias.attributes('for')}`).setValue('Nuevo alias')
    await form.trigger('submit')

    await vi.waitFor(() => {
      if (wrapper!.find('form').exists()) throw new Error('El formulario sigue abierto.')
    })
    expect(putBodies).toHaveLength(1)
    expect(putBodies[0]).toMatchObject({ commercialName: 'Nuevo alias', internal: { requiresInvoice: false } })
  })

  it('un cliente + proveedor con factura visto en /proveedores también se bloquea', async () => {
    await mountPage(mixedWithInvoice, `/proveedores/${ID}`)

    expect(wrapper!.text()).toContain('Cliente administrado en Siigo')
    expect(hasAction('Editar proveedor')).toBe(false)
    expect(hasAction('Desactivar proveedor')).toBe(false)
    expect(hasAction('Archivar proveedor')).toBe(false)
  })

  it('un 409 siigo_managed al guardar avisa, cierra el formulario y recarga el cliente', async () => {
    putResponse = () => {
      // Mientras se editaba, el cliente pasó a gestionarse en Siigo.
      current = withInvoice
      throw createError({
        statusCode: 409,
        statusMessage: 'Los clientes con factura se editan en Siigo. Actualiza el catálogo para ver los cambios.',
        data: { code: 'siigo_managed' }
      })
    }
    await mountPage(basic)

    await wrapper!.findAll('button').find(button => button.text().includes('Editar cliente'))!.trigger('click')
    await vi.waitFor(() => {
      if (!wrapper!.find('form').exists()) throw new Error('El formulario aún no abre.')
    })
    const alias = wrapper!.findAll('label').find(label => label.text().startsWith('Alias'))!
    await wrapper!.find(`#${alias.attributes('for')}`).setValue('Pinturas Juan Centro')
    await wrapper!.find('form').trigger('submit')

    await vi.waitFor(() => {
      if (!wrapper!.text().includes('se administra en Siigo')) throw new Error('Aún no se resincroniza.')
    })
    expect(putBodies).toHaveLength(1)
    expect(wrapper!.find('form').exists()).toBe(false)
    expect(hasAction('Editar cliente')).toBe(false)
    expect(useToast().toasts.value[0]).toMatchObject({
      title: 'No se pudo actualizar el cliente',
      description: 'Los clientes con factura se editan en Siigo. Actualiza el catálogo para ver los cambios.'
    })
  })

  it('un 409 not_synced también cierra el formulario y recarga', async () => {
    putResponse = () => {
      throw createError({
        statusCode: 409,
        statusMessage: 'Actualiza el catálogo e inténtalo de nuevo.',
        data: { code: 'not_synced' }
      })
    }
    await mountPage(basic)

    await wrapper!.findAll('button').find(button => button.text().includes('Editar cliente'))!.trigger('click')
    await vi.waitFor(() => {
      if (!wrapper!.find('form').exists()) throw new Error('El formulario aún no abre.')
    })
    const alias = wrapper!.findAll('label').find(label => label.text().startsWith('Alias'))!
    await wrapper!.find(`#${alias.attributes('for')}`).setValue('Otro alias')
    await wrapper!.find('form').trigger('submit')

    await vi.waitFor(() => {
      if (wrapper!.find('form').exists()) throw new Error('El formulario sigue abierto.')
    })
    expect(hasAction('Editar cliente')).toBe(true)
  })

  it('activar factura sin datos fiscales avisa «Completa en Siigo» y no abre el formulario', async () => {
    await mountPage(basic)

    const requirementSwitch = invoiceSwitch()
    if (!requirementSwitch) throw new Error('No se encontró el interruptor «Requiere factura».')
    // El restablecimiento debe conservar el nodo del interruptor (misma referencia),
    // como hace el `reset-signal` que la página pasa a `CustomerInvoiceRequirement`.
    const switchElement = requirementSwitch.element
    await requirementSwitch.trigger('click')
    await wrapper!.findAll('button').find(button => button.text().includes('Guardar facturación'))!.trigger('click')

    await vi.waitFor(() => {
      const toast = useToast().toasts.value[0]
      if (!toast) throw new Error('Aún no aparece el aviso.')
      expect(toast.title).toBe('Faltan datos fiscales')
      expect(toast.description).toMatch(/^Completa en Siigo: .+, pulsa Actualizar y vuelve a activarlo\.$/)
    })
    expect(wrapper!.find('form').exists()).toBe(false)
    expect(invoiceRequirementCalls).toBe(0)
    expect(putBodies).toHaveLength(0)
    // El interruptor vuelve al estado real (sin factura) en vez de quedarse activado.
    expect(invoiceSwitch()?.attributes('aria-checked')).toBe('false')
    // El `invoiceResetSignal` restableció el control sin remontarlo.
    expect(invoiceSwitch()?.element).toBe(switchElement)
  })

  describe('bandera «Requiere factura» de un cliente que factura', () => {
    it.each(['mostrador', 'vendedor'])('%s: el control queda deshabilitado con la explicación', async (role) => {
      authUser.value = { role }
      await mountPage(withInvoice)

      expect(invoiceSwitch()?.attributes('disabled')).toBeDefined()
      expect(hasAction('Guardar facturación')).toBe(false)
      expect(wrapper!.find('[data-testid="invoice-requirement-locked"]').text())
        .toBe('Solo un administrador puede cambiarlo; se administra en Siigo.')
    })

    it('admin: el control sigue activo y advierte que desmarcarlo recorta el domicilio', async () => {
      await mountPage(withInvoice)

      expect(invoiceSwitch()?.attributes('disabled')).toBeUndefined()
      expect(hasAction('Guardar facturación')).toBe(true)
      expect(wrapper!.find('[data-testid="invoice-requirement-locked"]').exists()).toBe(false)
      expect(wrapper!.find('[data-testid="invoice-requirement-warning"]').text()).toContain('20 caracteres')
    })

    it('un interno con la bandera en false no se bloquea para mostrador', async () => {
      authUser.value = { role: 'mostrador' }
      await mountPage(internalWithoutFlag)

      expect(invoiceSwitch()?.attributes('disabled')).toBeUndefined()
      expect(wrapper!.find('[data-testid="invoice-requirement-locked"]').exists()).toBe(false)
    })

    it('el aviso del control queda enlazado al interruptor con aria-describedby', async () => {
      authUser.value = { role: 'mostrador' }
      await mountPage(withInvoice)

      const note = wrapper!.find('[data-testid="invoice-requirement-locked"]')
      expect(note.attributes('id')).toBeTruthy()
      expect(invoiceSwitch()?.attributes('aria-describedby')).toBe(note.attributes('id'))
    })

    it('un cliente sin factura no se bloquea para mostrador', async () => {
      authUser.value = { role: 'mostrador' }
      await mountPage(basic)

      expect(invoiceSwitch()?.attributes('disabled')).toBeUndefined()
      expect(wrapper!.find('[data-testid="invoice-requirement-locked"]').exists()).toBe(false)
    })

    it('un 403 siigo_managed avisa, recarga el cliente y restablece el control', async () => {
      // Caso de una sesión vieja: el usuario veía el control activo como admin y el
      // servidor ya lo trata como otro rol.
      invoiceRequirementResponse = () => {
        authUser.value = { role: 'mostrador' }
        throw createError({
          statusCode: 403,
          statusMessage: 'Solo un administrador puede dejar de requerir factura a un cliente que factura; los clientes con factura se administran en Siigo.',
          data: { code: 'siigo_managed' }
        })
      }
      await mountPage(withInvoice)
      await invoiceSwitch()!.trigger('click')
      await wrapper!.findAll('button').find(button => button.text().includes('Guardar facturación'))!.trigger('click')

      await vi.waitFor(() => {
        if (!wrapper!.find('[data-testid="invoice-requirement-locked"]').exists()) throw new Error('Aún no se resincroniza.')
        if (!useToast().toasts.value.length) throw new Error('Aún no aparece el aviso.')
      })
      expect(invoiceRequirementCalls).toBe(1)
      expect(useToast().toasts.value[0]).toMatchObject({ title: 'No se pudo actualizar la facturación' })
      // El interruptor volvió al valor real del servidor.
      expect(invoiceSwitch()?.attributes('aria-checked')).toBe('true')
      expect(invoiceSwitch()?.attributes('disabled')).toBeDefined()
    })
  })
  describe('roles de un registro que factura', () => {
    const roleSwitch = (label: string) => wrapper!.findAllComponents({ name: 'USwitch' })
      .find(component => component.props('label') === label)!.find('[role="switch"]')
    const saveRolesButton = () => wrapper!.findAll('button').find(button => button.text().includes('Guardar roles'))

    it('solo-proveedor con factura + mostrador: roles de solo lectura con explicación y sin PATCH', async () => {
      authUser.value = { role: 'mostrador' }
      await mountPage(supplierWithInvoice, `/proveedores/${ID}`)

      const note = wrapper!.find('[data-testid="roles-locked"]')
      expect(note.text()).toBe('Solo un administrador puede cambiar los roles de un registro que factura.')
      expect(saveRolesButton()).toBeUndefined()
      const switches = wrapper!.findAll('[role="switch"][aria-describedby]')
        .filter(item => item.attributes('aria-describedby') === note.attributes('id'))
      expect(switches).toHaveLength(2)
      for (const item of switches) expect(item.attributes('disabled')).toBeDefined()
      // El interruptor de factura del detalle también queda bloqueado, con el texto de solo-proveedor.
      expect(invoiceSwitch()?.attributes('disabled')).toBeDefined()
      expect(wrapper!.find('[data-testid="invoice-requirement-locked"]').text())
        .toBe('Solo un administrador puede dejar de requerir factura.')
      expect(rolesCalls).toBe(0)
    })

    it('solo-proveedor con factura + admin: los roles siguen editables', async () => {
      await mountPage(supplierWithInvoice, `/proveedores/${ID}`)

      expect(wrapper!.find('[data-testid="roles-locked"]').exists()).toBe(false)
      expect(saveRolesButton()).toBeDefined()
      expect(roleSwitch('Cliente').attributes('disabled')).toBeUndefined()
      expect(roleSwitch('Proveedor').attributes('disabled')).toBeUndefined()
    })

    it('un 403 siigo_managed al guardar roles avisa, recarga el cliente y restablece los interruptores', async () => {
      await mountPage(supplier, `/proveedores/${ID}`)
      await roleSwitch('Cliente').trigger('click')
      expect(roleSwitch('Cliente').attributes('aria-checked')).toBe('true')
      // Sesión vieja: mientras tanto el registro ya factura y el usuario no es admin.
      rolesResponse = () => {
        authUser.value = { role: 'mostrador' }
        current = supplierWithInvoice
        throw createError({
          statusCode: 403,
          statusMessage: 'Los roles de un cliente que factura solo los cambia un administrador; se administra en Siigo.',
          data: { code: 'siigo_managed' }
        })
      }
      await wrapper!.findAll('button').find(button => button.text().includes('Guardar roles'))!.trigger('click')

      await vi.waitFor(() => {
        if (!wrapper!.find('[data-testid="roles-locked"]').exists()) throw new Error('Aún no se resincroniza.')
      })
      expect(rolesCalls).toBe(1)
      expect(useToast().toasts.value[0]).toMatchObject({ title: 'No se pudieron actualizar los roles' })
      // El interruptor volvió al valor real (solo proveedor).
      expect(roleSwitch('Cliente').attributes('aria-checked')).toBe('false')
      expect(roleSwitch('Cliente').attributes('disabled')).toBeDefined()
    })
  })
})

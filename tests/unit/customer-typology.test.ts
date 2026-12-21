import { describe, expect, it } from 'vitest'
import type { SiigoCustomer } from '../../app/types/siigo'
import {
  basicCustomerName,
  canChangeCustomerRoles,
  customerManagedInSiigo,
  customerTypology,
  customerTypologyLabel,
  genericEmailFor,
  isGenericRfc,
  isSupplierOnlyRoles,
  isSyntheticEmail,
  missingInvoiceFiscalFields,
  splitPhysicalName
} from '../../app/utils/customerTypology'

function internal(overrides: Partial<NonNullable<SiigoCustomer['internal']>> = {}): NonNullable<SiigoCustomer['internal']> {
  return {
    tags: [],
    roles: { customer: true, supplier: false },
    internal_orders: false,
    requires_invoice: false,
    sync_status: 'synced',
    sync_version: 1,
    synced_at: '2026-12-18T00:00:00Z',
    ...overrides
  }
}

describe('customerTypology', () => {
  it('deriva interno, regular y sin factura de los datos locales', () => {
    expect(customerTypology({ id: '1', name: ['A'], internal: internal({ internal_orders: true, requires_invoice: true }) })).toBe('internal')
    expect(customerTypology({ id: '2', name: ['A'], internal: internal({ requires_invoice: true }) })).toBe('invoice')
    expect(customerTypology({ id: '3', name: ['A'], internal: internal() })).toBe('basic')
  })

  it('no clasifica proveedores ni registros sin datos locales', () => {
    expect(customerTypology({ id: '1', name: ['A'], internal: internal({ roles: { customer: false, supplier: true } }) })).toBeNull()
    expect(customerTypology({ id: '2', name: ['A'] })).toBeNull()
    expect(customerTypologyLabel({ id: '2', name: ['A'] })).toBe('—')
  })

  it('etiqueta cada tipología', () => {
    expect(customerTypologyLabel({ id: '1', name: ['A'], internal: internal({ internal_orders: true }) })).toBe('Interno')
    expect(customerTypologyLabel({ id: '2', name: ['A'], internal: internal({ requires_invoice: true }) })).toBe('Regular · factura')
    expect(customerTypologyLabel({ id: '3', name: ['A'], internal: internal() })).toBe('Sin factura')
  })
})

describe('customerManagedInSiigo', () => {
  it('los clientes internos y regulares con factura se gestionan en Siigo', () => {
    expect(customerManagedInSiigo({ id: '1', name: ['A'], internal: internal({ internal_orders: true }) })).toBe(true)
    expect(customerManagedInSiigo({ id: '2', name: ['A'], internal: internal({ requires_invoice: true }) })).toBe(true)
  })

  it('los clientes sin factura, proveedores y registros sin datos locales no', () => {
    expect(customerManagedInSiigo({ id: '3', name: ['A'], internal: internal() })).toBe(false)
    expect(customerManagedInSiigo({
      id: '4',
      name: ['A'],
      internal: internal({ requires_invoice: true, roles: { customer: false, supplier: true } })
    })).toBe(false)
    expect(customerManagedInSiigo({ id: '5', name: ['A'] })).toBe(false)
  })

  it('un cliente + proveedor con factura se gestiona en Siigo sin importar la pantalla', () => {
    expect(customerManagedInSiigo({
      id: '6',
      name: ['A'],
      internal: internal({ requires_invoice: true, roles: { customer: true, supplier: true } })
    })).toBe(true)
  })
})

describe('isSupplierOnlyRoles', () => {
  it('solo el registro proveedor sin rol cliente cuenta como solo-proveedor', () => {
    expect(isSupplierOnlyRoles({ customer: false, supplier: true })).toBe(true)
    expect(isSupplierOnlyRoles({ customer: true, supplier: true })).toBe(false)
    expect(isSupplierOnlyRoles({ customer: true, supplier: false })).toBe(false)
  })
})

describe('datos genéricos de clientes sin factura', () => {
  it('reconoce el RFC genérico y el correo sintético', () => {
    expect(isGenericRfc('xaxx010101000')).toBe(true)
    expect(isGenericRfc('XEXX010101000')).toBe(true)
    expect(isGenericRfc('LOMA850101AB1')).toBe(false)
    expect(isSyntheticEmail(genericEmailFor('XAXX010101000'))).toBe(true)
    expect(isSyntheticEmail('ventas@example.com')).toBe(false)
  })

  it('reparte un nombre en nombres y apellidos y descarta el marcador al mostrarlo', () => {
    expect(splitPhysicalName('JUAN PÉREZ')).toEqual(['JUAN', 'PÉREZ'])
    expect(splitPhysicalName('JUAN PÉREZ LÓPEZ')).toEqual(['JUAN', 'PÉREZ LÓPEZ'])
    expect(splitPhysicalName('OXXO')).toEqual(['OXXO', '.'])
    expect(splitPhysicalName('  ')).toEqual([])
    expect(basicCustomerName(['OXXO', '.'])).toBe('OXXO')
    expect(basicCustomerName(['JUAN', 'PÉREZ'])).toBe('JUAN PÉREZ')
  })
})

describe('missingInvoiceFiscalFields', () => {
  const base: SiigoCustomer = {
    id: '1',
    name: ['JUAN', 'PÉREZ'],
    person_type: 'Physical',
    rfc_id: 'XAXX010101000',
    contacts: [{ email: 'xaxx010101000@sincorreo.mx' }],
    address: {
      street: 'Calle 10',
      city: { country_code: 'Mx', state_code: '02', city_code: '004' }
    }
  }

  it('pide RFC, régimen, correo y código postal a un cliente sin factura', () => {
    expect(missingInvoiceFiscalFields(base)).toEqual(['RFC', 'régimen fiscal', 'correo', 'código postal'])
  })

  it('no pide nada cuando el cliente ya tiene datos fiscales completos', () => {
    expect(missingInvoiceFiscalFields({
      ...base,
      rfc_id: 'PEJU850101AB1',
      fiscal_regime: '616',
      contacts: [{ email: 'juan@example.com' }],
      address: { ...base.address, postal_code: '22000' }
    })).toEqual([])
  })
})

describe('canChangeCustomerRoles', () => {
  it.each([
    ['requires_invoice', { requires_invoice: true, internal_orders: false }],
    ['internal_orders', { requires_invoice: false, internal_orders: true }],
    ['ambos', { requires_invoice: true, internal_orders: true }]
  ] as const)('en un registro con %s solo un admin cambia los roles', (_label, flags) => {
    expect(canChangeCustomerRoles(flags, 'admin')).toBe(true)
    for (const role of ['mostrador', 'vendedor', 'repartidor', 'igualaciones', 'consulta'] as const) {
      expect(canChangeCustomerRoles(flags, role)).toBe(false)
    }
    expect(canChangeCustomerRoles(flags, undefined)).toBe(false)
  })

  it('sin factura ni pedidos internos, o sin datos locales, no bloquea a ningún rol', () => {
    expect(canChangeCustomerRoles({ requires_invoice: false, internal_orders: false }, 'mostrador')).toBe(true)
    expect(canChangeCustomerRoles({}, 'vendedor')).toBe(true)
    expect(canChangeCustomerRoles(undefined, 'mostrador')).toBe(true)
    expect(canChangeCustomerRoles(null, undefined)).toBe(true)
  })

  it('un solo-proveedor con requires_invoice también se bloquea (la regla no depende de los roles)', () => {
    const supplierOnly = internal({ roles: { customer: false, supplier: true }, requires_invoice: true })
    expect(canChangeCustomerRoles(supplierOnly, 'mostrador')).toBe(false)
    expect(canChangeCustomerRoles(supplierOnly, 'admin')).toBe(true)
  })
})

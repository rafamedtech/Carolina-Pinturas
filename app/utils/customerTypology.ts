import type { SiigoCustomer, UserRole } from '~/types/siigo'
import { canClearInvoiceRequirement } from '~/utils/roleAccess'
import { missingSiigoCustomerFields, siigoCustomerMutationInput } from '~/utils/siigoCustomerMutation'

/**
 * Tipología de clientes (derivada, sin columnas nuevas):
 * - `internal`: cliente de pedidos internos (`internal.internal_orders`). Siempre factura.
 * - `invoice`: cliente regular que factura (`internal.requires_invoice`) con datos fiscales de Siigo.
 * - `basic`: cliente que no factura. En Siigo vive con RFC genérico y correo sintético;
 *   solo se capturan nombre, alias (`commercial_name`), teléfono y domicilio.
 */
export type CustomerTypology = 'internal' | 'invoice' | 'basic'

export const CUSTOMER_TYPOLOGY_LABELS: Record<CustomerTypology, string> = {
  internal: 'Interno',
  invoice: 'Regular · factura',
  basic: 'Sin factura'
}

export const CUSTOMER_TYPOLOGY_COLORS: Record<CustomerTypology, 'info' | 'success' | 'neutral'> = {
  internal: 'info',
  invoice: 'success',
  basic: 'neutral'
}

export const GENERIC_RFC_PHYSICAL = 'XAXX010101000'
export const GENERIC_RFC_FOREIGN = 'XEXX010101000'
export const GENERIC_EMAIL_DOMAIN = 'sincorreo.mx'

/**
 * Ciudad por omisión de los clientes sin factura: Siigo exige códigos de ciudad
 * aunque el cliente solo tenga un domicilio libre. Es Tijuana, B.C. (`Mx|02|004`),
 * la plaza de Carolina Pinturas; el domicilio real queda en el texto libre.
 */
export const BASIC_CUSTOMER_DEFAULT_CITY = {
  countryCode: 'Mx',
  stateCode: '02',
  cityCode: '004'
} as const

// Siigo exige nombres y apellidos en persona física; con una sola palabra se
// completa con este marcador (mismo recurso que el cliente «MOSTRADOR .»).
export const BASIC_NAME_PLACEHOLDER = '.'

// Siigo exige un correo por contacto; si el cliente no proporciona uno se
// genera a partir del RFC para no bloquear el alta.
export function genericEmailFor(rfc: string) {
  return `${rfc.trim().toLowerCase()}@${GENERIC_EMAIL_DOMAIN}`
}

export function isGenericRfc(rfc: string | null | undefined) {
  const normalized = rfc?.trim().toUpperCase()
  return normalized === GENERIC_RFC_PHYSICAL || normalized === GENERIC_RFC_FOREIGN
}

export function isSyntheticEmail(email: string | null | undefined) {
  return Boolean(email?.trim().toLowerCase().endsWith(`@${GENERIC_EMAIL_DOMAIN}`))
}

/** Un solo nombre capturado → [nombres, apellidos] para persona física de Siigo. */
export function splitPhysicalName(fullName: string) {
  const words = fullName.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  if (words.length === 1) return [words[0]!, BASIC_NAME_PLACEHOLDER]

  const lastNames = words.length >= 3 ? 2 : 1
  return [
    words.slice(0, words.length - lastNames).join(' '),
    words.slice(words.length - lastNames).join(' ')
  ]
}

/** Nombre completo sin el marcador de apellido vacío. */
export function basicCustomerName(name: Array<string | null | undefined> | undefined) {
  return (name ?? [])
    .map(part => part?.trim())
    .filter(part => part && part !== BASIC_NAME_PLACEHOLDER)
    .join(' ')
}

/** Registro solo-proveedor según los roles locales (servidor y app comparten la regla). */
export function isSupplierOnlyRoles(roles: { customer: boolean, supplier: boolean }) {
  return roles.supplier && !roles.customer
}

function customerIsSupplierOnly(customer: SiigoCustomer) {
  const roles = customer.internal?.roles
  if (roles) return isSupplierOnlyRoles(roles)
  return customer.type === 'Supplier'
}

/** `null` cuando no aplica (proveedores o registros sin datos locales). */
export function customerTypology(customer: SiigoCustomer): CustomerTypology | null {
  if (!customer.internal || customerIsSupplierOnly(customer)) return null
  if (customer.internal.internal_orders) return 'internal'
  return customer.internal.requires_invoice === true ? 'invoice' : 'basic'
}

/**
 * Los clientes con factura (`internal` o `invoice`) se gestionan solo en Siigo:
 * Siigo recorta la calle a 20 caracteres y cada PUT desde Pinturas sobrescribiría
 * el domicilio, así que aquí no se crean ni se editan. Se decide por los roles del
 * registro, no por la pantalla desde la que se mira: un cliente + proveedor con factura
 * también cuenta; un solo-proveedor no (la tipología es `null`).
 */
export function customerManagedInSiigo(customer: SiigoCustomer) {
  const typology = customerTypology(customer)
  return typology === 'internal' || typology === 'invoice'
}

/**
 * Regla única (servidor y UI) para cambiar los roles de un registro: si ya factura
 * (`requires_invoice` o `internal_orders`) solo lo hace un administrador, porque los
 * roles deciden qué guardas aplican al PUT. Sin datos locales no se bloquea.
 * Devuelve `true` cuando el rol puede cambiar los roles.
 */
export function canChangeCustomerRoles(
  internal: { requires_invoice?: boolean, internal_orders?: boolean } | null | undefined,
  role: UserRole | undefined
) {
  if (!internal || !(internal.requires_invoice || internal.internal_orders)) return true
  return canClearInvoiceRequirement(role)
}

export function customerTypologyLabel(customer: SiigoCustomer) {
  const typology = customerTypology(customer)
  return typology ? CUSTOMER_TYPOLOGY_LABELS[typology] : '—'
}

/**
 * Datos que faltan para pasar un cliente sin factura a «Requiere factura».
 * Vacío cuando ya tiene datos fiscales completos (p. ej. se creó con factura).
 */
export function missingInvoiceFiscalFields(customer: SiigoCustomer) {
  const missing: string[] = []
  if (!customer.rfc_id?.trim() || isGenericRfc(customer.rfc_id)) missing.push('RFC')
  if (!customer.fiscal_regime?.trim()) missing.push('régimen fiscal')
  const email = customer.contacts?.[0]?.email
  if (!email?.trim() || isSyntheticEmail(email)) missing.push('correo')
  if (!/^\d{5}$/.test(customer.address?.postal_code?.trim() || '')) missing.push('código postal')

  for (const field of missingSiigoCustomerFields(siigoCustomerMutationInput(customer))) {
    if (!missing.includes(field)) missing.push(field)
  }

  return missing
}

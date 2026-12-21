import { canClearInvoiceRequirement } from '~/utils/roleAccess'
import type { UserRole } from '~/types/siigo'

/**
 * Bloqueo duro de los clientes que facturan: solo un administrador puede dejar de
 * requerir factura (o cambiar los roles de un cliente que ya factura). Los clientes
 * con factura se administran en Siigo; ver `docs/clientes-tipologia.md`.
 */
export const INVOICE_REQUIREMENT_ADMIN_ONLY_MESSAGE
  = 'Solo un administrador puede dejar de requerir factura a un cliente que factura; los clientes con factura se administran en Siigo.'

export const ROLES_ADMIN_ONLY_MESSAGE
  = 'Los roles de un cliente que factura solo los cambia un administrador; se administra en Siigo.'

export function siigoManagedForbidden(statusMessage: string) {
  return createError({ statusCode: 403, statusMessage, data: { code: 'siigo_managed' } })
}

/** Lanza 403 si el cambio de `requires_invoice` de true a false no lo hace un admin. */
export function assertCanClearInvoiceRequirement(role: UserRole | undefined) {
  if (!canClearInvoiceRequirement(role)) throw siigoManagedForbidden(INVOICE_REQUIREMENT_ADMIN_ONLY_MESSAGE)
}

/** Lanza 403 si un no-admin cambia los roles de un registro que factura (interno o requiere factura). */
export function assertCanChangeRolesOfInvoicedCustomer(
  local: { requires_invoice?: boolean, internal_orders?: boolean } | undefined,
  role: UserRole | undefined
) {
  if (local && (local.requires_invoice || local.internal_orders) && !canClearInvoiceRequirement(role)) {
    throw siigoManagedForbidden(ROLES_ADMIN_ONLY_MESSAGE)
  }
}

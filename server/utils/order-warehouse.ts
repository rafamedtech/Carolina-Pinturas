import { createError } from 'h3'
import type { Prisma } from '../../generated/prisma/client'
import type { UserRole } from '~/types/siigo'

/** Solo un administrador elige el almacén de un pedido. */
export function canChooseOrderWarehouse(role: UserRole) {
  return role === 'admin'
}

/**
 * Almacén que debe guardar un pedido. Devuelve `undefined` cuando el pedido
 * conserva el almacén que ya tiene.
 *
 * - Pedido nuevo (`current` es `undefined`): el administrador usa el que eligió
 *   o el de omisión; los demás roles siempre el de omisión.
 * - Pedido existente: el administrador puede cambiarlo; los demás roles lo
 *   conservan. Un pedido sin almacén toma el de omisión.
 *
 * El almacén que envía un rol sin permiso se ignora sin error.
 */
export function resolveOrderWarehouse(options: {
  role: UserRole
  requested: string | null | undefined
  current: string | null | undefined
  defaultId: string | null
}): string | null | undefined {
  const { role, requested, current, defaultId } = options
  const creating = current === undefined
  if (canChooseOrderWarehouse(role) && requested) return creating || requested !== current ? requested : undefined
  if (creating) return defaultId
  return current ? undefined : defaultId ?? undefined
}

export async function orderWarehouseForSave(tx: Prisma.TransactionClient, role: UserRole, requested: string | null | undefined, current?: string | null) {
  const settings = await tx.inventorySettings.findUniqueOrThrow({ where: { id: 1 }, select: { defaultOrderWarehouseId: true } })
  const warehouseId = resolveOrderWarehouse({ role, requested, current, defaultId: settings.defaultOrderWarehouseId })
  if (warehouseId && warehouseId !== current && warehouseId !== settings.defaultOrderWarehouseId) {
    const warehouse = await tx.inventoryWarehouse.findUnique({ where: { id: warehouseId }, select: { active: true } })
    if (!warehouse?.active) throw createError({ statusCode: 409, statusMessage: 'Selecciona un almacén activo.' })
  }
  return warehouseId
}

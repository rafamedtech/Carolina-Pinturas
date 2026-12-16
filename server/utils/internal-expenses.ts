import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import type { Prisma } from '../../generated/prisma/client'
import type { AppUser } from '~/types/siigo'
import type { InternalExpenseRecord } from '#shared/types/internal-expense'
import type { internalExpenseCreateSchema, internalExpenseVoidSchema } from '#shared/schemas/internal-expense'
import type * as z from 'zod'
import { internalExpenseCosts } from '#shared/utils/internalExpense'
import { mexicoToday } from '#shared/utils/datetime'
import { controlled, inventoryAssert, inventoryRequest, inventorySettings, postInventoryMovement, reverseMovement } from './inventory'
import { recordAuditEvent } from './audit'
import { canViewPurchaseFinancials } from '~/utils/roleAccess'

/** Quita los costos de la respuesta para roles sin acceso a finanzas. */
export function internalExpenseForRole(record: InternalExpenseRecord, role: AppUser['role']): InternalExpenseRecord {
  if (canViewPurchaseFinancials(role)) return record
  return { ...record, totalCost: null, items: record.items.map(item => ({ ...item, unitCost: null, total: null })) }
}

type Tx = Prisma.TransactionClient

export const internalExpenseInclude = {
  warehouse: { select: { name: true } },
  inventoryMovement: { select: { folio: true } },
  items: { orderBy: { position: 'asc' as const } }
} satisfies Prisma.InternalExpenseInclude

type InternalExpenseRow = Prisma.InternalExpenseGetPayload<{ include: typeof internalExpenseInclude }>

/** Los costos de compra solo los ven los roles con acceso a finanzas (`canViewPurchaseFinancials`). */
export function internalExpenseView(row: InternalExpenseRow, showCosts: boolean): InternalExpenseRecord {
  return {
    id: row.id,
    folio: row.folio,
    date: row.expenseDate.toISOString().slice(0, 10),
    warehouseId: row.warehouseId,
    warehouse: row.warehouse.name,
    reason: row.reason,
    notes: row.notes,
    totalCost: showCosts ? Number(row.totalCost.toString()) : null,
    movementFolio: row.inventoryMovement.folio,
    status: row.voidedAt ? 'anulado' : 'vigente',
    voided: row.voidedAt
      ? { at: row.voidedAt.toISOString(), reason: row.voidReason ?? '', by: row.voidedByName ?? '' }
      : null,
    items: row.items.map(item => ({
      productId: item.productId,
      productCode: item.productCode,
      productName: item.productName,
      unitName: item.unitName,
      quantity: item.quantity.toString(),
      unitCost: showCosts ? Number(item.unitCost.toString()) : null,
      total: showCosts ? Number(item.total.toString()) : null
    })),
    createdBy: { name: row.createdByName, email: row.createdByEmail },
    createdAt: row.createdAt.toISOString()
  }
}

/**
 * Registra el autoconsumo: descuenta existencias con un movimiento `consumo_interno`
 * y guarda el costo unitario vigente de cada producto, todo en una transacción idempotente.
 */
export function createInternalExpense(input: z.output<typeof internalExpenseCreateSchema>, user: AppUser) {
  const { requestId, ...command } = input
  return inventoryRequest({ requestId, command: { action: 'internalExpense', ...command } }, user, async (tx) => {
    const settings = await inventorySettings(tx)
    inventoryAssert(settings.enabledAt, 'Activa el inventario antes de registrar gastos internos.')
    inventoryAssert((await tx.inventoryWarehouse.findUnique({ where: { id: command.warehouseId } }))?.active, 'Selecciona un almacén activo.')
    const products: Prisma.SiigoProductGetPayload<object>[] = []
    for (const line of command.lines) {
      inventoryAssert(await controlled(tx, line.productId), 'El producto no tiene control interno de inventario.')
      const product = await tx.siigoProduct.findUniqueOrThrow({ where: { id: line.productId } })
      inventoryAssert(product.active !== false, `Producto inactivo: ${product.code}.`)
      inventoryAssert(product.unitCost !== null && product.unitCost.gt(0), `${product.code} no tiene costo registrado. Registra una compra o entrada con costo antes de consumirlo.`)
      inventoryAssert((product.costCurrency ?? 'MXN') === 'MXN', `El costo de ${product.code} está en ${product.costCurrency}. Solo se admiten costos en MXN.`)
      products.push(product)
    }
    const id = randomUUID()
    const movement = await postInventoryMovement(tx, {
      type: 'consumo_interno',
      originKey: `internal-expense:${id}`,
      date: command.date,
      reason: `Gasto interno: ${command.reason}`
    }, command.lines.map(line => ({ warehouseId: command.warehouseId, productId: line.productId, delta: `-${line.quantity}` })), user)
    inventoryAssert(movement, 'No hay cantidades que descontar.')
    const costs = internalExpenseCosts(command.lines.map((line, index) => ({ quantity: line.quantity, unitCost: products[index]!.unitCost!.toString() })))
    const created = await tx.internalExpense.create({
      data: {
        id,
        expenseDate: new Date(`${command.date}T00:00:00.000Z`),
        warehouseId: command.warehouseId,
        reason: command.reason,
        notes: command.notes || null,
        totalCost: costs.total,
        inventoryMovementId: movement.id,
        createdByUserId: user.id,
        createdByName: user.name,
        createdByEmail: user.email,
        createdByRole: user.role,
        items: {
          create: command.lines.map((line, index) => {
            const product = products[index]!
            return {
              position: index + 1,
              productId: product.id,
              productCode: product.code,
              productName: product.name,
              unitName: product.unitName ?? product.unitCode,
              quantity: line.quantity,
              unitCost: product.unitCost!.toString(),
              total: costs.lines[index]!
            }
          })
        }
      },
      include: internalExpenseInclude
    })
    return internalExpenseView(created, true)
  }) as unknown as Promise<InternalExpenseRecord>
}

/** Anula el gasto interno con la reversa de su movimiento: la existencia regresa al almacén. */
export function voidInternalExpense(id: string, input: z.output<typeof internalExpenseVoidSchema>, user: AppUser) {
  return inventoryRequest({ requestId: input.requestId, command: { action: 'internalExpenseVoid', id, reason: input.reason } }, user, async (tx: Tx) => {
    await inventorySettings(tx)
    await tx.$queryRaw`SELECT id FROM internal_expenses WHERE id = ${id}::uuid FOR UPDATE`
    const expense = await tx.internalExpense.findUnique({ where: { id }, include: internalExpenseInclude })
    if (!expense) throw createError({ statusCode: 404, statusMessage: 'El gasto interno no existe.' })
    inventoryAssert(!expense.voidedAt, 'El gasto interno ya fue anulado.')
    const reversal = await reverseMovement(tx, expense.inventoryMovementId, mexicoToday(), `Anulación del gasto interno GI-${expense.folio}: ${input.reason}`, `internal-expense:${id}:void`, user, true)
    inventoryAssert(reversal, 'No fue posible revertir el movimiento de inventario.')
    const updated = await tx.internalExpense.update({
      where: { id },
      data: { voidedAt: new Date(), voidReason: input.reason, voidedByName: user.name, voidedByEmail: user.email, reversalMovementId: reversal.id },
      include: internalExpenseInclude
    })
    await recordAuditEvent(tx, user, {
      entityType: 'internal_expense',
      entityId: id,
      action: 'void',
      snapshot: expense,
      reason: input.reason,
      effectiveDate: expense.expenseDate
    })
    return internalExpenseView(updated, true)
  }) as unknown as Promise<InternalExpenseRecord>
}

import * as z from 'zod'
import { inventoryPositive } from './inventory'
import { purchaseDate } from './purchase'

const line = z.object({ productId: z.uuid(), quantity: inventoryPositive })

/** Gasto interno (autoconsumo): material que la tienda toma de su propio inventario. */
export const internalExpenseCreateSchema = z.object({
  requestId: z.uuid(),
  date: purchaseDate,
  warehouseId: z.uuid('Selecciona un almacén.'),
  reason: z.string().trim().min(3, 'Describe para qué se usó el material.').max(250, 'Usa 250 caracteres o menos.'),
  notes: z.string().trim().max(1000, 'Usa 1000 caracteres o menos.').default(''),
  lines: z.array(line).min(1, 'Agrega al menos un producto.').max(50, 'Registra máximo 50 productos por gasto.')
    .refine(lines => new Set(lines.map(item => item.productId)).size === lines.length, 'No repitas productos.')
})

export const internalExpenseVoidSchema = z.object({
  requestId: z.uuid(),
  reason: z.string().trim().min(3, 'Explica por qué se anula.').max(1000, 'Usa 1000 caracteres o menos.')
})

export const INTERNAL_EXPENSE_STATUSES = ['vigente', 'anulado'] as const

export type InternalExpenseCreateInput = z.input<typeof internalExpenseCreateSchema>
export type InternalExpenseVoidInput = z.input<typeof internalExpenseVoidSchema>

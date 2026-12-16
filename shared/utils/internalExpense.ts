import { roundDecimalMoney } from '@rafamedtech/nuxt-shared/utils'
import Decimal from 'decimal.js'

/** Categoría con la que el autoconsumo aparece entre los gastos operativos de los reportes. */
export const INTERNAL_EXPENSE_CATEGORY = 'Gastos internos (autoconsumo)'

export interface InternalExpenseCostLine {
  quantity: Decimal.Value
  unitCost: Decimal.Value
}

/**
 * Costo de cada partida (cantidad × costo unitario con impuestos, redondeado a centavos)
 * y total del gasto como suma de partidas redondeadas.
 */
export function internalExpenseCosts(lines: readonly InternalExpenseCostLine[]) {
  const totals = lines.map(line => roundDecimalMoney(new Decimal(line.quantity).mul(line.unitCost)))
  return {
    lines: totals.map(total => total.toFixed(2)),
    total: totals.reduce((sum, value) => sum.plus(value), new Decimal(0)).toFixed(2)
  }
}

/**
 * Reclasifica el autoconsumo en el estado de resultados: el material ya se restó al pagarse
 * como «Compra de materiales»; al consumirse en la tienda pasa a gasto operativo.
 * La utilidad neta no cambia y el flujo de efectivo tampoco.
 */
export function reclassifyInternalExpenses(input: { materialPurchases: number, operatingExpenses: number, internalExpenses: number }) {
  return {
    materialPurchases: input.materialPurchases - input.internalExpenses,
    operatingExpenses: input.operatingExpenses + input.internalExpenses
  }
}

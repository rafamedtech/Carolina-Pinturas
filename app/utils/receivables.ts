import Decimal from 'decimal.js'
import type { ReceivableRow } from '#shared/types/receivables'

export { RECEIVABLE_BUCKETS, receivableBucketLabel } from '#shared/utils/receivables'

export const receivableTabs = [
  { label: 'Con saldo', value: 'open', icon: 'i-lucide-clock' },
  { label: 'Todos', value: 'all', icon: 'i-lucide-list' }
]

const money = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export function receivableMoney(amount: number) {
  return `$${money.format(amount)}`
}

/** Vencimiento visible de un saldo a la fecha consultada. */
export function receivableTiming(row: Pick<ReceivableRow, 'balance' | 'daysOverdue' | 'credit'>) {
  if (row.balance <= 0) return 'Liquidado'
  if (!row.credit || row.daysOverdue === null) return 'Saldo sin crédito'
  if (row.daysOverdue > 0) return `${row.daysOverdue} ${row.daysOverdue === 1 ? 'día' : 'días'} vencido`
  if (row.daysOverdue === 0) return 'Vence hoy'
  return `Vence en ${Math.abs(row.daysOverdue)} ${row.daysOverdue === -1 ? 'día' : 'días'}`
}

/**
 * Reparte un cobro entre los pedidos con saldo, del que vence (o se entregó) primero al último,
 * sin superar el saldo de ninguno. Lo que no alcanza a aplicarse queda en `remainder`.
 */
export function distributeReceipt(total: number, rows: ReadonlyArray<Pick<ReceivableRow, 'orderId' | 'balance' | 'dueDate' | 'issueDate'>>) {
  let left = new Decimal(total > 0 ? total : 0)
  const applications: Array<{ orderId: string, amount: number }> = []
  const ordered = rows.filter(row => row.balance > 0)
    .sort((a, b) => (a.dueDate ?? a.issueDate).localeCompare(b.dueDate ?? b.issueDate))
  for (const row of ordered) {
    if (left.lte(0)) break
    const amount = Decimal.min(left, row.balance)
    applications.push({ orderId: row.orderId, amount: amount.toNumber() })
    left = left.minus(amount)
  }
  return { applications, remainder: left.toNumber() }
}

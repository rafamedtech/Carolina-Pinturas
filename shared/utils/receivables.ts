import type { ReceivableBucket } from '../types/receivables'

const DAY_MS = 86_400_000

/** Días de `from` a `to` (claves YYYY-MM-DD); positivo si `to` es posterior. */
export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)
}

/** Antigüedad de un saldo a la fecha consultada. Sin crédito no hay vencimiento. */
export function receivableBucket(asOf: string, dueDate: string | null): ReceivableBucket {
  if (!dueDate) return 'no_credit'
  const days = daysBetween(dueDate, asOf)
  if (days <= 0) return 'current'
  if (days <= 30) return 'days_1_30'
  if (days <= 60) return 'days_31_60'
  if (days <= 90) return 'days_61_90'
  return 'days_over_90'
}

/**
 * Un pago cuenta en el saldo a `asOf` si su fecha es igual o anterior y no estaba anulado en esa
 * fecha: sin anular, o anulado después (`voidedDate` es el día de la anulación en México).
 */
export function paymentCountsAsOf(payment: { paymentDate: string, voidedDate: string | null }, asOf: string) {
  return payment.paymentDate <= asOf && (!payment.voidedDate || payment.voidedDate > asOf)
}

export const RECEIVABLE_BUCKETS: ReadonlyArray<{ key: ReceivableBucket, label: string }> = [
  { key: 'current', label: 'Por vencer' },
  { key: 'days_1_30', label: '1–30 días' },
  { key: 'days_31_60', label: '31–60 días' },
  { key: 'days_61_90', label: '61–90 días' },
  { key: 'days_over_90', label: 'Más de 90 días' },
  { key: 'no_credit', label: 'Saldo sin crédito' }
]

export function receivableBucketLabel(bucket: ReceivableBucket) {
  return RECEIVABLE_BUCKETS.find(item => item.key === bucket)?.label ?? bucket
}

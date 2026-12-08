import { hasDecimalScale } from '@rafamedtech/nuxt-shared/utils'
import * as z from 'zod'
import { purchaseDate } from './purchase'

/**
 * Cuentas por pagar (CVR-07). Las facturas de apertura son las abiertas al cierre del
 * 31/12/2026 que no tienen orden de compra; la tesorería arranca el 01/01/2027.
 */
export const PAYABLES_OPENING_CUTOFF = '2027-01-01'
export const PAYMENT_METHODS = ['efectivo', 'transferencia', 'tarjeta', 'cheque', 'otro'] as const
export const PAYMENT_APPLICATIONS_MAX = 50

const money = z.number().positive().max(999_999_999).refine(value => hasDecimalScale(value, 2), 'Máximo 2 decimales.')
const signedMoney = z.number().min(-999_999_999).max(999_999_999).refine(value => hasDecimalScale(value, 2), 'Máximo 2 decimales.')
const rate = z.number().positive().max(999_999_999).refine(value => hasDecimalScale(value, 6), 'Máximo 6 decimales.')
const currency = z.enum(['MXN', 'USD'])
const reason = z.string().trim().min(3).max(1000)
const optionalText = (max: number) => z.string().trim().max(max).optional().nullable()

/** Un abono del proveedor aplicado a una o varias de sus facturas en la misma moneda. */
export const payablePaymentSchema = z.object({
  requestId: z.uuid(),
  providerId: z.uuid(),
  currencyCode: currency,
  date: purchaseDate,
  method: z.enum(PAYMENT_METHODS),
  exchangeRate: rate,
  applications: z.array(z.object({ invoiceId: z.uuid(), amount: money }))
    .min(1, 'Selecciona al menos una factura.')
    .max(PAYMENT_APPLICATIONS_MAX, `Aplica máximo ${PAYMENT_APPLICATIONS_MAX} facturas por abono.`)
}).refine(v => new Set(v.applications.map(a => a.invoiceId)).size === v.applications.length, 'No repitas facturas.')
  .refine(v => v.currencyCode !== 'MXN' || v.exchangeRate === 1, 'El tipo de cambio para MXN debe ser 1.')

export const payablePaymentVoidSchema = z.object({ reason })

/** Factura abierta al 31/12/2026 sin orden de compra (saldo inicial, CVR-18). */
export const openingInvoiceSchema = z.object({
  providerId: z.uuid(),
  currencyCode: currency,
  folio: z.string().trim().min(1).max(100),
  date: purchaseDate.refine(date => date < PAYABLES_OPENING_CUTOFF, 'La factura de apertura debe ser anterior al 01/01/2027.'),
  dueDate: purchaseDate,
  amount: money
}).refine(v => v.dueDate >= v.date, { path: ['dueDate'], message: 'Vencimiento anterior a fecha de factura.' })

export const openingInvoiceVoidSchema = z.object({ reason })

export const supplierStatementCreateSchema = z.object({
  providerId: z.uuid(),
  currencyCode: currency,
  statementDate: purchaseDate,
  /** Saldo que reporta el proveedor; puede ser cero o a favor (negativo). */
  providerBalance: signedMoney,
  reference: optionalText(120),
  notes: optionalText(2000)
})

const entity = { entityType: z.enum(['invoice', 'payment']), entityId: z.uuid() }
export const supplierStatementActionSchema = z.object({
  version: z.number().int().positive(),
  command: z.discriminatedUnion('action', [
    z.object({ action: z.literal('check'), ...entity, status: z.enum(['match', 'difference']), statementAmount: money.optional().nullable(), note: optionalText(500) })
      .refine(v => v.status === 'match' || Boolean(v.note?.trim()) || v.statementAmount != null, { path: ['note'], message: 'Indica el importe del estado de cuenta o una nota.' }),
    z.object({ action: z.literal('uncheck'), ...entity }),
    z.object({ action: z.literal('addExtra'), date: purchaseDate, reference: optionalText(120), description: z.string().trim().min(3).max(250), amount: signedMoney.refine(value => value !== 0, 'El importe no puede ser cero.') }),
    z.object({ action: z.literal('voidExtra'), id: z.uuid() }),
    z.object({ action: z.literal('void'), reason })
  ])
})

export type PayablePaymentInput = z.infer<typeof payablePaymentSchema>
export type OpeningInvoiceInput = z.infer<typeof openingInvoiceSchema>
export type SupplierStatementCreate = z.infer<typeof supplierStatementCreateSchema>
export type SupplierStatementAction = z.infer<typeof supplierStatementActionSchema>

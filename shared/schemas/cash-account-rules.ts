import * as z from 'zod'
import { LEGACY_PAYMENT_METHODS, SIIGO_PAYMENT_METHODS, paymentMethodDisplayLabel } from '../utils/paymentMethods'
import { PAYMENT_METHODS } from './payables'

/**
 * Reglas de cuenta: a qué cuenta de Tesorería de CVR van los cobros (IN) y los gastos (OUT) según
 * su método de pago y moneda. CVR solo las usa para sugerir; una persona confirma la asignación.
 */
export type CashRuleDirection = 'IN' | 'OUT'
export type CashRuleCurrency = 'MXN' | 'USD'

export interface CvrCashAccount {
  id: string
  name: string
  kind: 'CASH' | 'BANK'
  currency: CashRuleCurrency
}

/**
 * Formas que liquidan un saldo sin mover dinero: nunca llegan a una cuenta.
 * Misma lista que `NON_CASH_METHODS` en CVRTRANSPORT/shared/treasury.ts.
 */
const NON_CASH_METHODS: readonly string[] = [
  'dacion_pago', 'condonacion', 'compensacion', 'novacion', 'confusion', 'remision_deuda',
  'prescripcion_caducidad', 'satisfaccion_acreedor', 'aplicacion_anticipos'
]

/** Métodos que mueven dinero: los de cobros de pedido y los de gastos y abonos a proveedor. */
export const CASH_RULE_METHODS: Record<CashRuleDirection, readonly string[]> = {
  IN: [...SIIGO_PAYMENT_METHODS, ...LEGACY_PAYMENT_METHODS].map(method => method.key).filter(key => !NON_CASH_METHODS.includes(key)),
  OUT: PAYMENT_METHODS
}

/** Los cobros en dólares no guardan tipo de cambio y CVR no los asigna todavía (R-18). */
export const CASH_RULE_CURRENCIES: Record<CashRuleDirection, readonly CashRuleCurrency[]> = {
  IN: ['MXN'],
  OUT: ['MXN', 'USD']
}

export interface CashRuleSlot {
  direction: CashRuleDirection
  paymentMethod: string
  currencyCode: CashRuleCurrency
}

export const cashRuleKey = (slot: CashRuleSlot) => `${slot.direction}:${slot.paymentMethod}:${slot.currencyCode}`
export const cashRuleMethodLabel = (method: string) => paymentMethodDisplayLabel(method) ?? method

export function cashRuleSlots(direction: CashRuleDirection): CashRuleSlot[] {
  return CASH_RULE_METHODS[direction].flatMap(paymentMethod =>
    CASH_RULE_CURRENCIES[direction].map(currencyCode => ({ direction, paymentMethod, currencyCode })))
}

const SLOT_KEYS = new Set([...cashRuleSlots('IN'), ...cashRuleSlots('OUT')].map(cashRuleKey))

/** Solo los cambios: lo que no se envía conserva su cuenta. `cvrAccountId: null` quita la regla. */
export const cashAccountRulesSchema = z.object({
  rules: z.array(z.object({
    direction: z.enum(['IN', 'OUT']),
    paymentMethod: z.string().max(32),
    currencyCode: z.enum(['MXN', 'USD']),
    cvrAccountId: z.uuid('Selecciona una cuenta válida.').toLowerCase().nullable()
  }).refine(rule => SLOT_KEYS.has(cashRuleKey(rule)), 'Ese método de pago y moneda no admite una cuenta.'))
    .min(1, 'No hay cambios por guardar.')
    .max(SLOT_KEYS.size, 'Hay demasiadas reglas.')
    .refine(rules => new Set(rules.map(cashRuleKey)).size === rules.length, 'No repitas un método de pago y moneda.')
})

export type CashAccountRulesInput = z.output<typeof cashAccountRulesSchema>

export interface CashAccountRuleView extends CashRuleSlot {
  cvrAccountId: string
  cvrAccountName: string
  updatedByName: string
  updatedAt: string
}

export interface CashAccountRulesResponse {
  rules: CashAccountRuleView[]
  accounts: CvrCashAccount[]
  /** `error`: CVR no respondió; las reglas guardadas se muestran, pero no se pueden cambiar. */
  cvr: 'connected' | 'not_configured' | 'error'
}

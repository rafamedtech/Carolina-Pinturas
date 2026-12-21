import { canReadAllData } from '~/utils/roleAccess'
import type { UserRole } from '~/types/siigo'

export const EXPENSE_CATEGORIES = [
  'Compra de materiales',
  'Renta y servicios',
  'Transporte y combustible',
  'Mantenimiento',
  'Nómina y honorarios',
  'Publicidad',
  'Impuestos',
  'Otros'
] as const

export const EXPENSE_CURRENCIES = [
  { label: 'Peso mexicano (MXN)', value: 'MXN' },
  { label: 'Dólar estadounidense (USD)', value: 'USD' }
] as const

export type ExpenseCategory = typeof EXPENSE_CATEGORIES[number]
export type ExpenseCurrencyCode = typeof EXPENSE_CURRENCIES[number]['value']

export const ADMIN_ONLY_EXPENSE_CATEGORIES = [
  'Nómina y honorarios'
] as const satisfies readonly ExpenseCategory[]

export function canViewExpenseCategory(role: UserRole, category: string) {
  return canReadAllData(role)
    || !ADMIN_ONLY_EXPENSE_CATEGORIES.includes(category as typeof ADMIN_ONLY_EXPENSE_CATEGORIES[number])
}

export function visibleExpenseCategories(role: UserRole): readonly ExpenseCategory[] {
  return EXPENSE_CATEGORIES.filter(category => canViewExpenseCategory(role, category))
}

/** Tipos de gasto en /gastos: operativos (pagos a terceros) e internos (autoconsumo del inventario). */
export const EXPENSE_KINDS = ['operativos', 'internos'] as const
export type ExpenseKind = typeof EXPENSE_KINDS[number]

export const EXPENSE_TABS = [
  { label: 'Operativos', value: 'operativos', icon: 'i-lucide-receipt-text' },
  { label: 'Internos', value: 'internos', icon: 'i-lucide-package-minus' }
] satisfies Array<{ label: string, value: ExpenseKind, icon: string }>

/**
 * Opciones del botón «Agregar gasto», igual que el menú de «Nuevo pedido». «Gasto interno» solo
 * aparece para los roles que mueven inventario (`canWriteInternalExpenses`).
 */
export function expenseCreateItems(onSelect: (kind: ExpenseKind) => void, includeInternal = true) {
  const items = [
    {
      label: 'Gasto operativo',
      description: 'Renta, servicios, compras y pagos a proveedores.',
      icon: 'i-lucide-receipt-text',
      onSelect: () => onSelect('operativos')
    },
    {
      label: 'Gasto interno',
      description: 'Material del inventario que consume la tienda.',
      icon: 'i-lucide-package-minus',
      onSelect: () => onSelect('internos')
    }
  ]
  return [includeInternal ? items : items.slice(0, 1)]
}

export interface ExpenseCreateRequest {
  kind: ExpenseKind
  id: number
}

const mxn = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' })

/** Resumen de productos de un gasto interno: «Thinner (2) · Tape (1)». */
export function internalExpenseProducts(expense: { items: ReadonlyArray<{ productName: string, quantity: string }> }) {
  return expense.items.map(item => `${item.productName} (${Number(item.quantity).toLocaleString('es-MX', { maximumFractionDigits: 6 })})`).join(' · ')
}

/** Costo en MXN o «Costo restringido» cuando el rol no ve costos de compra. */
export function internalExpenseTotal(expense: { totalCost: number | null }) {
  return expense.totalCost === null ? 'Costo restringido' : mxn.format(expense.totalCost)
}

export function formatMxn(amount: number) {
  return mxn.format(amount)
}

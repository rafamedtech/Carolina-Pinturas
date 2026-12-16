import { describe, expect, it } from 'vitest'
import { internalExpenseCreateSchema } from '../../shared/schemas/internal-expense'
import { internalExpenseCosts, reclassifyInternalExpenses } from '../../shared/utils/internalExpense'
import { expenseCreateItems, internalExpenseProducts, internalExpenseTotal } from '../../app/utils/expense'

const valid = {
  requestId: '6f1f2c3a-6a4b-4f5e-9d3c-1a2b3c4d5e6f',
  date: '2026-12-16',
  warehouseId: '0b5a9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e',
  reason: 'Material para igualaciones',
  lines: [{ productId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', quantity: '1.5' }]
}

describe('gastos internos', () => {
  it('valúa cada partida a centavos y suma partidas redondeadas', () => {
    expect(internalExpenseCosts([
      { quantity: '3', unitCost: '33.335' },
      { quantity: '0.5', unitCost: '10.01' }
    ])).toEqual({ lines: ['100.01', '5.01'], total: '105.02' })
  })

  it('reclasifica el autoconsumo sin cambiar el total de egresos', () => {
    const result = reclassifyInternalExpenses({ materialPurchases: 300, operatingExpenses: 200, internalExpenses: 50 })
    expect(result).toEqual({ materialPurchases: 250, operatingExpenses: 250 })
    expect(result.materialPurchases + result.operatingExpenses).toBe(500)
  })

  it('valida productos, cantidades y motivo', () => {
    expect(internalExpenseCreateSchema.safeParse(valid).success).toBe(true)
    expect(internalExpenseCreateSchema.safeParse({ ...valid, lines: [] }).success).toBe(false)
    expect(internalExpenseCreateSchema.safeParse({ ...valid, reason: 'x' }).success).toBe(false)
    expect(internalExpenseCreateSchema.safeParse({ ...valid, lines: [{ ...valid.lines[0], quantity: '0' }] }).success).toBe(false)
    expect(internalExpenseCreateSchema.safeParse({ ...valid, lines: [valid.lines[0], valid.lines[0]] }).success).toBe(false)
  })

  it('ofrece las dos opciones del botón «Agregar gasto»', () => {
    const selected: string[] = []
    const [items] = expenseCreateItems(kind => selected.push(kind))
    expect(items!.map(item => item.label)).toEqual(['Gasto operativo', 'Gasto interno'])
    items!.forEach(item => item.onSelect())
    expect(selected).toEqual(['operativos', 'internos'])
  })

  it('resume productos y oculta el costo cuando el rol no lo ve', () => {
    expect(internalExpenseProducts({ items: [{ productName: 'Thinner', quantity: '2.000000' }, { productName: 'Tape', quantity: '1' }] })).toBe('Thinner (2) · Tape (1)')
    expect(internalExpenseTotal({ totalCost: null })).toBe('Costo restringido')
    expect(internalExpenseTotal({ totalCost: 105.02 })).toMatch(/105\.02/)
  })
})

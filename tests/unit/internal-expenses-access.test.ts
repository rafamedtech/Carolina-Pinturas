import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { canWriteInternalExpenses, INTERNAL_EXPENSE_WRITE_ROLES } from '../../app/utils/roleAccess'
import { expenseCreateItems } from '../../app/utils/expense'

// Registrar y anular gastos internos mueve existencias: solo admin y mostrador.

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  create: vi.fn(),
  void: vi.fn()
}))

vi.mock('../../server/utils/auth', () => ({ requireRole: mocks.requireRole }))
vi.mock('../../server/utils/internal-expenses', () => ({
  createInternalExpense: mocks.create,
  voidInternalExpense: mocks.void,
  internalExpenseForRole: (expense: unknown) => expense
}))
vi.stubGlobal('eventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
vi.stubGlobal('getRouterParam', () => '5b5f3c9e-3c1a-4a7b-9a53-1f1f2d6c7a10')
vi.stubGlobal('setResponseStatus', () => {})

const create = (await import('../../server/api/internal-expenses/index.post')).default
const voidRoute = (await import('../../server/api/internal-expenses/[id]/void.post')).default

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireRole.mockRejectedValue(createError({ statusCode: 403, statusMessage: 'Sin permiso.' }))
})

describe('permisos de gastos internos', () => {
  it('solo admin y mostrador registran y anulan', () => {
    expect(INTERNAL_EXPENSE_WRITE_ROLES).toEqual(['admin', 'mostrador'])
    expect(canWriteInternalExpenses('admin')).toBe(true)
    expect(canWriteInternalExpenses('mostrador')).toBe(true)
    expect(['vendedor', 'consulta', 'repartidor', 'igualaciones'].some(role => canWriteInternalExpenses(role as never))).toBe(false)
    expect(canWriteInternalExpenses(undefined)).toBe(false)
  })

  it('el botón «Agregar gasto» oculta «Gasto interno» a quien no mueve inventario', () => {
    const [items] = expenseCreateItems(() => {}, false)
    expect(items!.map(item => item.label)).toEqual(['Gasto operativo'])
  })

  it('POST y anular exigen INTERNAL_EXPENSE_WRITE_ROLES antes de tocar inventario', async () => {
    await expect(create({ body: {} } as never)).rejects.toMatchObject({ statusCode: 403 })
    await expect(voidRoute({ body: {} } as never)).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.requireRole).toHaveBeenNthCalledWith(1, expect.anything(), INTERNAL_EXPENSE_WRITE_ROLES)
    expect(mocks.requireRole).toHaveBeenNthCalledWith(2, expect.anything(), INTERNAL_EXPENSE_WRITE_ROLES)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.void).not.toHaveBeenCalled()
  })
})

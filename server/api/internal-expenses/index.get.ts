import * as z from 'zod'
import type { Prisma } from '../../../generated/prisma/client'
import type { InternalExpenseListResponse } from '#shared/types/internal-expense'
import { INTERNAL_EXPENSE_STATUSES } from '#shared/schemas/internal-expense'
import { purchaseDate } from '#shared/schemas/purchase'
import { canViewPurchaseFinancials, ORDER_LOGISTICS_ROLES } from '~/utils/roleAccess'
import { requireRole } from '../../utils/auth'
import { internalExpenseInclude, internalExpenseView } from '../../utils/internal-expenses'
import { usePrisma } from '../../utils/prisma'

const querySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
  page_size: z.coerce.number().int().min(1).max(100).catch(25),
  search: z.string().trim().max(200).catch(''),
  status: z.enum(INTERNAL_EXPENSE_STATUSES).optional().catch(undefined),
  warehouse_id: z.uuid().optional().catch(undefined),
  date_from: purchaseDate.optional().catch(undefined),
  date_to: purchaseDate.optional().catch(undefined)
})

export default eventHandler(async (event): Promise<InternalExpenseListResponse> => {
  const user = await requireRole(event, ORDER_LOGISTICS_ROLES)
  const showCosts = canViewPurchaseFinancials(user.role)
  const query = querySchema.parse(getQuery(event))
  const where: Prisma.InternalExpenseWhereInput = {
    AND: [
      query.search
        ? {
            OR: [
              { reason: { contains: query.search, mode: 'insensitive' } },
              { notes: { contains: query.search, mode: 'insensitive' } },
              { createdByName: { contains: query.search, mode: 'insensitive' } },
              { items: { some: { OR: [
                { productCode: { contains: query.search, mode: 'insensitive' } },
                { productName: { contains: query.search, mode: 'insensitive' } }
              ] } } },
              ...(/^\d{1,9}$/.test(query.search.replace(/^GI-/i, '')) ? [{ folio: Number(query.search.replace(/^GI-/i, '')) }] : [])
            ]
          }
        : {},
      query.date_from || query.date_to
        ? { expenseDate: {
            ...(query.date_from ? { gte: new Date(`${query.date_from}T00:00:00.000Z`) } : {}),
            ...(query.date_to ? { lte: new Date(`${query.date_to}T00:00:00.000Z`) } : {})
          } }
        : {},
      query.status ? { voidedAt: query.status === 'anulado' ? { not: null } : null } : {},
      query.warehouse_id ? { warehouseId: query.warehouse_id } : {}
    ]
  }
  const prisma = usePrisma()
  const [rows, totalResults, total] = await Promise.all([
    prisma.internalExpense.findMany({
      where,
      include: internalExpenseInclude,
      orderBy: [{ expenseDate: 'desc' }, { folio: 'desc' }],
      skip: (query.page - 1) * query.page_size,
      take: query.page_size
    }),
    prisma.internalExpense.count({ where }),
    prisma.internalExpense.aggregate({ where: { AND: [where, { voidedAt: null }] }, _sum: { totalCost: true } })
  ] as const)

  return {
    results: rows.map(row => internalExpenseView(row, showCosts)),
    filteredTotal: showCosts ? Number(total._sum.totalCost?.toString() ?? 0) : null,
    pagination: {
      page: query.page,
      pageSize: query.page_size,
      totalResults,
      totalPages: Math.ceil(totalResults / query.page_size)
    }
  }
})

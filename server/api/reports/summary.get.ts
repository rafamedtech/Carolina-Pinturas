import { addReportGroup, rankReportAmounts } from '@rafamedtech/nuxt-shared/utils'
import type { Prisma } from '../../../generated/prisma/client'
import type {
  BusinessReportSummary,
  ReportExpenseDetail,
  ReportBreakdownItem,
  ReportRankingItem
} from '~/types/reports'
import { PAYMENT_METHODS, paymentMethodLabel } from '~/utils/orderPayment'
import { requireRole } from '../../utils/auth'
import { usePrisma } from '../../utils/prisma'
import { formatDate, formatDateRange } from '../../../shared/utils/datetime'
import {
  reportDateOnly,
  reportTopDebtors,
  reportSalesChannel,
  reportSalesBeforeTax,
  reportMonthBounds,
  reportYearBounds,
  reportNumeric,
  reportMargin,
  reportPercentage,
  reportPercentageChange
} from '../../utils/reports'
import { ACTIVE_ORDER_PAYMENT } from '../../utils/order-payments'
import { INTERNAL_EXPENSE_CATEGORY, reclassifyInternalExpenses } from '../../../shared/utils/internalExpense'

const EXCLUDED_SALES_STATUSES = ['borrador', 'cancelado']

// Supplier payments for material are recorded as expenses; everything else is operating cost.
function isMaterialPurchase(expense: { category: string, purchasePaymentId: string | null }) {
  return expense.category === 'Compra de materiales' || expense.purchasePaymentId !== null
}

function expenseAmount(expense: { amount: { toString(): string } | number, exchangeRate: { toString(): string } | number }) {
  return reportNumeric(expense.amount) * reportNumeric(expense.exchangeRate)
}

export default eventHandler(async (event) => {
  await requireRole(event, ['admin'])

  const prisma = usePrisma()
  const query = getQuery(event)
  const selectedMonth = typeof query.month === 'string' ? query.month : undefined
  if (query.view !== undefined && query.view !== 'monthly' && query.view !== 'annual') {
    throw createError({ statusCode: 400, statusMessage: 'La vista seleccionada no es válida.' })
  }
  if (query.year !== undefined && typeof query.year !== 'string') {
    throw createError({ statusCode: 400, statusMessage: 'El año seleccionado no es válido.' })
  }
  const mode = query.view === 'annual' ? 'annual' : 'monthly'
  const { start, end, previousStart, totalDays, elapsedDays, dayInMs } = mode === 'annual'
    ? reportYearBounds(query.year as string | undefined)
    : reportMonthBounds(selectedMonth)
  const cutoff = new Date(start.getTime() + elapsedDays * dayInMs)
  const salesWhere = {
    statusKey: { notIn: EXCLUDED_SALES_STATUSES },
    orderDate: { gte: start, lt: cutoff }
  } satisfies Prisma.SalesOrderWhereInput

  const [orders, previousSalesResult, collections, previousCollectionsResult, expenses, previousExpenses, purchaseInvoices, internalExpenses, previousInternalExpensesResult] = await Promise.all([
    prisma.salesOrder.findMany({
      where: salesWhere,
      select: {
        id: true,
        orderDate: true,
        total: true,
        taxTotal: true,
        discountTotal: true,
        customerId: true,
        customer: { select: { isInternalOrderCustomer: true } },
        customerNameSnapshot: true,
        vendedorEmail: true,
        vendedorNombre: true,
        payments: { where: ACTIVE_ORDER_PAYMENT, select: { amount: true } },
        items: {
          select: {
            productId: true,
            productCodeSnapshot: true,
            productNameSnapshot: true,
            quantity: true,
            taxAmount: true,
            total: true,
            product: { select: { accountGroupName: true } }
          }
        }
      }
    }),
    prisma.salesOrder.findMany({
      where: {
        statusKey: { notIn: EXCLUDED_SALES_STATUSES },
        orderDate: { gte: previousStart, lt: start }
      },
      select: { total: true, taxTotal: true, customerNameSnapshot: true, customer: { select: { isInternalOrderCustomer: true } } }
    }),
    prisma.salesOrderPayment.findMany({
      where: { paymentDate: { gte: start, lt: cutoff }, ...ACTIVE_ORDER_PAYMENT },
      select: { paymentDate: true, paymentMethod: true, amount: true }
    }),
    prisma.salesOrderPayment.aggregate({
      where: { paymentDate: { gte: previousStart, lt: start }, ...ACTIVE_ORDER_PAYMENT },
      _sum: { amount: true }
    }),
    prisma.expense.findMany({
      where: { expenseDate: { gte: start, lt: cutoff } },
      orderBy: [{ expenseDate: 'desc' }, { id: 'desc' }],
      select: {
        id: true, expenseDate: true, category: true, description: true,
        providerId: true, providerNameSnapshot: true, paymentMethod: true, currencyCode: true,
        amount: true, exchangeRate: true, notes: true, purchasePaymentId: true
      }
    }),
    prisma.expense.findMany({
      where: { expenseDate: { gte: previousStart, lt: start } },
      select: { amount: true, exchangeRate: true, category: true, purchasePaymentId: true }
    }),
    prisma.purchaseInvoice.findMany({
      where: {
        voidedAt: null,
        order: { status: { notIn: ['borrador', 'cancelada'] } },
        date: { gte: previousStart, lt: cutoff }
      },
      // Las facturas de apertura no tienen orden: son saldo inicial, no compras del periodo.
      select: { date: true, amount: true, currencyCode: true }
    }),
    // Autoconsumo vigente: material del inventario propio que se reclasifica a gasto operativo.
    prisma.internalExpense.findMany({
      where: { voidedAt: null, expenseDate: { gte: start, lt: cutoff } },
      orderBy: [{ expenseDate: 'desc' }, { folio: 'desc' }],
      select: {
        id: true, folio: true, expenseDate: true, reason: true, notes: true, totalCost: true,
        warehouse: { select: { name: true } },
        items: { select: { productName: true }, orderBy: { position: 'asc' } }
      }
    }),
    prisma.internalExpense.aggregate({
      where: { voidedAt: null, expenseDate: { gte: previousStart, lt: start } },
      _sum: { totalCost: true }
    })
  ] as const)

  const grossSales = orders.reduce((sum, order) => sum + reportNumeric(order.total), 0)
  const sales = orders.reduce((sum, order) => sum + reportSalesBeforeTax(order), 0)
  const previousSales = previousSalesResult.reduce((sum, order) => sum + reportSalesBeforeTax(order), 0)
  const materialExpenses = expenses.filter(isMaterialPurchase)
  const operatingExpenseEntries = expenses.filter(expense => !isMaterialPurchase(expense))
  const internalExpensesAmount = internalExpenses.reduce((sum, expense) => sum + reportNumeric(expense.totalCost), 0)
  const previousInternalExpenses = reportNumeric(previousInternalExpensesResult._sum.totalCost ?? 0)
  const cashMaterialPurchases = materialExpenses.reduce((sum, expense) => sum + expenseAmount(expense), 0)
  const previousCashMaterialPurchases = previousExpenses.filter(isMaterialPurchase)
    .reduce((sum, expense) => sum + expenseAmount(expense), 0)
  const cashOperatingExpenses = operatingExpenseEntries.reduce((sum, expense) => sum + expenseAmount(expense), 0)
  const previousCashOperatingExpenses = previousExpenses.filter(expense => !isMaterialPurchase(expense))
    .reduce((sum, expense) => sum + expenseAmount(expense), 0)
  const { materialPurchases, operatingExpenses } = reclassifyInternalExpenses({
    materialPurchases: cashMaterialPurchases, operatingExpenses: cashOperatingExpenses, internalExpenses: internalExpensesAmount
  })
  const { materialPurchases: previousMaterialPurchases, operatingExpenses: previousOperatingExpenses } = reclassifyInternalExpenses({
    materialPurchases: previousCashMaterialPurchases, operatingExpenses: previousCashOperatingExpenses, internalExpenses: previousInternalExpenses
  })
  const purchaseInvoiceTotals = ['MXN', 'USD'].map((currencyCode) => {
    const invoices = purchaseInvoices.filter(invoice => invoice.currencyCode === currencyCode)
    const amount = invoices.filter(invoice => invoice.date >= start)
      .reduce((sum, invoice) => sum + reportNumeric(invoice.amount), 0)
    const previousAmount = invoices.filter(invoice => invoice.date < start)
      .reduce((sum, invoice) => sum + reportNumeric(invoice.amount), 0)
    return { currencyCode, amount, previousAmount, changePercentage: reportPercentageChange(amount, previousAmount) }
  })
  const collectionsAmount = collections.reduce((sum, payment) => sum + reportNumeric(payment.amount), 0)
  const previousCollections = reportNumeric(previousCollectionsResult._sum.amount)
  const expensesAmount = materialPurchases + operatingExpenses
  const previousExpensesAmount = previousMaterialPurchases + previousOperatingExpenses
  const netCashFlow = collectionsAmount - expensesAmount
  const grossProfit = sales - materialPurchases
  const previousGrossProfit = previousSales - previousMaterialPurchases
  const netProfit = grossProfit - operatingExpenses
  const previousNetProfit = previousGrossProfit - previousOperatingExpenses
  const previousNetCashFlow = previousCollections - previousExpensesAmount
  const discounts = orders.reduce((sum, order) => sum + reportNumeric(order.discountTotal), 0)
  const outstandingBalance = orders.reduce((sum, order) => {
    const paid = order.payments.reduce((paymentSum, payment) => paymentSum + reportNumeric(payment.amount), 0)
    return sum + Math.max(reportNumeric(order.total) - paid, 0)
  }, 0)

  const dailyCounts = new Map<string, number>()
  const dailyCounterSales = new Map<string, number>()
  const dailyInternalSales = new Map<string, number>()
  const dailySales = new Map<string, number>()
  const dailyCollections = new Map<string, number>()
  const dailyExpenses = new Map<string, number>()
  const dailyMaterialPurchases = new Map<string, number>()
  const dailyInternalExpenses = new Map<string, number>()

  for (const order of orders) {
    const key = reportDateOnly(order.orderDate)
    const amount = reportSalesBeforeTax(order)
    dailyCounts.set(key, (dailyCounts.get(key) ?? 0) + 1)
    const channel = reportSalesChannel(order)
    if (channel === 'counter') {
      dailyCounterSales.set(key, (dailyCounterSales.get(key) ?? 0) + amount)
    }
    if (channel === 'internal') {
      dailyInternalSales.set(key, (dailyInternalSales.get(key) ?? 0) + amount)
    }
    dailySales.set(key, (dailySales.get(key) ?? 0) + amount)
  }

  for (const payment of collections) {
    const key = reportDateOnly(payment.paymentDate)
    dailyCollections.set(key, (dailyCollections.get(key) ?? 0) + reportNumeric(payment.amount))
  }

  for (const expense of expenses) {
    const key = reportDateOnly(expense.expenseDate)
    const amount = expenseAmount(expense)
    dailyExpenses.set(key, (dailyExpenses.get(key) ?? 0) + amount)
    if (isMaterialPurchase(expense)) {
      dailyMaterialPurchases.set(key, (dailyMaterialPurchases.get(key) ?? 0) + amount)
    }
  }

  for (const expense of internalExpenses) {
    const key = reportDateOnly(expense.expenseDate)
    dailyInternalExpenses.set(key, (dailyInternalExpenses.get(key) ?? 0) + reportNumeric(expense.totalCost))
  }

  const dailyMovements = Array.from({ length: elapsedDays }, (_, index) => {
    const date = new Date(start.getTime() + index * dayInMs)
    const key = reportDateOnly(date)
    const dayCollections = dailyCollections.get(key) ?? 0
    const dayExpenses = dailyExpenses.get(key) ?? 0
    const daySales = dailySales.get(key) ?? 0
    const dayInternalExpenses = dailyInternalExpenses.get(key) ?? 0
    const dayMaterialPurchases = (dailyMaterialPurchases.get(key) ?? 0) - dayInternalExpenses
    const dayOperatingExpenses = dayExpenses - dayMaterialPurchases

    return {
      date: key,
      label: formatDate(key),
      sales: dailySales.get(key) ?? 0,
      orderCount: dailyCounts.get(key) ?? 0,
      counterSales: dailyCounterSales.get(key) ?? 0,
      sellerSales: (dailySales.get(key) ?? 0) - (dailyCounterSales.get(key) ?? 0) - (dailyInternalSales.get(key) ?? 0),
      internalSales: dailyInternalSales.get(key) ?? 0,
      collections: dayCollections,
      expenses: dayExpenses,
      netCashFlow: dayCollections - dayExpenses,
      materialPurchases: dayMaterialPurchases,
      operatingExpenses: dayOperatingExpenses,
      netProfit: daySales - dayMaterialPurchases - dayOperatingExpenses
    }
  })

  function breakdown<T>(
    entries: readonly T[],
    keyOf: (entry: T) => string,
    amountOf: (entry: T) => number,
    total: number,
    labelOf: (key: string) => string = key => key
  ): ReportBreakdownItem[] {
    const grouped = new Map<string, { amount: number, count: number }>()

    for (const entry of entries) {
      addReportGroup(grouped, keyOf(entry), amountOf(entry), () => ({ amount: 0, count: 0 }))
    }

    const rows = Array.from(grouped, ([key, value]) => ({
      key,
      label: labelOf(key),
      ...value,
      percentage: reportPercentage(value.amount, total)
    }))
    return rankReportAmounts(rows)
  }

  function ranking(
    grouped: Map<string, Omit<ReportRankingItem, 'id' | 'percentage'>>,
    total: number
  ): ReportRankingItem[] {
    const rows = Array.from(grouped, ([id, value]) => ({ ...value, id, percentage: reportPercentage(value.amount, total) }))
    return rankReportAmounts(rows, 5)
  }

  const materialProviders = new Map<string, Omit<ReportRankingItem, 'id' | 'percentage'>>()
  for (const expense of materialExpenses) {
    addReportGroup(materialProviders, expense.providerId, expenseAmount(expense), () => ({
      label: expense.providerNameSnapshot,
      detail: 'Proveedor',
      amount: 0,
      count: 0
    }))
  }

  const customers = new Map<string, Omit<ReportRankingItem, 'id' | 'percentage'>>()
  const sellers = new Map<string, Omit<ReportRankingItem, 'id' | 'percentage'>>()
  const products = new Map<string, Omit<ReportRankingItem, 'id' | 'percentage'>>()
  const productLines = new Map<string, { amount: number, count: number }>()

  for (const order of orders) {
    const orderTotal = reportSalesBeforeTax(order)
    addReportGroup(customers, order.customerId, orderTotal, () => ({
      label: order.customerNameSnapshot,
      detail: 'Cliente',
      amount: 0,
      count: 0
    }))

    if (reportSalesChannel(order) !== 'internal') {
      addReportGroup(sellers, order.vendedorEmail, orderTotal, () => ({
        label: order.vendedorNombre,
        detail: order.vendedorEmail,
        amount: 0,
        count: 0
      }))
    }

    const itemsBeforeTax = order.items.reduce((sum, item) => sum + reportNumeric(item.total) - reportNumeric(item.taxAmount), 0)
    // Distribute the order-level discount so product sales reconcile with the order's net sales.
    const itemShare = itemsBeforeTax !== 0 ? orderTotal / itemsBeforeTax : 0
    for (const item of order.items) {
      const itemAmount = (reportNumeric(item.total) - reportNumeric(item.taxAmount)) * itemShare
      addReportGroup(products, item.productId, itemAmount, () => ({
        label: item.productNameSnapshot,
        detail: item.productCodeSnapshot,
        amount: 0,
        count: 0
      }), reportNumeric(item.quantity))

      const lineKey = item.product.accountGroupName?.trim() || 'Sin línea'
      addReportGroup(productLines, lineKey, itemAmount, () => ({ amount: 0, count: 0 }))
    }
  }

  const paymentMethodOrder = new Map(PAYMENT_METHODS.map((method, index) => [method.key, index]))
  const paymentMethods = breakdown(
    collections,
    payment => payment.paymentMethod,
    payment => reportNumeric(payment.amount),
    collectionsAmount,
    paymentMethodLabel
  ).sort((a, b) => (paymentMethodOrder.get(a.key as typeof PAYMENT_METHODS[number]['key']) ?? 99)
    - (paymentMethodOrder.get(b.key as typeof PAYMENT_METHODS[number]['key']) ?? 99))

  const result: BusinessReportSummary = {
    period: {
      mode,
      label: formatDateRange(reportDateOnly(start), reportDateOnly(new Date(end.getTime() - dayInMs))),
      start: reportDateOnly(start),
      end: reportDateOnly(new Date(end.getTime() - dayInMs)),
      elapsedDays,
      totalDays
    },
    metrics: {
      salesBeforeTax: sales,
      salesBeforeTaxChangePercentage: reportPercentageChange(sales, previousSales),
      operatingExpenses,
      previousOperatingExpenses,
      operatingExpensesChangePercentage: reportPercentageChange(operatingExpenses, previousOperatingExpenses),
      materialPurchases,
      previousMaterialPurchases,
      materialPurchasesChangePercentage: reportPercentageChange(materialPurchases, previousMaterialPurchases),
      internalExpenses: internalExpensesAmount,
      previousInternalExpenses,
      internalExpensesChangePercentage: reportPercentageChange(internalExpensesAmount, previousInternalExpenses),
      grossProfit,
      previousGrossProfit,
      grossProfitChangePercentage: reportPercentageChange(grossProfit, previousGrossProfit),
      grossMarginPercentage: reportMargin(grossProfit, sales),
      previousGrossMarginPercentage: reportMargin(previousGrossProfit, previousSales),
      netProfit,
      previousNetProfit,
      netProfitChangePercentage: reportPercentageChange(netProfit, previousNetProfit),
      netMarginPercentage: reportMargin(netProfit, sales),
      previousNetMarginPercentage: reportMargin(previousNetProfit, previousSales),
      purchaseInvoiceTotals,
      sales,
      previousOrderCount: previousSalesResult.length,
      previousCounterSales: previousSalesResult.filter(order => reportSalesChannel(order) === 'counter').reduce((sum, order) => sum + reportSalesBeforeTax(order), 0),
      previousSellerSales: previousSalesResult.filter(order => reportSalesChannel(order) === 'seller').reduce((sum, order) => sum + reportSalesBeforeTax(order), 0),
      previousInternalSales: previousSalesResult.filter(order => reportSalesChannel(order) === 'internal').reduce((sum, order) => sum + reportSalesBeforeTax(order), 0),
      previousDays: Math.round((start.getTime() - previousStart.getTime()) / dayInMs),
      previousSales,
      salesChangePercentage: reportPercentageChange(sales, previousSales),
      collections: collectionsAmount,
      previousCollections,
      collectionsChangePercentage: reportPercentageChange(collectionsAmount, previousCollections),
      expenses: expensesAmount,
      previousExpenses: previousExpensesAmount,
      expensesChangePercentage: reportPercentageChange(expensesAmount, previousExpensesAmount),
      netCashFlow,
      previousNetCashFlow,
      netCashFlowChangePercentage: reportPercentageChange(netCashFlow, previousNetCashFlow),
      orderCount: orders.length,
      averageTicket: orders.length > 0 ? sales / orders.length : 0,
      discounts,
      outstandingBalance,
      collectionCoveragePercentage: reportPercentage(grossSales - outstandingBalance, grossSales)
    },
    salesChannels: ['counter', 'seller', 'internal'].map((key) => {
      const channelOrders = orders.filter(order => reportSalesChannel(order) === key)
      const amount = channelOrders.reduce((sum, order) => sum + reportSalesBeforeTax(order), 0)
      return { key, label: key === 'counter' ? 'Mostrador' : key === 'seller' ? 'Vendedor' : 'Clientes internos', amount, count: channelOrders.length, percentage: reportPercentage(amount, sales) }
    }),
    expenseDetails: expenses.map((expense): ReportExpenseDetail => ({
      id: expense.id,
      date: reportDateOnly(expense.expenseDate),
      category: expense.category,
      kind: isMaterialPurchase(expense) ? 'material' as const : 'operating' as const,
      description: expense.description,
      provider: expense.providerNameSnapshot,
      paymentMethod: paymentMethodLabel(expense.paymentMethod),
      currencyCode: expense.currencyCode,
      originalAmount: reportNumeric(expense.amount),
      exchangeRate: reportNumeric(expense.exchangeRate),
      amount: expenseAmount(expense),
      notes: expense.notes
    })).concat(internalExpenses.map(expense => ({
      id: expense.id,
      date: reportDateOnly(expense.expenseDate),
      category: INTERNAL_EXPENSE_CATEGORY,
      kind: 'internal' as const,
      description: `GI-${expense.folio} · ${expense.reason} (${expense.items.map(item => item.productName).join(', ')})`,
      provider: expense.warehouse.name,
      paymentMethod: 'Inventario propio',
      currencyCode: 'MXN',
      originalAmount: reportNumeric(expense.totalCost),
      exchangeRate: 1,
      amount: reportNumeric(expense.totalCost),
      notes: expense.notes
    }) satisfies ReportExpenseDetail)).sort((a, b) => b.date.localeCompare(a.date)),
    dailyMovements,
    paymentMethods,
    expenseCategories: breakdown(
      expenses,
      expense => expense.category,
      expenseAmount,
      expensesAmount
    ),
    operatingExpenseCategories: breakdown(
      [
        ...operatingExpenseEntries.map(expense => ({ category: expense.category, amount: expenseAmount(expense) })),
        ...internalExpenses.map(expense => ({ category: INTERNAL_EXPENSE_CATEGORY, amount: reportNumeric(expense.totalCost) }))
      ],
      expense => expense.category,
      expense => expense.amount,
      operatingExpenses
    ),
    topMaterialProviders: ranking(materialProviders, cashMaterialPurchases),
    topDebtors: reportTopDebtors(orders),
    topCustomers: ranking(customers, sales),
    topProducts: ranking(products, sales),
    salesByLine: rankReportAmounts(Array.from(productLines, ([key, value]) => ({
      key, label: key, ...value, percentage: reportPercentage(value.amount, sales)
    }))),
    topSellers: ranking(sellers, orders.filter(order => reportSalesChannel(order) !== 'internal').reduce((sum, order) => sum + reportSalesBeforeTax(order), 0))
  }

  return result
})

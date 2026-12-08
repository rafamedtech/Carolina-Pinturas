import Decimal from 'decimal.js'
import type { AppUser } from '~/types/siigo'
import type { SupplierStatementSummary, SupplierStatementView } from '~/types/purchases'
import type { SupplierStatementAction, SupplierStatementCreate } from '#shared/schemas/payables'
import { usePrisma } from './prisma'
import { purchaseAssert } from './purchase-domain'

// Conciliación con el estado de cuenta del proveedor (CVR-07). El estado de cuenta llega en PDF:
// cada factura o abono del sistema se marca como «coincide» o «diferencia», y las partidas que
// solo aparecen en el PDF se registran aparte. Nada de esto cambia saldos ni gastos.

const date = (s: string) => new Date(`${s}T00:00:00Z`)
const day = (d: Date) => d.toISOString().slice(0, 10)
const money = (value: Decimal.Value) => new Decimal(value).toDecimalPlaces(2).toNumber()

function summary(row: { id: string, providerId: string, provider: { displayName: string }, currencyCode: string, statementDate: Date, providerBalance: { toString(): string }, reference: string | null, voidedAt: Date | null, createdAt: Date }): SupplierStatementSummary {
  return {
    id: row.id, providerId: row.providerId, providerName: row.provider.displayName, currencyCode: row.currencyCode as 'MXN' | 'USD',
    statementDate: day(row.statementDate), providerBalance: Number(row.providerBalance), reference: row.reference,
    voidedAt: row.voidedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString()
  }
}

export async function listSupplierStatements(filters: { providerId?: string }) {
  const rows = await usePrisma().supplierStatement.findMany({
    where: filters.providerId ? { providerId: filters.providerId } : {},
    include: { provider: { select: { displayName: true } } },
    orderBy: [{ statementDate: 'desc' }, { createdAt: 'desc' }],
    take: 200
  })
  return rows.map(summary)
}

export async function createSupplierStatement(input: SupplierStatementCreate, user: AppUser) {
  const provider = await usePrisma().siigoCustomer.findUnique({ where: { id: input.providerId }, select: { isSupplier: true } })
  purchaseAssert(provider?.isSupplier, 'Selecciona un proveedor.')
  const row = await usePrisma().supplierStatement.create({ data: {
    providerId: input.providerId, currencyCode: input.currencyCode, statementDate: date(input.statementDate),
    providerBalance: input.providerBalance, reference: input.reference || null, notes: input.notes || null, createdBy: user.email
  } })
  return { id: row.id }
}

/**
 * Facturas y abonos vigentes del proveedor y moneda hasta la fecha del estado de cuenta, con su
 * marca. Saldo del sistema = facturas − abonos. Diferencia sin explicar = saldo del proveedor −
 * (saldo del sistema + partidas solo del estado de cuenta + diferencias de importe marcadas).
 */
export async function getSupplierStatement(id: string): Promise<SupplierStatementView> {
  const prisma = usePrisma()
  const row = await prisma.supplierStatement.findUnique({
    where: { id },
    include: { provider: { select: { displayName: true } }, checks: true, extras: { where: { voidedAt: null }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] } }
  })
  purchaseAssert(row, 'Estado de cuenta no encontrado.')
  const scope = { providerId: row.providerId, currencyCode: row.currencyCode, voidedAt: null, date: { lte: row.statementDate } }
  const [invoices, payments] = await Promise.all([
    prisma.purchaseInvoice.findMany({ where: { ...scope, OR: [{ opening: true }, { order: { status: { notIn: ['borrador', 'cancelada'] } } }] }, include: { order: { select: { folio: true } } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }),
    prisma.purchasePayment.findMany({ where: scope, include: { applications: { where: { voidedAt: null }, include: { invoice: { select: { folio: true } } } } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] })
  ])
  const check = (entityType: 'invoice' | 'payment', entityId: string) => {
    const found = row.checks.find(c => c.entityType === entityType && c.entityId === entityId)
    return found ? { status: found.status as 'match' | 'difference', statementAmount: found.statementAmount === null ? null : Number(found.statementAmount), note: found.note } : null
  }
  const rows = [
    ...invoices.map(i => ({
      entityType: 'invoice' as const, entityId: i.id, date: day(i.date), reference: i.folio,
      description: i.opening ? 'Factura de apertura' : `Factura · OC-${i.order?.folio ?? ''}`, charge: Number(i.amount), credit: 0, check: check('invoice', i.id)
    })),
    ...payments.map(p => ({
      entityType: 'payment' as const, entityId: p.id, date: day(p.date), reference: p.method,
      description: `Abono · ${p.applications.map(a => a.invoice.folio).join(', ')}`, charge: 0, credit: Number(p.amount), check: check('payment', p.id)
    }))
  ].sort((a, b) => a.date.localeCompare(b.date))
  const systemBalance = rows.reduce((sum, r) => sum.plus(r.charge).minus(r.credit), new Decimal(0))
  const extrasTotal = row.extras.reduce((sum, e) => sum.plus(e.amount.toString()), new Decimal(0))
  // Una diferencia con importe del estado de cuenta explica (importe del PDF − importe registrado).
  const adjustments = rows.reduce((sum, r) => {
    if (r.check?.status !== 'difference' || r.check.statementAmount === null) return sum
    return r.entityType === 'invoice' ? sum.plus(new Decimal(r.check.statementAmount).minus(r.charge)) : sum.minus(new Decimal(r.check.statementAmount).minus(r.credit))
  }, new Decimal(0))
  return {
    ...summary(row),
    notes: row.notes, version: row.version, voidReason: row.voidReason, createdBy: row.createdBy,
    rows,
    extras: row.extras.map(e => ({ id: e.id, date: day(e.date), reference: e.reference, description: e.description, amount: Number(e.amount) })),
    totals: {
      systemBalance: money(systemBalance),
      extras: money(extrasTotal),
      adjustments: money(adjustments),
      unexplained: money(new Decimal(row.providerBalance.toString()).minus(systemBalance).minus(extrasTotal).minus(adjustments)),
      matched: rows.filter(r => r.check?.status === 'match').length,
      differences: rows.filter(r => r.check?.status === 'difference').length + row.extras.length,
      pending: rows.filter(r => !r.check).length
    }
  }
}

export async function mutateSupplierStatement(id: string, input: SupplierStatementAction, user: AppUser) {
  const c = input.command
  await usePrisma().$transaction(async (tx) => {
    const locked = await tx.supplierStatement.updateMany({ where: { id, version: input.version, voidedAt: null }, data: { version: { increment: 1 } } })
    purchaseAssert(locked.count === 1, 'El estado de cuenta cambió o está anulado. Recarga antes de continuar.')
    const statement = await tx.supplierStatement.findUniqueOrThrow({ where: { id } })
    if (c.action === 'check') {
      const where = { id: c.entityId, providerId: statement.providerId, currencyCode: statement.currencyCode, date: { lte: statement.statementDate }, voidedAt: null }
      const exists = c.entityType === 'invoice'
        ? await tx.purchaseInvoice.count({ where: { ...where, OR: [{ opening: true }, { order: { status: { notIn: ['borrador', 'cancelada'] } } }] } })
        : await tx.purchasePayment.count({ where })
      purchaseAssert(exists === 1, 'El registro no pertenece a este estado de cuenta.')
      const data = { status: c.status, statementAmount: c.status === 'difference' ? c.statementAmount ?? null : null, note: c.note || null, createdBy: user.email, createdAt: new Date() }
      await tx.supplierStatementCheck.upsert({
        where: { statementId_entityType_entityId: { statementId: id, entityType: c.entityType, entityId: c.entityId } },
        create: { statementId: id, entityType: c.entityType, entityId: c.entityId, ...data },
        update: data
      })
    } else if (c.action === 'uncheck') {
      await tx.supplierStatementCheck.deleteMany({ where: { statementId: id, entityType: c.entityType, entityId: c.entityId } })
    } else if (c.action === 'addExtra') {
      await tx.supplierStatementExtra.create({ data: { statementId: id, date: date(c.date), reference: c.reference || null, description: c.description, amount: c.amount, createdBy: user.email } })
    } else if (c.action === 'voidExtra') {
      const voided = await tx.supplierStatementExtra.updateMany({ where: { id: c.id, statementId: id, voidedAt: null }, data: { voidedAt: new Date() } })
      purchaseAssert(voided.count === 1, 'Partida no vigente.')
    } else {
      await tx.supplierStatement.update({ where: { id }, data: { voidedAt: new Date(), voidReason: c.reason } })
    }
  })
  return getSupplierStatement(id)
}

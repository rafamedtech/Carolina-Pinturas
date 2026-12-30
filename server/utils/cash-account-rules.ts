import type { AppUser } from '~/types/siigo'
import { cashRuleMethodLabel, type CashAccountRulesInput, type CashAccountRulesResponse, type CashAccountRuleView, type CvrCashAccount } from '#shared/schemas/cash-account-rules'
import { cvrQueryConfigured, listCvrCashAccounts } from './cvr-integration'
import { usePrisma } from './prisma'

async function readRules(): Promise<CashAccountRuleView[]> {
  const rows = await usePrisma().cashAccountRule.findMany({
    orderBy: [{ direction: 'asc' }, { paymentMethod: 'asc' }, { currencyCode: 'asc' }]
  })
  return rows.map(row => ({
    direction: row.direction as CashAccountRuleView['direction'],
    paymentMethod: row.paymentMethod,
    currencyCode: row.currencyCode as CashAccountRuleView['currencyCode'],
    cvrAccountId: row.cvrAccountId,
    cvrAccountName: row.cvrAccountName,
    updatedByName: row.updatedByName,
    updatedAt: row.updatedAt.toISOString()
  }))
}

/** Reglas guardadas y cuentas disponibles. Si CVR falla, las reglas se muestran igual. */
export async function getCashAccountRules(): Promise<CashAccountRulesResponse> {
  if (!cvrQueryConfigured()) return { rules: await readRules(), accounts: [], cvr: 'not_configured' }
  const [rules, accounts] = await Promise.all([readRules(), listCvrCashAccounts().catch(() => null)])
  return { rules, accounts: accounts ?? [], cvr: accounts ? 'connected' : 'error' }
}

/** Guarda solo los cambios recibidos. Cada cuenta se comprueba contra CVR antes de escribir. */
export async function saveCashAccountRules(input: CashAccountRulesInput, user: Pick<AppUser, 'name' | 'email'>) {
  const accounts = new Map<string, CvrCashAccount>()
  // Quitar reglas no necesita consultar CVR.
  if (input.rules.some(rule => rule.cvrAccountId)) {
    for (const account of await listCvrCashAccounts()) accounts.set(account.id.toLowerCase(), account)
  }

  // Mismo orden de escritura en todos los guardados: dos simultáneos no se interbloquean.
  const ordered = [...input.rules].sort((a, b) =>
    `${a.direction}|${a.paymentMethod}|${a.currencyCode}`.localeCompare(`${b.direction}|${b.paymentMethod}|${b.currencyCode}`))
  const changes = ordered.map((rule) => {
    const { cvrAccountId, ...slot } = rule
    if (!cvrAccountId) return { slot, account: null }
    const label = `${cashRuleMethodLabel(rule.paymentMethod)} · ${rule.currencyCode}`
    // CVR solo devuelve cuentas activas y propias: una inactiva, externa o de un taller no aparece.
    const account = accounts.get(cvrAccountId)
    if (!account) {
      throw createError({ statusCode: 400, statusMessage: `La cuenta de ${label} no existe o está inactiva en CVR. Recarga y elige otra.` })
    }
    if (account.currency !== rule.currencyCode) {
      throw createError({ statusCode: 400, statusMessage: `La cuenta ${account.name} es en ${account.currency} y no puede recibir ${label}.` })
    }
    return { slot, account }
  })

  const prisma = usePrisma()
  await prisma.$transaction(changes.map(({ slot, account }) => {
    if (!account) return prisma.cashAccountRule.deleteMany({ where: slot })
    const data = {
      cvrAccountId: account.id,
      cvrAccountName: account.name,
      updatedByName: user.name,
      updatedByEmail: user.email
    }
    return prisma.cashAccountRule.upsert({
      where: { direction_paymentMethod_currencyCode: slot },
      create: { ...slot, ...data },
      update: data
    })
  }))
}

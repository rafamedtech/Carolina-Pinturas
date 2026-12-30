import { readFileSync } from 'node:fs'
import { createError } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CASH_RULE_METHODS, cashAccountRulesSchema, cashRuleSlots } from '../../shared/schemas/cash-account-rules'

// Reglas de cuenta por método de pago. La guarda (`requireRole`), la validación y el cliente de CVR son
// los reales; solo se simulan la sesión, la base y la respuesta HTTP de CVR.
const mocks = vi.hoisted(() => ({
  claims: vi.fn(),
  profile: vi.fn(),
  findMany: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
  transaction: vi.fn(),
  fetch: vi.fn(),
  body: vi.fn(),
  config: { url: 'https://cvr.example.test', token: 't'.repeat(40) }
}))
vi.mock('#app/nuxt', async importOriginal => ({ ...(await importOriginal<object>()), useRuntimeConfig: () => ({ cvrIntegration: mocks.config }) }))
vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({
    appUser: { findUnique: mocks.profile },
    cashAccountRule: { findMany: mocks.findMany, upsert: mocks.upsert, deleteMany: mocks.deleteMany },
    $transaction: mocks.transaction
  })
}))
vi.mock('../../server/utils/supabase', () => ({ getVerifiedSupabaseClaims: mocks.claims }))
vi.mock('h3', async original => ({
  ...await original<typeof import('h3')>(),
  getMethod: (event: { method: string }) => event.method,
  getRequestURL: () => new URL('http://localhost/api/cvr/cash-account-rules'),
  getQuery: () => ({})
}))
vi.stubGlobal('eventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('readBody', mocks.body)
vi.stubGlobal('$fetch', mocks.fetch)

type Handler = (event: never) => Promise<unknown>
const getRoute = (await import('../../server/api/cvr/cash-account-rules.get')).default as unknown as Handler
const putRoute = (await import('../../server/api/cvr/cash-account-rules.put')).default as unknown as Handler
const read = () => getRoute({ method: 'GET' } as never)
const save = (rules: unknown) => {
  mocks.body.mockResolvedValue({ rules })
  return putRoute({ method: 'PUT' } as never)
}

const CASH = '10000000-0000-4000-8000-00000000000a'
const USD = '10000000-0000-4000-8000-00000000000b'
const OTHER = '10000000-0000-4000-8000-00000000000c'
const accounts = [
  { id: CASH, name: 'Caja tienda', kind: 'CASH', currency: 'MXN' },
  { id: USD, name: 'Banco dólares', kind: 'BANK', currency: 'USD' }
]
const rule = (change: object = {}) => ({ direction: 'IN', paymentMethod: 'efectivo', currencyCode: 'MXN', cvrAccountId: CASH, ...change })
const savedRow = {
  id: 'r1', direction: 'IN', paymentMethod: 'efectivo', currencyCode: 'MXN', cvrAccountId: CASH, cvrAccountName: 'Caja tienda',
  updatedByName: 'Prueba', updatedByEmail: 'admin@example.test', createdAt: new Date('2027-01-02T00:00:00Z'), updatedAt: new Date('2027-01-02T00:00:00Z')
}

function signInAs(role: string) {
  mocks.claims.mockResolvedValue({ sub: 'user' })
  mocks.profile.mockResolvedValue({ userId: 'user', name: 'Prueba', email: `${role}@example.test`, role, active: true })
}
function expectNothingWritten() {
  expect(mocks.transaction).not.toHaveBeenCalled()
  expect(mocks.upsert).not.toHaveBeenCalled()
  expect(mocks.deleteMany).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.config = { url: 'https://cvr.example.test', token: 't'.repeat(40) }
  mocks.findMany.mockResolvedValue([savedRow])
  mocks.transaction.mockResolvedValue([])
  mocks.fetch.mockResolvedValue(accounts)
  signInAs('admin')
})

describe('permisos', () => {
  it.each(['mostrador', 'vendedor', 'repartidor', 'igualaciones', 'consulta'])('%s no lee ni guarda reglas', async (role) => {
    signInAs(role)
    await expect(read()).rejects.toMatchObject({ statusCode: 403 })
    await expect(save([rule()])).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.findMany).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
    expectNothingWritten()
  })

  it('sin sesión responde 401', async () => {
    mocks.claims.mockResolvedValue(null)
    await expect(read()).rejects.toMatchObject({ statusCode: 401 })
    await expect(save([rule()])).rejects.toMatchObject({ statusCode: 401 })
    expectNothingWritten()
  })

  it('admin lee las reglas con las cuentas de CVR', async () => {
    await expect(read()).resolves.toEqual({
      cvr: 'connected',
      accounts,
      rules: [{ direction: 'IN', paymentMethod: 'efectivo', currencyCode: 'MXN', cvrAccountId: CASH, cvrAccountName: 'Caja tienda', updatedByName: 'Prueba', updatedAt: '2027-01-02T00:00:00.000Z' }]
    })
    expect(mocks.fetch).toHaveBeenCalledWith('/api/integrations/carolina/cash-accounts', expect.objectContaining({
      baseURL: 'https://cvr.example.test',
      headers: { Authorization: `Bearer ${'t'.repeat(40)}` }
    }))
  })
})

describe('guardar', () => {
  it('guarda la cuenta con el nombre de CVR y el autor, y quita la regla sin cuenta', async () => {
    await save([rule({ cvrAccountName: 'Nombre inventado' }), rule({ direction: 'OUT', paymentMethod: 'cheque', currencyCode: 'USD', cvrAccountId: null })])
    const slot = { direction: 'IN', paymentMethod: 'efectivo', currencyCode: 'MXN' }
    const data = { cvrAccountId: CASH, cvrAccountName: 'Caja tienda', updatedByName: 'Prueba', updatedByEmail: 'admin@example.test' }
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      where: { direction_paymentMethod_currencyCode: slot }, create: { ...slot, ...data }, update: data
    })
    expect(mocks.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { direction: 'OUT', paymentMethod: 'cheque', currencyCode: 'USD' } })
    expect(mocks.transaction).toHaveBeenCalledOnce()
  })

  it('rechaza una cuenta que CVR no devuelve: inexistente o inactiva', async () => {
    await expect(save([rule({ cvrAccountId: OTHER })])).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('no existe o está inactiva') })
    // La misma cuenta deja de admitirse cuando CVR la desactiva.
    mocks.fetch.mockResolvedValue(accounts.filter(account => account.id !== CASH))
    await expect(save([rule()])).rejects.toMatchObject({ statusCode: 400 })
    expectNothingWritten()
  })

  it('rechaza una cuenta de otra moneda', async () => {
    await expect(save([rule({ cvrAccountId: USD })])).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('USD') })
    await expect(save([rule({ direction: 'OUT', currencyCode: 'USD' })])).rejects.toMatchObject({ statusCode: 400 })
    expectNothingWritten()
  })

  it('una cuenta inválida impide guardar todo el envío', async () => {
    await expect(save([rule(), rule({ paymentMethod: 'cheque', cvrAccountId: OTHER })])).rejects.toMatchObject({ statusCode: 400 })
    expectNothingWritten()
  })

  it('sin poder comprobar la cuenta en CVR no guarda', async () => {
    mocks.fetch.mockRejectedValue(new Error('ECONNREFUSED'))
    await expect(save([rule()])).rejects.toMatchObject({ statusCode: 502 })
    mocks.fetch.mockResolvedValue([{ id: 'x' }])
    await expect(save([rule()])).rejects.toMatchObject({ statusCode: 502 })
    mocks.fetch.mockRejectedValue(Object.assign(new Error('fetch'), { response: { status: 401 } }))
    await expect(save([rule()])).rejects.toMatchObject({ statusCode: 503 })
    mocks.config = { url: '', token: '' }
    await expect(save([rule()])).rejects.toMatchObject({ statusCode: 503 })
    expectNothingWritten()
  })

  it.each([
    ['vacío', []],
    ['repetido', [rule(), rule({ cvrAccountId: null })]],
    ['con un método que no mueve dinero', [rule({ paymentMethod: 'condonacion' })]],
    ['con un método desconocido', [rule({ paymentMethod: 'trueque' })]],
    ['con un método de cobro en un gasto', [rule({ direction: 'OUT', paymentMethod: 'vales_despensa' })]],
    ['con un cobro en dólares (R-18)', [rule({ currencyCode: 'USD', cvrAccountId: USD })]],
    ['con un id que no es UUID', [rule({ cvrAccountId: 'caja' })]]
  ])('rechaza un envío %s sin consultar CVR', async (_name, rules) => {
    await expect(save(rules)).rejects.toMatchObject({ statusCode: 400 })
    expect(mocks.fetch).not.toHaveBeenCalled()
    expectNothingWritten()
  })
})

describe('CVR sin respuesta', () => {
  it('muestra lo guardado y distingue sin configurar de error', async () => {
    mocks.fetch.mockRejectedValue(new Error('ECONNREFUSED'))
    await expect(read()).resolves.toMatchObject({ cvr: 'error', accounts: [], rules: [{ cvrAccountName: 'Caja tienda' }] })
    mocks.fetch.mockClear()
    mocks.config = { url: 'https://cvr.example.test', token: '' }
    await expect(read()).resolves.toMatchObject({ cvr: 'not_configured', accounts: [], rules: [{ cvrAccountName: 'Caja tienda' }] })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
})

describe('métodos', () => {
  it('solo ofrece los que mueven dinero', () => {
    expect(CASH_RULE_METHODS.IN).toEqual([
      'efectivo', 'cheque', 'transferencia', 'tarjeta_credito', 'monedero_electronico', 'dinero_electronico', 'vales_despensa',
      'pago_subrogacion', 'pago_consignacion', 'tarjeta_debito', 'tarjeta_servicios', 'intermediario_pagos', 'tarjeta', 'otro'
    ])
    expect(CASH_RULE_METHODS.OUT).toEqual(['efectivo', 'transferencia', 'tarjeta', 'cheque', 'otro'])
    const rules = [...cashRuleSlots('IN'), ...cashRuleSlots('OUT')].map(slot => ({ ...slot, cvrAccountId: null }))
    expect(cashAccountRulesSchema.safeParse({ rules }).success).toBe(true)
  })
})

describe('migración', () => {
  const file = new URL('../../supabase/migrations/20261230024853_cash_account_rules.sql', import.meta.url)
  const sql = readFileSync(file, 'utf8').replace(/^--.*$/gm, '')

  it('es aditiva, única por dirección, método y moneda, y sin acceso público', () => {
    expect(sql).not.toMatch(/\b(DROP|ALTER TABLE (?!public\.cash_account_rules\b)|UPDATE|DELETE|TRUNCATE|CREATE POLICY)\b/i)
    expect(sql).toMatch(/CREATE UNIQUE INDEX[^;]+\(direction, payment_method, currency_code\)/)
    expect(sql).toMatch(/ALTER TABLE public\.cash_account_rules ENABLE ROW LEVEL SECURITY/)
    expect(sql).toMatch(/REVOKE ALL ON public\.cash_account_rules FROM anon, authenticated/)
  })
})

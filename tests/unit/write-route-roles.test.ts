import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createError } from 'h3'
import ts from 'typescript'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Las guardas (`requireUser`/`requireRole`) son las reales; solo se simulan la sesión, Prisma y los servicios.
const mocks = vi.hoisted(() => ({
  claims: vi.fn(),
  profile: vi.fn(),
  findPayment: vi.fn(),
  transaction: vi.fn(),
  getOrder: vi.fn(),
  voidOrderPayment: vi.fn(),
  saveOrderCredit: vi.fn(),
  createReceipt: vi.fn(),
  voidReceipt: vi.fn(),
  executeInventory: vi.fn(),
  body: vi.fn()
}))
vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({
    appUser: { findUnique: mocks.profile },
    salesOrderPayment: { findUnique: mocks.findPayment },
    $transaction: mocks.transaction
  })
}))
vi.mock('../../server/utils/supabase', () => ({ getVerifiedSupabaseClaims: mocks.claims }))
vi.mock('h3', async original => ({
  ...await original<typeof import('h3')>(),
  getMethod: (event: { method: string }) => event.method,
  getRequestURL: (event: { path: string }) => new URL(event.path, 'http://localhost'),
  getQuery: () => ({})
}))
vi.mock('../../server/utils/orders', async original => ({
  ...await original<typeof import('../../server/utils/orders')>(),
  getOrder: mocks.getOrder
}))
vi.mock('../../server/utils/order-payments', async original => ({
  ...await original<typeof import('../../server/utils/order-payments')>(),
  voidOrderPayment: mocks.voidOrderPayment,
  orderPaymentView: (payment: unknown) => payment
}))
vi.mock('../../server/utils/receivables', async original => ({
  ...await original<typeof import('../../server/utils/receivables')>(),
  saveOrderCredit: mocks.saveOrderCredit,
  createReceipt: mocks.createReceipt,
  voidReceipt: mocks.voidReceipt
}))
vi.mock('../../server/utils/inventory', async original => ({
  ...await original<typeof import('../../server/utils/inventory')>(),
  executeInventory: mocks.executeInventory
}))

const uuid = '00000000-0000-4000-8000-000000000001'
vi.stubGlobal('eventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', createError)
vi.stubGlobal('getRouterParam', () => uuid)
vi.stubGlobal('readBody', mocks.body)

type Handler = (event: never) => Promise<unknown>
const load = async (module: Promise<unknown>) => ((await module) as { default: Handler }).default

const ROLES = ['admin', 'mostrador', 'vendedor', 'repartidor', 'igualaciones', 'consulta'] as const
type Role = typeof ROLES[number]

// Los permisos se escriben de forma literal: cambiar una constante del producto debe hacer fallar la prueba.
const routes: { route: string, handler: Handler, allowed: Role[], body: unknown, services: ReturnType<typeof vi.fn>[] }[] = [
  {
    route: 'orders/[id]/payments/index.post',
    handler: await load(import('../../server/api/orders/[id]/payments/index.post')),
    allowed: ['admin', 'mostrador', 'vendedor'],
    body: { destination: 'local', requestId: uuid, amount: 100, date: '2026-11-27', paymentMethod: 'efectivo' },
    services: [mocks.getOrder, mocks.transaction]
  },
  {
    route: 'orders/[id]/payments/[paymentId]/void.post',
    handler: await load(import('../../server/api/orders/[id]/payments/[paymentId]/void.post')),
    allowed: ['admin'],
    body: { reason: 'Error de captura' },
    services: [mocks.voidOrderPayment]
  },
  {
    route: 'orders/[id]/credit/index.post',
    handler: await load(import('../../server/api/orders/[id]/credit/index.post')),
    allowed: ['admin'],
    body: { authorizedById: uuid, collectorId: uuid },
    services: [mocks.saveOrderCredit]
  },
  {
    route: 'receivables/receipts/index.post',
    handler: await load(import('../../server/api/receivables/receipts/index.post')),
    allowed: ['admin'],
    body: { requestId: uuid, customerId: uuid, currencyCode: 'MXN', date: '2026-11-27', paymentMethod: 'efectivo', amount: 100, applications: [{ orderId: uuid, amount: 100 }] },
    services: [mocks.createReceipt]
  },
  {
    route: 'receivables/receipts/[id]/void.post',
    handler: await load(import('../../server/api/receivables/receipts/[id]/void.post')),
    allowed: ['admin'],
    body: { reason: 'Error de captura' },
    services: [mocks.voidReceipt]
  },
  {
    route: 'inventory/actions.post',
    handler: await load(import('../../server/api/inventory/actions.post')),
    allowed: ['admin', 'mostrador'],
    body: { requestId: uuid, command: { action: 'activate', version: 1 } },
    services: [mocks.executeInventory]
  }
]

const event = (route: string) => ({ method: 'POST', path: `/api/${route.replace(/(\/index)?\.post$/, '').replace(/\[\w+\]/g, uuid)}` }) as never

function signInAs(role: Role) {
  mocks.claims.mockResolvedValue({ sub: 'user' })
  mocks.profile.mockResolvedValue({ userId: 'user', name: 'Prueba', email: `${role}@example.test`, role, active: true })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findPayment.mockResolvedValue(null)
  mocks.transaction.mockResolvedValue({ id: 'ok' })
  mocks.getOrder.mockResolvedValue({ status: { key: 'nuevo' }, total: 100, currencyCode: 'MXN' })
  for (const service of [mocks.voidOrderPayment, mocks.saveOrderCredit, mocks.createReceipt, mocks.voidReceipt, mocks.executeInventory]) {
    service.mockResolvedValue({ id: 'ok' })
  }
})

describe.each(routes)('roles de $route', ({ route, handler, allowed, body, services }) => {
  beforeEach(() => mocks.body.mockResolvedValue(body))

  async function expectServiceReached() {
    await expect(handler(event(route))).resolves.toEqual({ id: 'ok' })
    for (const service of services) expect(service).toHaveBeenCalledOnce()
  }

  it.each(ROLES.filter(role => allowed.includes(role)))('permite %s', async (role) => {
    signInAs(role)
    await expectServiceReached()
  })

  it.each(ROLES.filter(role => !allowed.includes(role)))('rechaza %s con 403 sin llamar al servicio', async (role) => {
    signInAs(role)
    await expect(handler(event(route))).rejects.toMatchObject({ statusCode: 403 })
    for (const service of services) expect(service).not.toHaveBeenCalled()

    // Control positivo: la misma petición pasa cuando solo cambia el rol.
    signInAs('admin')
    await expectServiceReached()
  })

  it('responde 401 sin sesión y no llama al servicio', async () => {
    mocks.claims.mockResolvedValue(null)
    await expect(handler(event(route))).rejects.toMatchObject({ statusCode: 401 })
    for (const service of services) expect(service).not.toHaveBeenCalled()
  })
})

/** Nombres de las funciones que el código llama; ignora comentarios, textos e imports. */
function calledFunctions(source: string) {
  const calls = new Set<string>()
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.add(node.expression.text)
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('route.ts', source, ts.ScriptTarget.Latest, true))
  return calls
}

function hasGuard(source: string) {
  const calls = calledFunctions(source)
  return calls.has('requireUser') || calls.has('requireRole')
}

// Rutas sin `requireUser`/`requireRole`. `guard` es la guarda propia que deben seguir llamando.
const UNGUARDED: Record<string, { reason: string, guard?: string }> = {
  'auth/session.get.ts': { reason: 'Informa la sesión actual; sin sesión responde con usuario nulo.' },
  'catalog/prices.get.ts': { reason: 'Lista de precios pública.' },
  'auth/session-user.put.ts': { reason: 'Autoriza la cuenta real aunque el perfil elegido sea de solo consulta.', guard: 'requireUserSwitchActor' },
  'auth/session-users.get.ts': { reason: 'Autoriza la cuenta real para listar los perfiles disponibles.', guard: 'requireUserSwitchActor' }
}

const apiDir = fileURLToPath(new URL('../../server/api', import.meta.url))
const apiRoutes = readdirSync(apiDir, { recursive: true, encoding: 'utf8' })
  .filter(file => /\.[cm]?[jt]s$/.test(file))
  .map(file => relative(apiDir, join(apiDir, file)).split(sep).join('/'))
  .sort()
const readRoute = (route: string) => readFileSync(join(apiDir, route), 'utf8')

describe('guardas en server/api', () => {
  it('toda ruta llama a requireUser o requireRole, salvo las excepciones', () => {
    expect(apiRoutes.length).toBeGreaterThan(0)
    expect(apiRoutes.filter(route => !(route in UNGUARDED) && !hasGuard(readRoute(route)))).toEqual([])
  })

  it.each(Object.entries(UNGUARDED))('la excepción %s sigue vigente', (route, { reason, guard }) => {
    expect(reason).not.toBe('')
    expect(apiRoutes).toContain(route)
    expect(hasGuard(readRoute(route)), 'ya tiene guarda: quítala de las excepciones').toBe(false)
    if (guard) expect([...calledFunctions(readRoute(route))]).toContain(guard)
  })

  it('el recorrido detecta rutas sin guarda', () => {
    for (const source of [
      'export default eventHandler(async () => ({ ok: true }))',
      'import { requireRole, requireUser } from \'../utils/auth\'\nexport default eventHandler(async () => 1)',
      '// await requireUser(event)\n/* requireRole(event, []) */\nexport default eventHandler(async () => 1)',
      'export default eventHandler(async () => \'requireUser(event)\')'
    ]) expect(hasGuard(source), source).toBe(false)
  })

  it('el recorrido acepta rutas con guarda', () => {
    for (const source of [
      'export default eventHandler(async (event) => { await requireUser(event) })',
      'export default eventHandler(async (event) => { const user = await requireRole(event, [\'admin\']); return user })'
    ]) expect(hasGuard(source), source).toBe(true)
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'

const ACTOR_ID = '11111111-1111-4111-8111-111111111111'
const TARGET_ID = '22222222-2222-4222-8222-222222222222'

const mocks = vi.hoisted(() => ({
  claims: vi.fn(),
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  body: vi.fn(),
  cookies: new Map<string, string>()
}))
vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({ appUser: { findUnique: mocks.findUnique, findFirst: mocks.findFirst, findMany: mocks.findMany } })
}))
vi.mock('../../server/utils/supabase', () => ({ getVerifiedSupabaseClaims: mocks.claims }))
vi.mock('h3', async original => ({
  ...await original<typeof import('h3')>(),
  getMethod: (event: { method: string }) => event.method,
  getRequestURL: (event: { path: string }) => new URL(event.path, 'http://localhost'),
  getQuery: () => ({}),
  getCookie: (_event: unknown, name: string) => mocks.cookies.get(name),
  deleteCookie: (_event: unknown, name: string) => mocks.cookies.delete(name)
}))
vi.stubGlobal('createError', createError)
vi.stubGlobal('eventHandler', (handler: unknown) => handler)
vi.stubGlobal('readBody', mocks.body)
vi.stubGlobal('deleteCookie', (_event: unknown, name: string) => mocks.cookies.delete(name))
vi.stubGlobal('setCookie', (_event: unknown, name: string, value: string) => {
  mocks.cookies.set(name, value)
})

const { canSwitchUsers, getAppSession, requireRole } = await import('../../server/utils/auth')
const { recordAuditEvent } = await import('../../server/utils/audit')
const listUsers = (await import('../../server/api/auth/session-users.get')).default
const switchUser = (await import('../../server/api/auth/session-user.put')).default

const event = (method = 'GET', path = '/api/orders') => ({ method, path }) as never
const actor = { userId: ACTOR_ID, name: 'Admin', email: 'rafamed.tech@gmail.com', role: 'admin', active: true, repartidor: null }
const target = { userId: TARGET_ID, name: 'Consulta', email: 'consulta@example.test', role: 'consulta', active: true, repartidor: null }
const profiles: Record<string, unknown> = {}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cookies.clear()
  profiles[ACTOR_ID] = actor
  profiles[TARGET_ID] = target
  mocks.claims.mockResolvedValue({ sub: ACTOR_ID })
  mocks.findUnique.mockImplementation(async ({ where }: { where: { userId: string } }) => profiles[where.userId] ?? null)
  mocks.findFirst.mockImplementation(async ({ where }: { where: { userId: string } }) => {
    const profile = profiles[where.userId] as typeof target | undefined
    return profile?.active ? { userId: profile.userId } : null
  })
})

describe('cambiar usuario en Pinturas', () => {
  it('solo autoriza a los administradores de la lista', () => {
    expect(canSwitchUsers({ role: 'admin', email: 'RAFAMED.TECH@gmail.com' })).toBe(true)
    expect(canSwitchUsers({ role: 'admin', email: 'CarolinaPinturas@cvrtransportinc.com' })).toBe(true)
    expect(canSwitchUsers({ role: 'vendedor', email: 'carolinapinturas@cvrtransportinc.com' })).toBe(false)
    expect(canSwitchUsers({ role: 'admin', email: 'otro@example.test' })).toBe(false)
    expect(canSwitchUsers({ role: 'mostrador', email: 'rafamed.tech@gmail.com' })).toBe(false)
  })

  it('aplica el perfil elegido con su rol y conserva la cuenta real', async () => {
    mocks.cookies.set('pinturas-user-switch', TARGET_ID)
    const user = await getAppSession(event())
    expect(user).toMatchObject({ id: TARGET_ID, role: 'consulta', userSwitch: { id: ACTOR_ID, name: 'Admin' } })
    await expect(requireRole(event('POST', '/api/expenses'), ['admin'])).rejects.toMatchObject({ statusCode: 403 })
    await expect(getAppSession(event(), { ignoreUserSwitch: true })).resolves.toMatchObject({ id: ACTOR_ID })
  })

  it('ignora la cookie de cuentas no autorizadas', async () => {
    profiles[ACTOR_ID] = { ...actor, email: 'otro@example.test' }
    mocks.cookies.set('pinturas-user-switch', TARGET_ID)
    const user = await getAppSession(event())
    expect(user).toMatchObject({ id: ACTOR_ID })
    expect(user?.userSwitch).toBeUndefined()
  })

  it.each(['no-es-uuid', TARGET_ID])('borra la cookie inválida o de un usuario inactivo (%s)', async (value) => {
    profiles[TARGET_ID] = { ...target, active: false }
    mocks.cookies.set('pinturas-user-switch', value)
    await expect(getAppSession(event())).resolves.toMatchObject({ id: ACTOR_ID })
    expect(mocks.cookies.get('pinturas-user-switch')).toBeUndefined()
  })

  it('rechaza los endpoints a cualquier otra cuenta', async () => {
    profiles[ACTOR_ID] = { ...actor, email: 'otro@example.test' }
    await expect(listUsers(event())).rejects.toMatchObject({ statusCode: 403 })
    mocks.body.mockResolvedValue({ profileId: TARGET_ID })
    await expect(switchUser(event('PUT'))).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.cookies.get('pinturas-user-switch')).toBeUndefined()
  })

  it('lista usuarios activos y cambia, valida y regresa con la cuenta real', async () => {
    mocks.findMany.mockResolvedValue([{ userId: TARGET_ID, name: 'Consulta', email: 'consulta@example.test' }])
    await expect(listUsers(event())).resolves.toEqual([{ id: TARGET_ID, name: 'Consulta', email: 'consulta@example.test' }])
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ active: true }) }))

    mocks.body.mockResolvedValue({ profileId: 'x' })
    await expect(switchUser(event('PUT'))).rejects.toMatchObject({ statusCode: 400 })

    profiles[TARGET_ID] = { ...target, active: false }
    mocks.body.mockResolvedValue({ profileId: TARGET_ID })
    await expect(switchUser(event('PUT'))).rejects.toMatchObject({ statusCode: 404 })

    profiles[TARGET_ID] = target
    await switchUser(event('PUT'))
    expect(mocks.cookies.get('pinturas-user-switch')).toBe(TARGET_ID)

    // Aunque el perfil activo sea de solo consulta, la cuenta real puede volver.
    mocks.body.mockResolvedValue({ profileId: null })
    await switchUser(event('PUT'))
    expect(mocks.cookies.get('pinturas-user-switch')).toBeUndefined()
  })

  it('registra la cuenta real en la bitácora solo durante el cambio', async () => {
    const tx = { auditEvent: { create: vi.fn() } }
    const input = { entityType: 'expense', entityId: 'e1', action: 'update' as const, snapshot: {} }
    await recordAuditEvent(tx as never, { id: TARGET_ID, email: 'c@example.test', role: 'consulta', userSwitch: { id: ACTOR_ID, name: 'Admin' } }, input)
    await recordAuditEvent(tx as never, { id: ACTOR_ID, email: 'a@example.test', role: 'admin', userSwitch: { id: ACTOR_ID, name: 'Admin' } }, input)
    await recordAuditEvent(tx as never, { id: 'u', email: 'u@example.test', role: 'vendedor' }, input)
    expect(tx.auditEvent.create.mock.calls.map(([arg]) => arg.data.switchedFromId)).toEqual([ACTOR_ID, null, null])
  })
})

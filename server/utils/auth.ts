import { deleteCookie, getCookie, getMethod, getRequestURL, getQuery } from 'h3'
import type { H3Event } from 'h3'
import { canWriteData } from '~/utils/roleAccess'
import type { AppUser, UserRole } from '~/types/siigo'
import { usePrisma } from './prisma'
import { getVerifiedSupabaseClaims } from './supabase'

export const APP_USER_ROLES = ['admin', 'mostrador', 'vendedor', 'repartidor', 'igualaciones', 'consulta'] as const satisfies readonly UserRole[]

/** Cookie httpOnly con el perfil que la cuenta autorizada eligió en «Cambiar usuario». */
export const USER_SWITCH_COOKIE = 'pinturas-user-switch'

const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

const PROFILE_SELECT = {
  userId: true,
  name: true,
  email: true,
  role: true,
  active: true,
  repartidor: {
    select: { id: true }
  }
} as const

function isRole(role: string): role is UserRole {
  return (APP_USER_ROLES as readonly string[]).includes(role)
}

export function isValidProfileId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

/** Cuentas que pueden operar como otro usuario (además deben tener rol `admin`). */
const USER_SWITCH_EMAILS: readonly string[] = [
  'rafamed.tech@gmail.com',
  'carolinapinturas@cvrtransportinc.com'
]

/** Solo un administrador de la lista puede operar como otro usuario. */
export function canSwitchUsers(user: Pick<AppUser, 'role' | 'email'>) {
  return user.role === 'admin' && USER_SWITCH_EMAILS.includes(user.email?.trim().toLowerCase() ?? '')
}

async function findProfile(userId: string) {
  return usePrisma().appUser.findUnique({ where: { userId }, select: PROFILE_SELECT })
}

type Profile = NonNullable<Awaited<ReturnType<typeof findProfile>>>

function toAppUser(profile: Profile & { role: UserRole }): AppUser {
  return {
    id: profile.userId,
    name: profile.name,
    email: profile.email,
    role: profile.role,
    repartidorId: profile.repartidor?.id ?? null
  }
}

/**
 * Perfil efectivo de la petición. Si la cuenta autenticada puede cambiar de usuario y eligió
 * otro perfil activo, devuelve ese perfil con `userSwitch` apuntando a la cuenta real.
 * `ignoreUserSwitch` devuelve siempre la cuenta real (rutas que administran el cambio).
 */
export async function getAppSession(event: H3Event, options: { ignoreUserSwitch?: boolean } = {}): Promise<AppUser | null> {
  const claims = await getVerifiedSupabaseClaims(event)

  if (!claims?.sub) return null

  const profile = await findProfile(claims.sub)

  if (!profile || !profile.active || !isRole(profile.role)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Tu usuario no está habilitado para acceder al panel.'
    })
  }

  const actor = toAppUser({ ...profile, role: profile.role })
  if (!canSwitchUsers(actor)) return actor

  const userSwitch = { id: actor.id, name: actor.name }
  const targetId = getCookie(event, USER_SWITCH_COOKIE)
  if (targetId && !options.ignoreUserSwitch) {
    const target = isValidProfileId(targetId) && targetId !== actor.id ? await findProfile(targetId) : null
    if (target?.active && isRole(target.role)) {
      return { ...toAppUser({ ...target, role: target.role }), userSwitch }
    }
    deleteCookie(event, USER_SWITCH_COOKIE, { path: '/' })
  }

  return { ...actor, userSwitch }
}

/** Cuenta real autorizada para cambiar de usuario; 401/403 en otro caso. */
export async function requireUserSwitchActor(event: H3Event) {
  const user = await getAppSession(event, { ignoreUserSwitch: true })

  if (!user) {
    throw createError({ statusCode: 401, statusMessage: 'Inicia sesión para continuar.' })
  }
  if (!canSwitchUsers(user)) {
    throw createError({ statusCode: 403, statusMessage: 'No tienes permiso para cambiar de usuario.' })
  }

  return user
}

export async function requireUser(event: H3Event) {
  const user = await getAppSession(event)

  if (!user) {
    throw createError({ statusCode: 401, statusMessage: 'Inicia sesión para continuar.' })
  }

  if (!canWriteData(user.role) && (!['GET', 'HEAD', 'OPTIONS'].includes(getMethod(event)) || getQuery(event).refresh === 'true')) {
    throw createError({ statusCode: 403, statusMessage: 'Tu perfil es de solo consulta. No puedes agregar, modificar ni eliminar información.' })
  }

  return user
}

export async function requireRole(event: H3Event, roles: readonly UserRole[]) {
  const user = await requireUser(event)

  const canRead = user.role === 'consulta'
    && ['GET', 'HEAD'].includes(getMethod(event))
    && /^\/api\/(orders|purchases|reports|inventory|siigo|payments|products|dashboard|repartidores|expenses|internal-expenses|receivables)(?:\/|$)/.test(getRequestURL(event).pathname)

  if (user.role !== 'admin' && !canRead && !roles.includes(user.role)) {
    throw createError({ statusCode: 403, statusMessage: 'No tienes permiso para esta operación.' })
  }

  return user
}

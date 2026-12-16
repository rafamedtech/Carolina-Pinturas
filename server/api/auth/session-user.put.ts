import { APP_USER_ROLES, USER_SWITCH_COOKIE, isValidProfileId, requireUserSwitchActor } from '../../utils/auth'
import { usePrisma } from '../../utils/prisma'

export default eventHandler(async (event) => {
  // Autoriza la cuenta autenticada aunque el perfil elegido sea de solo consulta.
  const actor = await requireUserSwitchActor(event)

  const body = await readBody(event)
  const profileId = body?.profileId
  if (profileId !== null && !isValidProfileId(profileId)) {
    throw createError({ statusCode: 400, statusMessage: 'Selecciona un usuario válido.' })
  }

  if (profileId === null || profileId === actor.id) {
    deleteCookie(event, USER_SWITCH_COOKIE, { path: '/' })
    return { success: true }
  }

  const profile = await usePrisma().appUser.findFirst({
    where: { userId: profileId, active: true, role: { in: [...APP_USER_ROLES] } },
    select: { userId: true }
  })
  if (!profile) {
    throw createError({ statusCode: 404, statusMessage: 'Este usuario no tiene acceso activo al panel.' })
  }

  setCookie(event, USER_SWITCH_COOKIE, profile.userId, {
    httpOnly: true,
    secure: !import.meta.dev,
    sameSite: 'strict',
    path: '/'
  })
  return { success: true }
})

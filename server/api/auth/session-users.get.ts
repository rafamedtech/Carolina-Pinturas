import { APP_USER_ROLES, requireUserSwitchActor } from '../../utils/auth'
import { usePrisma } from '../../utils/prisma'

export default eventHandler(async (event) => {
  await requireUserSwitchActor(event)

  const users = await usePrisma().appUser.findMany({
    where: { active: true, role: { in: [...APP_USER_ROLES] } },
    select: { userId: true, name: true, email: true },
    orderBy: { name: 'asc' }
  })
  return users.map(user => ({ id: user.userId, name: user.name, email: user.email }))
})

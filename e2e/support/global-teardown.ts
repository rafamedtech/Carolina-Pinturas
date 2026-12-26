import { setSiigoDown } from './siigo'

export default async function globalTeardown() {
  await setSiigoDown(false)
}

import { expect, request, test as base } from '@playwright/test'
import type { APIRequestContext, Browser, Page } from '@playwright/test'
import { authFile, CVR_URL, PINTURAS_URL } from './env'
import { setSiigoDown } from './siigo'

export type Role = 'admin' | 'mostrador' | 'vendedor' | 'cvr-admin'

const baseURLFor = (role: Role) => role === 'cvr-admin' ? CVR_URL : PINTURAS_URL

interface Fixtures {
  /** Página con la sesión del rol. */
  openAs: (role: Role) => Promise<Page>
  /** API con la sesión del rol, para preparar y comprobar datos. */
  apiAs: (role: Role) => Promise<APIRequestContext>
  restoreSiigo: undefined
}

export const test = base.extend<Fixtures>({
  openAs: async ({ browser, contextOptions }, use) => {
    const contexts: Awaited<ReturnType<Browser['newContext']>>[] = []
    await use(async (role) => {
      const context = await browser.newContext({ ...contextOptions, storageState: authFile(role), baseURL: baseURLFor(role) })
      contexts.push(context)
      return context.newPage()
    })
    for (const context of contexts) await context.close()
  },
  // Playwright exige desestructurar el primer argumento aunque no use fixtures.
  // eslint-disable-next-line no-empty-pattern
  apiAs: async ({}, use) => {
    const contexts: APIRequestContext[] = []
    await use(async (role) => {
      const context = await request.newContext({ baseURL: baseURLFor(role), storageState: authFile(role) })
      contexts.push(context)
      return context
    })
    for (const context of contexts) await context.dispose()
  },
  // El simulador vuelve a normal aunque la prueba falle.
  // eslint-disable-next-line no-empty-pattern
  restoreSiigo: [async ({}, use) => {
    await use(undefined)
    await setSiigoDown(false)
  }, { auto: true }]
})

export { expect }

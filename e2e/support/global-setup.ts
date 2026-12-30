import { chromium, request } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { LOCAL_HOSTS } from '../../scripts/local-stack-env.mjs'
import { authFile, CVR_URL, HOW_TO_START, PINTURAS_URL, SIIGO_URL } from './env'
import { assertSeedProducts } from './api'
import { setSiigoDown } from './siigo'

// Comprueba que en cada puerto responda la app esperada (otro proyecto puede
// ocupar `localhost:3000`) y que use un Supabase local, antes de escribir nada.

async function fetchText(name: string, url: string) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
    return await response.text()
  } catch {
    throw new Error(`E2E cancelado: ${name} no responde en ${url}. ${HOW_TO_START}`)
  }
}

async function preflight() {
  for (const [name, url, mark] of [
    ['Pinturas', `${PINTURAS_URL}/login`, 'Carolina Pinturas'],
    ['CVR', `${CVR_URL}/login`, 'CVR Transport'],
    // Sin token, el simulador responde un error con forma de Siigo.
    ['el simulador de Siigo', `${SIIGO_URL}/v1/taxes`, '"Errors"']
  ] as const) {
    if (!(await fetchText(name, url)).includes(mark)) {
      throw new Error(`E2E cancelado: ${url} no es ${name} (¿otro proyecto en ese puerto?). ${HOW_TO_START}`)
    }
  }
}

async function signIn(browser: Browser, app: 'Pinturas' | 'CVR', baseURL: string, button: string, role: string) {
  const page = await browser.newPage({ baseURL })
  await page.goto('/login')
  const supabaseUrl = await page.evaluate(() => {
    const config = (window as unknown as { __NUXT__: { config: { public: { supabaseUrl?: string, supabase?: { url?: string } } } } }).__NUXT__.config.public
    return config.supabaseUrl || config.supabase?.url || ''
  })
  if (!URL.canParse(supabaseUrl) || !LOCAL_HOSTS.has(new URL(supabaseUrl).hostname)) {
    throw new Error(`E2E cancelado: ${app} no usa un Supabase local. Arráncalo con bun run dev:local. ${HOW_TO_START}`)
  }
  // El botón existe en el HTML antes de hidratar: se reintenta hasta salir de /login.
  const quickLogin = page.getByRole('button', { name: button, exact: true })
  for (let attempt = 0; attempt < 30 && new URL(page.url()).pathname === '/login'; attempt++) {
    await quickLogin.click({ timeout: 2_000 }).catch(() => {})
    await page.waitForURL(url => url.pathname !== '/login', { timeout: 2_000 }).catch(() => {})
  }
  if (new URL(page.url()).pathname === '/login') throw new Error(`No se pudo iniciar sesión en ${app} como ${role}. ¿Falta el seed? (node scripts/local.mjs up --reset)`)
  await page.context().storageState({ path: authFile(role) })
  await page.close()
}

export default async function globalSetup() {
  await preflight()
  await setSiigoDown(false)
  const browser = await chromium.launch()
  try {
    await signIn(browser, 'Pinturas', PINTURAS_URL, 'Admin', 'admin')
    await signIn(browser, 'Pinturas', PINTURAS_URL, 'Mostrador', 'mostrador')
    await signIn(browser, 'Pinturas', PINTURAS_URL, 'Vendedor', 'vendedor')
    await signIn(browser, 'CVR', CVR_URL, 'Admin general', 'cvr-admin')
  } finally {
    await browser.close()
  }
  const api = await request.newContext({ baseURL: PINTURAS_URL, storageState: authFile('admin') })
  try {
    await assertSeedProducts(api)
  } finally {
    await api.dispose()
  }
}

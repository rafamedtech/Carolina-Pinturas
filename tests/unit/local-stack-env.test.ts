import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertCleanShell,
  assertLocalStack,
  buildEnv,
  parseStatusEnv
} from '../../scripts/local-stack-env.mjs'

const localStatus = {
  API_URL: 'http://127.0.0.1:55321',
  DB_URL: 'postgresql://postgres:postgres@127.0.0.1:55322/postgres',
  PUBLISHABLE_KEY: 'sb_publishable_local',
  SECRET_KEY: 'sb_secret_local'
}

function envValues(text: string) {
  return parseStatusEnv(text) as Record<string, string>
}

describe('parseStatusEnv', () => {
  it('reads quoted values from supabase status -o env', () => {
    expect(parseStatusEnv('API_URL="http://127.0.0.1:55321"\nnoise\nDB_URL="postgresql://x@127.0.0.1:55322/postgres"'))
      .toEqual({ API_URL: 'http://127.0.0.1:55321', DB_URL: 'postgresql://x@127.0.0.1:55322/postgres' })
  })
})

describe('assertLocalStack', () => {
  it('accepts the repo local instance', () => {
    expect(() => assertLocalStack(localStatus)).not.toThrow()
  })

  it('rejects a hosted Supabase URL', () => {
    expect(() => assertLocalStack({ ...localStatus, API_URL: 'https://abc.supabase.co' }))
      .toThrow(/solo se permite una instancia local/)
  })

  it('rejects ports outside 55320–55329', () => {
    expect(() => assertLocalStack({ ...localStatus, DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }))
      .toThrow(/puerto 54322/)
  })

  it('rejects a secret key exposed as publishable', () => {
    expect(() => assertLocalStack({ ...localStatus, PUBLISHABLE_KEY: 'sb_secret_local' }))
      .toThrow(/sb_publishable_/)
  })

  it('requires a running stack', () => {
    expect(() => assertLocalStack({ ...localStatus, SECRET_KEY: '' })).toThrow(/db:start/)
  })
})

describe('assertCleanShell', () => {
  it('rejects Siigo credentials or hosted URLs already in the shell', () => {
    expect(() => assertCleanShell({ NUXT_SIIGO_USERNAME: 'real' })).toThrow(/NUXT_SIIGO_USERNAME/)
    expect(() => assertCleanShell({ NUXT_PUBLIC_SUPABASE_URL: 'https://abc.supabase.co' })).toThrow(/NUXT_PUBLIC_SUPABASE_URL/)
  })

  it('accepts a clean shell', () => {
    expect(() => assertCleanShell({ PATH: '/usr/bin', NUXT_SIIGO_USERNAME: '' })).not.toThrow()
  })
})

describe('buildEnv', () => {
  const env = envValues(buildEnv(localStatus))

  it('points Auth, Storage and Prisma to the local instance', () => {
    expect(env.NUXT_PUBLIC_SUPABASE_URL).toBe('http://127.0.0.1:55321')
    expect(env.NUXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).toBe('sb_publishable_local')
    expect(env.NUXT_SUPABASE_SECRET_KEY).toBe('sb_secret_local')
    expect(env.DATABASE_URL).toBe('postgresql://postgres:postgres@127.0.0.1:55322/postgres?schema=public')
    expect(env.DIRECT_URL).toBe(env.DATABASE_URL)
  })

  it('points Siigo to the local simulator with fake credentials and no fiscal writes', () => {
    expect(new URL(env.NUXT_SIIGO_API_URL!).hostname).toBe('127.0.0.1')
    expect(env.NUXT_SIIGO_API_URL).not.toContain('siigo.mx')
    expect(env.NUXT_SIIGO_USERNAME).toMatch(/@example\.test$/)
    expect(env.NUXT_SIIGO_ACCESS_KEY).toBe('simulador-local')
    expect(env.NUXT_SIIGO_INVOICE_WRITES_ENABLED).toBe('false')
    expect(env.NUXT_SIIGO_FISCAL_WRITES_ENABLED).toBe('false')
  })

  it('serves the app on port 3001 so it can run next to CVR', () => {
    expect(env.NUXT_PUBLIC_SITE_URL).toBe('http://localhost:3001')
  })

  it('reads Carrocería orders from local CVR with the shared development token (CVR-21)', () => {
    expect(env.NUXT_CVR_INTEGRATION_URL).toBe('http://localhost:3000')
    expect(env.NUXT_CVR_INTEGRATION_TOKEN).toBe('cvr-local-integration-token-solo-desarrollo')
    expect(env.NUXT_CVR_SYNC_TOKEN).toBe('cvr-local-sync-token-solo-desarrollo-0000')
    expect(() => assertCleanShell({ NUXT_CVR_SYNC_TOKEN: 'real' })).toThrow(/NUXT_CVR_SYNC_TOKEN/)
    expect(() => assertCleanShell({ NUXT_CVR_INTEGRATION_TOKEN: 'real' })).toThrow(/NUXT_CVR_INTEGRATION_TOKEN/)
  })

  it('never exposes the secret key as a public variable', () => {
    for (const [key, value] of Object.entries(env)) {
      if (key.startsWith('NUXT_PUBLIC_')) expect(value).not.toMatch(/sb_secret_|postgres(ql)?:\/\//)
    }
  })
})

describe('supabase/seed.sql', () => {
  const seed = readFileSync(new URL('../../supabase/seed.sql', import.meta.url), 'utf8')

  it('only seeds fictitious accounts', () => {
    const emails = seed.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []
    expect(emails.length).toBeGreaterThan(0)
    for (const email of emails) expect(email).toMatch(/@example\.test$/)
  })
})

describe('supabase/config.toml', () => {
  const config = readFileSync(new URL('../../supabase/config.toml', import.meta.url), 'utf8')
  const section = (name: string) => config.split(/^\[/m).find(block => block.startsWith(`${name}]`)) ?? ''

  it('allows Auth redirects to the local app on port 3001', () => {
    expect(section('auth')).toMatch(/^site_url = "http:\/\/localhost:3001"$/m)
  })

  it('blocks public signups but keeps email login enabled', () => {
    expect(section('auth')).toMatch(/^enable_signup = false$/m)
    // En Supabase CLI, [auth.email] enable_signup = false apaga el proveedor de correo
    // (GOTRUE_EXTERNAL_EMAIL_ENABLED=false) y nadie puede iniciar sesión.
    expect(section('auth.email')).toMatch(/^enable_signup = true$/m)
  })
})

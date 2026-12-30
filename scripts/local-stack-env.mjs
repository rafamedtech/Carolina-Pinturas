#!/usr/bin/env node
// Genera `.env.local-stack` a partir de la instancia local de Supabase
// (`supabase status -o env`) para usar la app sin servicios reales:
// Auth, base y Storage locales, y Siigo apuntando al simulador local
// (scripts/siigo-local.mjs) con credenciales ficticias.
//
// Se niega a continuar si la instancia no está en 127.0.0.1/localhost con
// puertos 55320–55329 (los de supabase/config.toml de este repo) o si el
// entorno del shell ya trae credenciales de Siigo o URLs alojadas.
//
// Uso:
//   node scripts/local-stack-env.mjs           # valida y escribe .env.local-stack
//   node scripts/local-stack-env.mjs --check   # solo valida (antes de db:reset:local)

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])
export const PORT_RANGE = { min: 55320, max: 55329 }
export const OUTPUT_FILE = '.env.local-stack'
// Pinturas usa 3001 en local para convivir con CVR (3000).
export const APP_URL = 'http://localhost:3001'
// Simulador de Siigo (scripts/siigo-local.mjs); credenciales ficticias.
export const SIIGO_LOCAL_URL = 'http://127.0.0.1:55328'
export const SIIGO_LOCAL_USERNAME = 'simulador@example.test'
export const SIIGO_LOCAL_ACCESS_KEY = 'simulador-local'
// CVR-21: CVR local (:3000) y el mismo token fijo de desarrollo que genera CVRTRANSPORT.
export const CVR_LOCAL_URL = 'http://localhost:3000'
export const CVR_LOCAL_INTEGRATION_TOKEN = 'cvr-local-integration-token-solo-desarrollo'
// CVR-23.1: token del aviso de pedidos (CAROLINA_SYNC_TOKEN en CVRTRANSPORT).
export const CVR_LOCAL_SYNC_TOKEN = 'cvr-local-sync-token-solo-desarrollo-0000'

// Variables del shell que, si existen, se impondrían al archivo generado y
// romperían el aislamiento (Nuxt da prioridad a process.env).
export const FORBIDDEN_SHELL_VARS = [
  'NUXT_SIIGO_API_URL',
  'NUXT_SIIGO_USERNAME',
  'NUXT_SIIGO_ACCESS_KEY',
  'NUXT_SIIGO_INVOICE_WRITES_ENABLED',
  'NUXT_SIIGO_FISCAL_WRITES_ENABLED',
  'NUXT_SIIGO_APPLICATION_ID',
  'NUXT_PUBLIC_SITE_URL',
  'NUXT_PUBLIC_SUPABASE_URL',
  'NUXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NUXT_PUBLIC_SUPABASE_KEY',
  'NUXT_SUPABASE_SECRET_KEY',
  'DATABASE_URL',
  'DIRECT_URL',
  'NUXT_CVR_INTEGRATION_URL',
  'NUXT_CVR_INTEGRATION_TOKEN',
  'NUXT_CVR_SYNC_TOKEN'
]

export function parseStatusEnv(text) {
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (!match) continue
    values[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
  return values
}

export function assertLocalUrl(name, value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} no es una URL válida.`)
  }

  const port = Number(url.port)
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error(`${name} apunta a ${url.hostname}; solo se permite una instancia local.`)
  }
  if (!Number.isInteger(port) || port < PORT_RANGE.min || port > PORT_RANGE.max) {
    throw new Error(`${name} usa el puerto ${url.port || '(predeterminado)'}; se esperan ${PORT_RANGE.min}–${PORT_RANGE.max} (supabase/config.toml de siigo-pinturas).`)
  }
}

export function assertLocalStack(status) {
  for (const key of ['API_URL', 'DB_URL', 'PUBLISHABLE_KEY', 'SECRET_KEY']) {
    if (!status[key]) throw new Error(`supabase status no devolvió ${key}. ¿Está corriendo \`bun run db:start\`?`)
  }
  assertLocalUrl('API_URL', status.API_URL)
  assertLocalUrl('DB_URL', status.DB_URL)
  if (!status.PUBLISHABLE_KEY.startsWith('sb_publishable_')) {
    throw new Error('PUBLISHABLE_KEY no tiene el formato sb_publishable_.')
  }
  if (!status.SECRET_KEY.startsWith('sb_secret_')) {
    throw new Error('SECRET_KEY no tiene el formato sb_secret_.')
  }
}

export function assertCleanShell(env) {
  const present = FORBIDDEN_SHELL_VARS.filter(name => env[name] !== undefined && env[name] !== '')
  if (present.length) {
    throw new Error(`El shell ya define ${present.join(', ')}; esas variables anularían el perfil local. Ábrelo en un shell limpio.`)
  }
}

function withSchema(dbUrl) {
  const url = new URL(dbUrl)
  url.searchParams.set('schema', 'public')
  return url.toString()
}

export function buildEnv(status) {
  assertLocalStack(status)
  const databaseUrl = withSchema(status.DB_URL)

  return [
    '# Generado por scripts/local-stack-env.mjs. No editar ni versionar.',
    '# Auth, base y Storage locales; Siigo simulado en local.',
    `NUXT_PUBLIC_SITE_URL=${APP_URL}`,
    `NUXT_PUBLIC_SUPABASE_URL=${status.API_URL}`,
    `NUXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}`,
    `NUXT_PUBLIC_SUPABASE_KEY=${status.PUBLISHABLE_KEY}`,
    `NUXT_SUPABASE_SECRET_KEY=${status.SECRET_KEY}`,
    '',
    '# Siigo: simulador local (bun run siigo:local). Sin documentos fiscales.',
    `NUXT_SIIGO_API_URL=${SIIGO_LOCAL_URL}`,
    `NUXT_SIIGO_USERNAME=${SIIGO_LOCAL_USERNAME}`,
    `NUXT_SIIGO_ACCESS_KEY=${SIIGO_LOCAL_ACCESS_KEY}`,
    'NUXT_SIIGO_APPLICATION_ID=SimuladorLocal',
    'NUXT_SIIGO_INVOICE_WRITES_ENABLED=false',
    'NUXT_SIIGO_FISCAL_WRITES_ENABLED=false',
    '',
    `DATABASE_URL=${databaseUrl}`,
    `DIRECT_URL=${databaseUrl}`,
    '',
    '# CVR local (solo lectura de órdenes de Carrocería, CVR-21).',
    `NUXT_CVR_INTEGRATION_URL=${CVR_LOCAL_URL}`,
    `NUXT_CVR_INTEGRATION_TOKEN=${CVR_LOCAL_INTEGRATION_TOKEN}`,
    `NUXT_CVR_SYNC_TOKEN=${CVR_LOCAL_SYNC_TOKEN}`,
    ''
  ].join('\n')
}

function readStatus() {
  const output = execFileSync('supabase', ['status', '-o', 'env'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return parseStatusEnv(output)
}

function main() {
  const checkOnly = process.argv.includes('--check')
  assertCleanShell(process.env)
  const status = readStatus()
  assertLocalStack(status)

  if (checkOnly) {
    console.log(`Instancia local verificada: ${status.API_URL}`)
    return
  }

  writeFileSync(OUTPUT_FILE, buildEnv(status), { mode: 0o600 })
  console.log(`${OUTPUT_FILE} generado para ${status.API_URL} (Siigo simulado en ${SIIGO_LOCAL_URL}).`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(`local-stack-env: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

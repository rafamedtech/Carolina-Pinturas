#!/usr/bin/env node
// Sonda: ¿sigue Siigo México limitando `address.street` a 20 caracteres en PUT?
//
// ⚠️ ESCRIBE en el Siigo REAL, pero solo sobre UN cliente autorizado:
//    RAFAEL AMED VALENZUELA GONZALEZ (nombre exacto). Si la búsqueda por GET
//    devuelve 0 o más de 1 coincidencia, el script se detiene sin escribir.
//
// Flujo:
//   1. GET del cliente y respaldo completo (valores originales de
//      `address.address` y `address.street`) en un archivo FUERA del repo.
//   2. Por cada longitud (20, 21, 40, 100, 256): PUT mínimo —el mismo cuerpo
//      que genera `buildSiigoCustomerUpdatePayload`, cambiando solo la calle—
//      y GET posterior para anotar qué devuelven `address.address` y
//      `address.street`.
//   3. `finally`: restaura los valores originales y confirma con GET que
//      quedaron idénticos. Si no puede, imprime los valores originales.
//
// No toca ningún otro cliente ni documentos fiscales; no escribe en PostgreSQL.
// Las credenciales NUXT_SIIGO_* vienen del entorno o de `.env` y nunca se
// imprimen ni se registran.
//
// Uso:
//   node scripts/probe-siigo-customer-street.mjs --yes [--backup-dir <carpeta fuera del repo>]

import { mkdirSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { register } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TARGET_NAME = 'RAFAEL AMED VALENZUELA GONZALEZ'
const LENGTHS = [20, 21, 40, 100, 256]

function arg(name) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

if (!process.argv.includes('--yes')) {
  console.error(`Este script ESCRIBE en Siigo real, solo sobre el cliente «${TARGET_NAME}».`)
  console.error('Confirma con --yes.')
  process.exit(1)
}

try {
  process.loadEnvFile('.env')
} catch {
  // Sin .env: se usan las variables ya presentes en el entorno.
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// Importa los constructores reales (TypeScript) con el type-stripping nativo de
// Node. Hook mínimo: resuelve el alias `~` (app/) y las rutas sin extensión.
const resolveHook = `
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const appDir = ${JSON.stringify(join(root, 'app'))}
function withExt(path) {
  for (const candidate of [path, path + '.ts', join(path, 'index.ts')]) {
    if (existsSync(candidate) && /\\.ts$/.test(candidate)) return candidate
  }
  return null
}
export async function resolve(specifier, context, next) {
  if (specifier === 'h3') {
    // createError solo se usa en rutas de error; basta un stub.
    return { url: 'data:text/javascript,export const createError = e => Object.assign(new Error(e.statusMessage), e)', shortCircuit: true }
  }
  if (specifier.startsWith('~/')) {
    const found = withExt(join(appDir, specifier.slice(2)))
    if (found) return next(pathToFileURL(found).href, context)
  } else if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
    const found = withExt(join(fileURLToPath(new URL('.', context.parentURL)), specifier))
    if (found) return next(pathToFileURL(found).href, context)
  }
  return next(specifier, context)
}
`
register(`data:text/javascript,${encodeURIComponent(resolveHook)}`, import.meta.url)
const { buildSiigoCustomerUpdatePayload, normalizeSiigoCustomer }
  = await import(pathToFileURL(join(root, 'server/utils/siigo-customers.ts')).href)
const { siigoCustomerMutationInput }
  = await import(pathToFileURL(join(root, 'app/utils/siigoCustomerMutation.ts')).href)

const apiUrl = (process.env.NUXT_SIIGO_API_URL || 'https://api.siigo.mx').replace(/\/$/, '')
if (!/^https:\/\/api\.siigo\.mx$/.test(apiUrl)) {
  console.error('Esta sonda solo apunta al Siigo real (https://api.siigo.mx).')
  process.exit(1)
}
const username = process.env.NUXT_SIIGO_USERNAME
const accessKey = process.env.NUXT_SIIGO_ACCESS_KEY
const applicationId = process.env.NUXT_SIIGO_APPLICATION_ID || 'CarolinaPinturas'

if (!username || !accessKey) {
  console.error('Faltan NUXT_SIIGO_USERNAME / NUXT_SIIGO_ACCESS_KEY en el entorno.')
  process.exit(1)
}

async function siigoFetch(path, options = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'SiigoAPI-Application-Id': applicationId,
      ...options.headers
    }
  })
  const text = await response.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  return { status: response.status, body }
}

const auth = await siigoFetch('/auth', {
  method: 'POST',
  body: JSON.stringify({ username, access_key: accessKey })
})
if (auth.status !== 200 || !auth.body?.access_token) {
  console.error(`Autenticación falló (HTTP ${auth.status}).`)
  process.exit(1)
}
const headers = { Authorization: auth.body.access_token }

// --- 1. Localizar al único cliente autorizado -------------------------------

function fullName(raw) {
  const name = Array.isArray(raw?.name) ? raw.name : [raw?.name]
  return name.filter(part => typeof part === 'string').join(' ').trim().replace(/\s+/g, ' ').toUpperCase()
}

const found = []
for (let page = 1; page <= 200; page++) {
  const list = await siigoFetch(`/v1/customers?page=${page}&page_size=100&name=${encodeURIComponent(TARGET_NAME)}`, { headers })
  if (list.status !== 200) {
    console.error(`Búsqueda de cliente falló (HTTP ${list.status}).`)
    process.exit(1)
  }
  for (const raw of list.body?.results || []) {
    if (fullName(raw) === TARGET_NAME) found.push(raw.id)
  }
  const total = list.body?.pagination?.total_results ?? 0
  if (page * 100 >= total) break
}

if (found.length !== 1) {
  console.error(`BLOQUEADO: se esperaba 1 coincidencia exacta de «${TARGET_NAME}» y hay ${found.length}. No se escribió nada.`)
  process.exit(2)
}

const customerId = found[0]
const path = `/v1/customers/${encodeURIComponent(customerId)}`

async function getCustomer() {
  const response = await siigoFetch(path, { headers })
  if (response.status !== 200) throw new Error(`GET cliente falló (HTTP ${response.status})`)
  if (response.body?.id !== customerId) throw new Error('GET devolvió un id distinto')
  return response.body
}

// --- 2. Respaldo previo fuera del repo --------------------------------------

const original = await getCustomer()
const backupDir = resolve(arg('backup-dir') || join(tmpdir(), 'siigo-street-probe'))
// Dentro del repo = ruta relativa que no sube (`..`) y no es absoluta (otra unidad).
const relativeToRoot = relative(root, backupDir)
if (!relativeToRoot.startsWith('..') && !isAbsolute(relativeToRoot)) {
  console.error('El respaldo debe quedar fuera del repositorio.')
  process.exit(1)
}
mkdirSync(backupDir, { recursive: true, mode: 0o700 })
const backupFile = join(backupDir, `cliente-${customerId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
writeFileSync(backupFile, JSON.stringify(original, null, 2), { mode: 0o600 })

const originalAddress = original.address?.address ?? null
const originalStreet = original.address?.street ?? null
console.log(`Cliente encontrado: ${customerId}`)
console.log(`Respaldo completo: ${backupFile}`)
console.log(`Original address.address = ${JSON.stringify(originalAddress)} (${originalAddress?.length ?? 0} car.)`)
console.log(`Original address.street  = ${JSON.stringify(originalStreet)} (${originalStreet?.length ?? 0} car.)`)

// --- 3. Sondeo + restauración garantizada -----------------------------------

// Diferencias campo por campo entre dos clientes completos, ignorando `metadata`
// (fechas de creación/actualización que Siigo cambia en cada PUT).
function diffPaths(before, after, prefix = '') {
  if (isDeepStrictEqual(before, after)) return []
  const isObject = value => value !== null && typeof value === 'object'
  if (!isObject(before) || !isObject(after) || Array.isArray(before) !== Array.isArray(after)) {
    return [{ path: prefix || '(raíz)', antes: before, despues: after }]
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  const diffs = []
  for (const key of keys) {
    if (!prefix && key === 'metadata') continue
    diffs.push(...diffPaths(before[key], after[key], prefix ? `${prefix}.${key}` : key))
  }
  return diffs
}

// Estado compartido con los manejadores de señal y el `finally`.
let putInFlight = null
let restoring = false

function streetOfLength(length) {
  const base = 'CALLE SONDA '
  let text = ''
  while (text.length < length) text += base + (text.length + 1) + ' '
  return text.slice(0, length).trimEnd().padEnd(length, 'X')
}

function minimalPut(street) {
  const customer = normalizeSiigoCustomer(original)
  const input = siigoCustomerMutationInput(customer)
  input.address.street = street
  return buildSiigoCustomerUpdatePayload(input, customer)
}

const results = []
let restoreError = null

async function restoreAndVerify() {
  if (restoring) return
  restoring = true
  try {
    // Restauración: mismo cuerpo mínimo, con los valores originales de ambos campos.
    const body = minimalPut(originalStreet ?? originalAddress ?? '')
    body.address.address = originalAddress ?? body.address.address
    if (originalStreet == null) delete body.address.street
    else body.address.street = originalStreet
    const put = await siigoFetch(path, { method: 'PUT', headers, body: JSON.stringify(body) })
    const restoredFull = await getCustomer()
    const restored = restoredFull.address
    const sameAddress = (restored?.address ?? null) === originalAddress
    const sameStreet = (restored?.street ?? null) === originalStreet
    console.log(`\nRestauración: PUT HTTP ${put.status}; address.address ${sameAddress ? 'idéntico' : 'DISTINTO'}, address.street ${sameStreet ? 'idéntico' : 'DISTINTO'}`)

    // Comparación del cliente completo contra el respaldo (sin `metadata`).
    const differences = diffPaths(original, restoredFull)
    if (differences.length) {
      console.error(`\n✖ El cliente restaurado difiere del respaldo en ${differences.length} campo(s):`)
      for (const difference of differences) {
        console.error(`  - ${difference.path}: antes ${JSON.stringify(difference.antes)} → ahora ${JSON.stringify(difference.despues)}`)
      }
    } else {
      console.log('Cliente completo idéntico al respaldo (sin contar metadata).')
    }
    if (differences.length || put.status >= 400) {
      restoreError = `Restauración no idéntica (PUT HTTP ${put.status}; ${differences.length} diferencia(s) contra el respaldo).`
    }
  } catch (error) {
    restoreError = `No se pudo restaurar: ${error.message}`
  }

  if (restoreError) {
    console.error(`\n✖ ${restoreError}`)
    console.error(`  VALORES ORIGINALES → address.address = ${JSON.stringify(originalAddress)} ; address.street = ${JSON.stringify(originalStreet)}`)
    process.exitCode = 3
  } else {
    console.log('✔ Cliente restaurado y verificado por GET.')
  }
  console.log(`Respaldo completo: ${backupFile}`)
}

// Ctrl+C / kill: imprime dónde está el respaldo y los valores originales y, si se
// interrumpió un PUT, intenta restaurar antes de salir (el sondeo no sigue).
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    console.error(`\n${signal} recibido. Respaldo completo: ${backupFile}`)
    console.error(`  Valores originales → address.address = ${JSON.stringify(originalAddress)} ; address.street = ${JSON.stringify(originalStreet)}`)
    if (putInFlight || results.length) {
      console.error('  Intentando restaurar el cliente antes de salir…')
      // Un PUT en vuelo debe aterrizar antes de restaurar; si no, pisaría la restauración.
      if (putInFlight) await putInFlight.catch(() => {})
      await restoreAndVerify()
    }
    process.exit(process.exitCode || 130)
  })
}

try {
  for (const length of LENGTHS) {
    for (const variante of ['builder', 'street-completo', 'solo-address']) {
      if (variante === 'solo-address' && ![20, 40, 256].includes(length)) continue
      const street = streetOfLength(length)
      // `builder`: cuerpo exacto de buildSiigoCustomerUpdatePayload (address
      // completo + street acotado a 20). `street-completo`: igual, pero con la
      // calle completa también en `street`, para medir el límite de Siigo.
      const body = minimalPut(street)
      if (variante === 'street-completo') body.address.street = street
      // `solo-address`: como el alta (POST), sin `street`; Siigo decide qué guarda.
      if (variante === 'solo-address') delete body.address.street
      putInFlight = siigoFetch(path, { method: 'PUT', headers, body: JSON.stringify(body) })
      const put = await putInFlight
      putInFlight = null
      let after = null
      let getError = null
      try {
        after = (await getCustomer()).address
      } catch (error) {
        getError = error.message
      }
      const row = {
        variante,
        enviado: length,
        streetEnviado: body.address.street?.length ?? null,
        putStatus: put.status,
        putError: put.status >= 400 ? put.body : undefined,
        addressLen: after?.address?.length ?? null,
        streetLen: after?.street?.length ?? null,
        addressIgualEnviado: after?.address === street,
        streetIgualEnviado: after?.street === body.address.street,
        putRespAddress: put.body?.address?.address,
        putRespStreet: put.body?.address?.street,
        address: after?.address,
        street: after?.street,
        getError
      }
      results.push(row)
      console.log(`\n[${variante} ${length}] PUT HTTP ${put.status} (street enviado ${row.streetEnviado ?? 'ninguno'}) → address.address ${row.addressLen} car. (${row.addressIgualEnviado ? 'completo' : 'distinto'}), address.street ${row.streetLen} car. (${row.streetIgualEnviado ? 'igual a lo enviado' : 'distinto'})`)
      if (row.putError) console.log(`    error: ${JSON.stringify(row.putError)}`)
      console.log(`    respuesta PUT: address.address = ${JSON.stringify(row.putRespAddress)} ; address.street = ${JSON.stringify(row.putRespStreet)}`)
      console.log(`    GET posterior: address.address = ${JSON.stringify(row.address)}`)
      console.log(`    GET posterior: address.street  = ${JSON.stringify(row.street)}`)
    }
  }
} catch (error) {
  console.error(`\nError durante el sondeo: ${error.message}`)
  process.exitCode = 1
} finally {
  await restoreAndVerify()
}

console.log('\nResumen:')
console.table(results.map(({ variante, enviado, streetEnviado, putStatus, addressLen, streetLen, addressIgualEnviado, streetIgualEnviado }) =>
  ({ variante, enviado, streetEnviado, putStatus, addressLen, streetLen, addressIgualEnviado, streetIgualEnviado })))

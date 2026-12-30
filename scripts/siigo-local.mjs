#!/usr/bin/env node
// Simulador local de la API de Siigo México para `bun run dev:local`.
//
// Sirve clientes y productos con forma de Siigo desde la base local de
// Supabase (columna `raw_payload` que llena supabase/seed.sql) y guarda las
// altas y cambios en `.local/siigo-local.json`, como si fueran de Siigo. Los
// catálogos (impuestos, listas de precios, tipos de documento…) son fijos.
//
// Nunca crea documentos fiscales: facturas, recibos y cualquier escritura en
// documentos responden 403. Solo escucha en 127.0.0.1 y solo lee una base
// local (mismas validaciones que scripts/local-stack-env.mjs).
//
// Para probar caídas (e2e/): `PUT /_simulador/estado` con `{ "caido": true }`
// hace que `/auth` y `/v1/*` respondan 503 hasta enviar `{ "caido": false }`.
// Arranca siempre en normal.
//
// Uso:
//   node scripts/siigo-local.mjs            # inicia en 127.0.0.1:55328 (SIIGO_LOCAL_URL)
//   node scripts/siigo-local.mjs --reset    # borra las altas guardadas y sale

import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SIIGO_LOCAL_ACCESS_KEY,
  SIIGO_LOCAL_URL,
  SIIGO_LOCAL_USERNAME,
  assertLocalStack,
  parseStatusEnv
} from './local-stack-env.mjs'

const SIIGO_LOCAL_HOST = new URL(SIIGO_LOCAL_URL).hostname
const SIIGO_LOCAL_PORT = Number(new URL(SIIGO_LOCAL_URL).port)
const MAX_BODY_BYTES = 1024 * 1024
export const SIIGO_LOCAL_TOKEN = 'simulador-local-token'
export const STORE_FILE = '.local/siigo-local.json'

const FISCAL_RESOURCES = new Set(['invoices', 'vouchers', 'credit-notes', 'journals', 'payment-receipts', 'purchases'])

export const STATIC_CATALOGS = {
  'account-groups': [
    { id: 1, name: 'Pinturas', active: true },
    { id: 2, name: 'Solventes', active: true },
    { id: 3, name: 'Complementos', active: true },
    { id: 4, name: 'Automotriz', active: true }
  ],
  'taxes': [
    { id: 1, name: 'IVA 16%', type: 'IVA', percentage: 16, active: true },
    { id: 2, name: 'IVA 0%', type: 'IVA', percentage: 0, active: true }
  ],
  'price-lists': [
    { id: 1, position: 1, name: 'Precio de venta', active: true },
    { id: 2, position: 2, name: 'Mayoreo', active: true }
  ],
  'document-types': [
    { id: 24001, code: 'A', name: 'Factura simulada', type: 'FV', active: true, cost_center: false, discount_type: 'Percentage', automatic_number: true, consecutive: 1 },
    { id: 24002, code: 'RC', name: 'Recibo simulado', type: 'RC', active: true, cost_center: false, automatic_number: true, consecutive: 1 }
  ],
  'payment-types': [
    { id: 101, name: 'Efectivo', type: 'Cartera', active: true, due_date: false },
    { id: 102, name: 'Transferencia', type: 'Cartera', active: true, due_date: false },
    { id: 103, name: 'Crédito', type: 'Cartera', active: true, due_date: true }
  ],
  'cost-centers': [
    { id: 1, code: '1', name: 'Matriz', active: true }
  ],
  'users': [
    { id: 1, username: 'vendedor@example.test', first_name: 'Vendedor', last_name: 'Demo', email: 'vendedor@example.test', active: true }
  ],
  'warehouses': [
    { id: 1, name: 'Almacén principal', active: true, has_movements: true }
  ]
}

function siigoError(code, message, params = []) {
  return { Errors: [{ Code: code, Message: message, Params: params }] }
}

export function paginate(items, query) {
  const page = Math.max(1, Number.parseInt(query.get('page') ?? '1', 10) || 1)
  const size = Math.min(100, Math.max(1, Number.parseInt(query.get('page_size') ?? '25', 10) || 25))
  return {
    pagination: { page, page_size: size, total_results: items.length },
    results: items.slice((page - 1) * size, page * size),
    _links: {}
  }
}

export function filterProducts(items, query) {
  const code = query.get('code')
  const active = query.get('active')
  return items.filter(item => (!code || item.code === code)
    && (active === null || String(item.active !== false) === active))
}

export function filterCustomers(items, query) {
  const identification = query.get('identification')
  const branch = query.get('branch_office')
  const type = query.get('type')
  return items.filter(item => (!identification || item.identification === identification || item.rfc_id === identification)
    && (branch === null || String(item.branch_office ?? 0) === branch)
    && (!type || item.type === type))
}

function stamp(record, created) {
  const now = new Date().toISOString()
  return { ...record, metadata: { ...record.metadata, created: created ?? record.metadata?.created ?? now, last_updated: now } }
}

// Límite real de Siigo México medido con scripts/probe-siigo-customer-street.mjs
// (2026-12-20): en PUT, `address.street` admite 20 caracteres (más → 400
// `length_max`) y `address.address` se acepta pero se descarta; sin `street` la
// calle queda vacía.
export const CUSTOMER_STREET_MAX_LENGTH = 20

export function applyCustomerAddressWrite(address) {
  if (!address || typeof address !== 'object') return { address }
  const rest = { ...address }
  delete rest.address
  const street = typeof rest.street === 'string' ? rest.street : ''
  if (street.length > CUSTOMER_STREET_MAX_LENGTH) {
    return {
      error: {
        status: 400,
        body: siigoError('length_max', `The field street only allows a maximum length of ${CUSTOMER_STREET_MAX_LENGTH} characters`, ['address.street'])
      }
    }
  }
  return { address: { ...rest, street } }
}

export function createCustomer(body) {
  const missing = ['person_type', 'rfc_id', 'name', 'address', 'contacts'].filter(key => body?.[key] === undefined)
  if (missing.length) return { status: 400, body: siigoError('invalid_data', 'Faltan campos obligatorios.', missing) }
  const id = randomUUID()
  const name = Array.isArray(body.name) ? body.name : [body.name]
  return {
    status: 201,
    body: stamp({
      type: 'Customer', active: true, branch_office: 0, ...body,
      id, name, identification: body.rfc_id, id_type: { code: '13', name: 'RFC' }
    })
  }
}

// Siigo recibe solo `{ id }` y responde el impuesto completo, con su porcentaje.
function catalogTaxes(taxes) {
  return (taxes ?? []).map(tax => STATIC_CATALOGS.taxes.find(item => item.id === Number(tax.id)) ?? tax)
}

export function createProduct(body) {
  const missing = ['code', 'name', 'account_group'].filter(key => body?.[key] === undefined)
  if (missing.length) return { status: 400, body: siigoError('invalid_data', 'Faltan campos obligatorios.', missing) }
  const id = randomUUID()
  const groupId = typeof body.account_group === 'object' ? body.account_group.id : body.account_group
  const group = STATIC_CATALOGS['account-groups'].find(item => item.id === Number(groupId))
  return {
    status: 201,
    body: stamp({
      type: 'Product', active: true, stock_control: false, tax_classification: 'Taxed', ...body,
      id,
      account_group: group ? { id: group.id, name: group.name } : body.account_group,
      taxes: catalogTaxes(body.taxes),
      unit: typeof body.unit === 'string' ? { code: body.unit } : body.unit,
      key: typeof body.key === 'string' ? { code: body.key } : body.key,
      available_quantity: 0,
      warehouses: []
    })
  }
}

export function loadStore(file) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return { customers: data.customers ?? {}, products: data.products ?? {} }
  } catch {
    return { customers: {}, products: {} }
  }
}

function saveStore(file, store) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 })
}

function fromRow(row, extra) {
  const raw = row.raw_payload && typeof row.raw_payload === 'object' && !Array.isArray(row.raw_payload) ? row.raw_payload : {}
  return { ...raw, ...extra(row), id: row.id }
}

// Fuente de datos: base local + altas guardadas (las altas ganan).
export function createRepository({ query, storeFile }) {
  const store = loadStore(storeFile)

  async function customers() {
    const { rows } = await query('select id::text, name, display_name, rfc_id, person_type, type, branch_office, active, raw_payload from public.siigo_customers order by display_name')
    const byId = new Map(rows.map(row => [row.id, fromRow(row, r => ({
      name: Array.isArray(r.raw_payload?.name) ? r.raw_payload.name : (Array.isArray(r.name) ? r.name : [r.display_name]),
      rfc_id: r.raw_payload?.rfc_id ?? r.rfc_id ?? undefined,
      person_type: r.raw_payload?.person_type ?? r.person_type ?? undefined,
      type: r.raw_payload?.type ?? r.type ?? 'Customer',
      branch_office: r.raw_payload?.branch_office ?? r.branch_office ?? 0,
      active: r.raw_payload?.active ?? r.active ?? true
    }))]))
    for (const [id, customer] of Object.entries(store.customers)) byId.set(id, customer)
    return [...byId.values()]
  }

  async function products() {
    const { rows } = await query('select id::text, code, name, type, active, raw_payload from public.siigo_products where internal_kind = \'product\' order by code')
    const byId = new Map(rows.map(row => [row.id, fromRow(row, r => ({
      code: r.code, name: r.name, type: r.type ?? r.raw_payload?.type ?? 'Product', active: r.active ?? r.raw_payload?.active ?? true
    }))]))
    for (const [id, product] of Object.entries(store.products)) byId.set(id, product)
    return [...byId.values()]
  }

  function save(kind, record) {
    store[kind][record.id] = record
    saveStore(storeFile, store)
    return record
  }

  return { customers, products, save }
}

function send(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(body === undefined ? '' : JSON.stringify(body))
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) return null
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return null
  }
}

// Solo peticiones dirigidas a localhost (evita DNS rebinding desde el navegador).
export function localHost(host) {
  const name = (host ?? '').replace(/:\d+$/, '')
  return name === '127.0.0.1' || name === 'localhost'
}

export const SIMULATOR_STATE_PATH = '/_simulador/estado'

export function createHandler(repository, log = () => {}) {
  let down = false

  return async function handle(request, response) {
    if (!localHost(request.headers.host)) return send(response, 403, siigoError('forbidden_host', 'El simulador solo atiende peticiones a localhost.'))
    const url = new URL(request.url ?? '/', SIIGO_LOCAL_URL)
    const method = request.method ?? 'GET'
    const parts = url.pathname.split('/').filter(Boolean)
    log(`${method} ${url.pathname}${url.search}`)

    try {
      if (url.pathname === SIMULATOR_STATE_PATH) {
        if (method === 'PUT') {
          // Exigir JSON obliga al navegador a hacer preflight, que no se responde:
          // una página ajena no puede tumbar el simulador.
          if (!request.headers['content-type']?.startsWith('application/json')) {
            return send(response, 415, siigoError('unsupported_media_type', 'Usa Content-Type application/json.'))
          }
          const body = await readBody(request)
          if (typeof body?.caido !== 'boolean') return send(response, 400, siigoError('invalid_data', 'Envía { "caido": true | false }.', ['caido']))
          down = body.caido
        } else if (method !== 'GET') {
          return send(response, 405, siigoError('not_supported', 'Usa GET o PUT.'))
        }
        return send(response, 200, { caido: down })
      }
      if (down) return send(response, 503, siigoError('service_unavailable', 'Simulador: Siigo fuera de servicio.'))

      if (method === 'POST' && url.pathname === '/auth') {
        const body = await readBody(request)
        if (body?.username !== SIIGO_LOCAL_USERNAME || body?.access_key !== SIIGO_LOCAL_ACCESS_KEY) {
          return send(response, 401, siigoError('unauthorized', 'Credenciales del simulador incorrectas.'))
        }
        return send(response, 200, { access_token: SIIGO_LOCAL_TOKEN, expires_in: 86400, token_type: 'Bearer', scope: 'Simulador' })
      }

      if (parts[0] !== 'v1' || !parts[1]) return send(response, 404, siigoError('not_found', 'Ruta desconocida en el simulador.'))
      if (request.headers.authorization !== SIIGO_LOCAL_TOKEN) return send(response, 401, siigoError('unauthorized', 'Token inválido.'))

      const [, resource, id] = parts

      if (FISCAL_RESOURCES.has(resource)) {
        if (method !== 'GET') return send(response, 403, siigoError('simulator_fiscal_disabled', 'Simulador: sin documentos fiscales.'))
        if (id) return send(response, 404, siigoError('not_found', 'Simulador: el documento no existe.'))
        return send(response, 200, paginate([], url.searchParams))
      }

      if (Object.hasOwn(STATIC_CATALOGS, resource) && method === 'GET') {
        const type = url.searchParams.get('type')
        const items = STATIC_CATALOGS[resource].filter(item => !type || item.type === type)
        return send(response, 200, resource === 'users' ? paginate(items, url.searchParams) : items)
      }

      if (resource === 'customers' || resource === 'products') {
        const kind = resource
        const list = kind === 'customers' ? repository.customers : repository.products
        if (method === 'GET') {
          const items = await list()
          if (id) {
            const item = items.find(entry => entry.id === id)
            return item ? send(response, 200, item) : send(response, 404, siigoError('not_found', 'No existe el registro.'))
          }
          const filtered = kind === 'customers' ? filterCustomers(items, url.searchParams) : filterProducts(items, url.searchParams)
          return send(response, 200, paginate(filtered, url.searchParams))
        }

        const body = await readBody(request)
        if (!body || typeof body !== 'object') return send(response, 400, siigoError('invalid_json', 'Cuerpo JSON inválido.'))

        if (method === 'POST' && !id) {
          const items = await list()
          if (kind === 'products' && items.some(item => item.code === body.code)) {
            return send(response, 400, siigoError('already_exists', 'Ya existe un producto con ese código.', ['code']))
          }
          const created = kind === 'customers' ? createCustomer(body) : createProduct(body)
          if (created.status === 201) repository.save(kind, created.body)
          return send(response, created.status, created.body)
        }

        if (method === 'PUT' && id) {
          const current = (await list()).find(entry => entry.id === id)
          if (!current) return send(response, 404, siigoError('not_found', 'No existe el registro.'))
          const merged = stamp({ ...current, ...body, id })
          if (kind === 'customers' && body.address !== undefined) {
            const written = applyCustomerAddressWrite(body.address)
            if (written.error) return send(response, written.error.status, written.error.body)
            merged.address = written.address
          }
          if (kind === 'products') {
            if (typeof body.account_group === 'number') {
              const group = STATIC_CATALOGS['account-groups'].find(item => item.id === body.account_group)
              merged.account_group = group ? { id: group.id, name: group.name } : body.account_group
            }
            if (body.taxes !== undefined) merged.taxes = catalogTaxes(body.taxes)
            if (typeof body.unit === 'string') merged.unit = { code: body.unit }
            if (typeof body.key === 'string') merged.key = { code: body.key }
          }
          return send(response, 200, repository.save(kind, merged))
        }
      }

      return send(response, 405, siigoError('not_supported', `El simulador no implementa ${method} ${url.pathname}.`))
    } catch (error) {
      log(`error: ${error instanceof Error ? error.message : String(error)}`)
      return send(response, 500, siigoError('simulator_error', 'Error interno del simulador.'))
    }
  }
}

function readStatus() {
  const output = execFileSync('supabase', ['status', '-o', 'env'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return parseStatusEnv(output)
}

async function main() {
  const storeFile = resolve(STORE_FILE)
  if (process.argv.includes('--reset')) {
    rmSync(storeFile, { force: true })
    console.log(`${STORE_FILE} borrado: el simulador vuelve a los datos del seed.`)
    return
  }

  const status = readStatus()
  assertLocalStack(status)
  const { default: pg } = await import('pg')
  const pool = new pg.Pool({ connectionString: status.DB_URL, max: 3 })
  const repository = createRepository({ query: (text, values) => pool.query(text, values), storeFile })
  const quiet = process.argv.includes('--quiet')
  const server = createServer(createHandler(repository, quiet ? undefined : message => console.log(`[siigo-local] ${message}`)))

  server.listen(SIIGO_LOCAL_PORT, SIIGO_LOCAL_HOST, () => {
    console.log(`Simulador de Siigo en ${SIIGO_LOCAL_URL} (base ${new URL(status.DB_URL).host}). Sin documentos fiscales.`)
  })
  const stop = () => server.close(() => pool.end().then(() => process.exit(0)))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`siigo-local: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}

import { once } from 'node:events'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHandler, createRepository, filterCustomers, localHost, paginate } from '../../scripts/siigo-local.mjs'
import { SIIGO_LOCAL_ACCESS_KEY, SIIGO_LOCAL_USERNAME } from '../../scripts/local-stack-env.mjs'

const customerRow = {
  id: '00000000-0000-4000-8300-000000000001', name: ['Laura', 'Méndez Ortiz'], display_name: 'Laura Méndez Ortiz',
  rfc_id: 'MEOL850312AB1', person_type: 'Physical', type: 'Customer', branch_office: 0, active: true,
  raw_payload: { identification: 'MEOL850312AB1', fiscal_regime: '612' }
}
const productRow = {
  id: '00000000-0000-4000-8400-000000000001', code: 'VIN-BL-19', name: 'Pintura vinílica blanca 19 L', type: 'Product', active: true,
  raw_payload: { prices: [{ currency_code: 'MXN', price_list: [{ position: 1, value: 1890 }] }] }
}

let base = ''
let server: ReturnType<typeof createServer>

beforeAll(async () => {
  const storeFile = join(mkdtempSync(join(tmpdir(), 'siigo-local-')), 'store.json')
  const repository = createRepository({
    storeFile,
    query: async (text: string) => ({ rows: text.includes('siigo_customers') ? [customerRow] : [productRow] })
  })
  server = createServer(createHandler(repository))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server.close()
})

async function call(path: string, init: { method?: string, body?: unknown, token?: string | null } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (init.token !== null) headers.Authorization = init.token ?? 'simulador-local-token'
  const response = await fetch(`${base}${path}`, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) })
  return { status: response.status, body: await response.json().catch(() => null) }
}

describe('simulador local de Siigo', () => {
  it('solo entrega token con las credenciales ficticias', async () => {
    expect((await call('/auth', { method: 'POST', token: null, body: { username: 'real@empresa.mx', access_key: 'x' } })).status).toBe(401)
    const ok = await call('/auth', { method: 'POST', token: null, body: { username: SIIGO_LOCAL_USERNAME, access_key: SIIGO_LOCAL_ACCESS_KEY } })
    expect(ok.body.access_token).toBe('simulador-local-token')
  })

  it('solo atiende peticiones dirigidas a localhost', async () => {
    const status = await new Promise<number | undefined>((resolveStatus, reject) => {
      request(`${base}/v1/taxes`, { headers: { Host: 'atacante.example', Authorization: 'simulador-local-token' } }, (response) => {
        response.resume()
        resolveStatus(response.statusCode)
      }).on('error', reject).end()
    })
    expect(status).toBe(403)
    expect(localHost('localhost:55328')).toBe(true)
    expect(localHost('127.0.0.1')).toBe(true)
  })

  it('no confunde propiedades heredadas con catálogos', async () => {
    expect((await call('/v1/constructor')).status).toBe(405)
  })

  it('rechaza peticiones sin token', async () => {
    expect((await call('/v1/customers', { token: null })).status).toBe(401)
  })

  it('sirve clientes y productos de la base local con forma de Siigo', async () => {
    const customer = await call(`/v1/customers/${customerRow.id}`)
    expect(customer.body).toMatchObject({ id: customerRow.id, name: ['Laura', 'Méndez Ortiz'], rfc_id: 'MEOL850312AB1', fiscal_regime: '612' })
    const products = await call('/v1/products?code=VIN-BL-19')
    expect(products.body.pagination.total_results).toBe(1)
    expect(products.body.results[0].prices[0].price_list[0].value).toBe(1890)
    expect((await call('/v1/customers/no-existe')).status).toBe(404)
  })

  it('guarda altas y cambios de clientes como Siigo', async () => {
    const created = await call('/v1/customers', { method: 'POST', body: {
      person_type: 'Moral', rfc_id: 'AAA010101AAA', name: 'Cliente Nuevo SA', address: { address: 'Calle 1' }, contacts: [{ first_name: 'Ana' }]
    } })
    expect(created.status).toBe(201)
    expect(created.body.name).toEqual(['Cliente Nuevo SA'])
    const updated = await call(`/v1/customers/${created.body.id}`, { method: 'PUT', body: { commercial_name: 'Nuevo' } })
    expect(updated.body).toMatchObject({ id: created.body.id, commercial_name: 'Nuevo', rfc_id: 'AAA010101AAA' })
    expect((await call('/v1/customers?identification=AAA010101AAA')).body.results).toHaveLength(1)
  })

  it('en PUT imita el límite real de la calle: 20 caracteres y address.address descartado', async () => {
    const created = await call('/v1/customers', { method: 'POST', body: {
      person_type: 'Moral', rfc_id: 'BBB010101BBB', name: 'Cliente Calle SA', address: { address: 'Calle 1' }, contacts: [{ first_name: 'Ana' }]
    } })
    const path = `/v1/customers/${created.body.id}`

    const tooLong = await call(path, { method: 'PUT', body: { address: { address: 'X'.repeat(256), street: 'X'.repeat(21) } } })
    expect(tooLong.status).toBe(400)
    expect(tooLong.body.Errors[0]).toMatchObject({ Code: 'length_max', Params: ['address.street'] })

    const ok = await call(path, { method: 'PUT', body: { address: { address: 'BOULEVARD LARGO COMPLETO', street: 'BLVD LARGO' } } })
    expect(ok.status).toBe(200)
    expect(ok.body.address).toEqual({ street: 'BLVD LARGO' })
    expect((await call(path)).body.address).toEqual({ street: 'BLVD LARGO' })

    const sinStreet = await call(path, { method: 'PUT', body: { address: { address: 'Solo address' } } })
    expect(sinStreet.body.address).toEqual({ street: '' })
  })

  it('al editar un producto completa los impuestos desde el catálogo', async () => {
    const created = await call('/v1/products', { method: 'POST', body: { code: 'IVA-PUT', name: 'Impuestos', account_group: 1, taxes: [{ id: 1 }] } })
    expect(created.body.taxes).toMatchObject([{ id: 1, percentage: 16 }])
    const path = `/v1/products/${created.body.id}`

    const sixteen = await call(path, { method: 'PUT', body: { name: 'Editado', taxes: [{ id: 1 }] } })
    expect(sixteen.body.taxes).toMatchObject([{ id: 1, percentage: 16 }])
    expect((await call(path, { method: 'PUT', body: { name: 'Sin taxes' } })).body.taxes).toEqual(sixteen.body.taxes)

    await call(path, { method: 'PUT', body: { taxes: [{ id: 2 }] } })
    expect((await call(path)).body.taxes).toMatchObject([{ id: 2, percentage: 0 }])
    expect((await call(path, { method: 'PUT', body: { taxes: [] } })).body.taxes).toEqual([])
  })

  it('no permite códigos de producto duplicados', async () => {
    const duplicate = await call('/v1/products', { method: 'POST', body: { code: 'VIN-BL-19', name: 'Otro', account_group: 1 } })
    expect(duplicate.status).toBe(400)
  })

  it('nunca crea documentos fiscales', async () => {
    for (const path of ['/v1/invoices', '/v1/vouchers', '/v1/credit-notes', '/v1/journals']) {
      const response = await call(path, { method: 'POST', body: {} })
      expect(response.status).toBe(403)
      expect(response.body.Errors[0].Code).toBe('simulator_fiscal_disabled')
    }
    expect((await call('/v1/invoices')).body.results).toEqual([])
  })

  it('pagina y filtra como la API', () => {
    const query = new URLSearchParams({ page: '2', page_size: '1' })
    expect(paginate([1, 2, 3], query)).toMatchObject({ pagination: { page: 2, page_size: 1, total_results: 3 }, results: [2] })
    expect(filterCustomers([{ identification: 'X', branch_office: 0 }, { identification: 'Y' }], new URLSearchParams({ identification: 'X', branch_office: '0' }))).toHaveLength(1)
  })

  it('simula la caída de Siigo (503) y vuelve a normal', async () => {
    const state = '/_simulador/estado'
    expect((await call(state)).body).toEqual({ caido: false })
    try {
      expect((await call(state, { method: 'PUT', body: { caido: true } })).body).toEqual({ caido: true })
      expect((await call('/v1/products')).status).toBe(503)
      expect((await call('/auth', { method: 'POST', token: null, body: { username: SIIGO_LOCAL_USERNAME, access_key: SIIGO_LOCAL_ACCESS_KEY } })).status).toBe(503)
    } finally {
      await call(state, { method: 'PUT', body: { caido: false } })
    }
    expect((await call('/v1/products')).status).toBe(200)
  })

  it('no cambia de estado sin un cuerpo JSON válido', async () => {
    const plain = await fetch(`${base}/_simulador/estado`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: '{"caido":true}' })
    expect(plain.status).toBe(415)
    expect((await call('/_simulador/estado', { method: 'PUT', body: { caido: 'si' } })).status).toBe(400)
    expect((await call('/_simulador/estado')).body).toEqual({ caido: false })
  })
})

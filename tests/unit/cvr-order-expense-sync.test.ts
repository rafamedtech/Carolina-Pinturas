import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'

// CVR-23 · Aviso a CVR cuando cambia un pedido de Carrocería (gasto de la orden de trabajo).

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  config: { url: 'https://cvr.example.test', token: 't'.repeat(40) },
  syncToken: { value: 's'.repeat(40) },
  findUnique: vi.fn()
}))

vi.stubGlobal('createError', createError)
vi.stubGlobal('$fetch', mocks.fetch)
vi.mock('#app/nuxt', async importOriginal => ({ ...(await importOriginal<object>()), useRuntimeConfig: () => ({ cvrIntegration: mocks.config, cvrSyncToken: mocks.syncToken.value }) }))
vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({ salesOrder: { findUnique: mocks.findUnique } })
}))

const { notifyCvrSalesOrderChanged } = await import('../../server/utils/cvr-integration')
const { cvrExpenseSyncRequest, syncCvrOrderExpense } = await import('../../server/utils/cvr-order-expense-sync')

const orderId = '3f2b6c1e-8a4d-4f7e-9b2a-1c5d7e9f0a12'
const itemId = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f'

beforeEach(() => {
  mocks.fetch.mockReset()
  mocks.findUnique.mockReset()
  mocks.config.url = 'https://cvr.example.test'
  mocks.config.token = 't'.repeat(40)
  mocks.syncToken.value = 's'.repeat(40)
  vi.spyOn(console, 'warn').mockReset().mockImplementation(() => {})
})

describe('cvrExpenseSyncRequest', () => {
  it('avisa al crear, editar, cambiar estado o vínculo, y al cambiar partidas que mueven el total', () => {
    expect(cvrExpenseSyncRequest('POST', '/api/orders', { id: orderId })).toEqual({ orderId, linkChanged: false })
    expect(cvrExpenseSyncRequest('PUT', `/api/orders/${orderId}`, null)).toEqual({ orderId, linkChanged: false })
    expect(cvrExpenseSyncRequest('PATCH', `/api/orders/${orderId}/status`, null)).toEqual({ orderId, linkChanged: false })
    expect(cvrExpenseSyncRequest('PATCH', `/api/orders/${orderId}/cvr-order?x=1`, null)).toEqual({ orderId, linkChanged: true })
    expect(cvrExpenseSyncRequest('DELETE', `/api/orders/${orderId}/items/${itemId}`, null)).toEqual({ orderId, linkChanged: false })
    expect(cvrExpenseSyncRequest('PATCH', `/api/orders/${orderId}/items/${itemId}/cantidad`, null)).toEqual({ orderId, linkChanged: false })
    expect(cvrExpenseSyncRequest('PATCH', `/api/orders/${orderId}/items/${itemId}/precio`, null)).toEqual({ orderId, linkChanged: false })
  })

  it('no avisa en lecturas ni en cambios que no mueven total, estado o vínculo', () => {
    expect(cvrExpenseSyncRequest('GET', `/api/orders/${orderId}`, null)).toBeNull()
    expect(cvrExpenseSyncRequest('POST', '/api/orders', { ok: true })).toBeNull()
    expect(cvrExpenseSyncRequest('PATCH', `/api/orders/${orderId}/tags`, null)).toBeNull()
    expect(cvrExpenseSyncRequest('PATCH', `/api/orders/${orderId}/remision`, null)).toBeNull()
    expect(cvrExpenseSyncRequest('POST', `/api/orders/${orderId}/payments`, null)).toBeNull()
    expect(cvrExpenseSyncRequest('PATCH', `/api/orders/${orderId}/items/${itemId}/observaciones`, null)).toBeNull()
    expect(cvrExpenseSyncRequest('PUT', '/api/orders/no-es-uuid', null)).toBeNull()
  })
})

describe('syncCvrOrderExpense', () => {
  it('avisa por pedidos con orden vinculada o de cliente Carrocería', async () => {
    mocks.fetch.mockResolvedValue({ result: 'created' })
    mocks.findUnique.mockResolvedValue({ cvrServiceOrderId: null, customer: { cvrWorkshopSlug: 'carroceria' } })
    await expect(syncCvrOrderExpense({ orderId, linkChanged: false })).resolves.toBe(true)
    expect(mocks.fetch).toHaveBeenCalledWith(`/api/integrations/carolina/sales-orders/${orderId}/sync`, expect.objectContaining({
      baseURL: 'https://cvr.example.test',
      method: 'POST',
      headers: { Authorization: `Bearer ${'s'.repeat(40)}` },
      retry: 0
    }))
    // El aviso no lleva importes: CVR relee el pedido.
    expect(mocks.fetch.mock.calls[0]![1]).not.toHaveProperty('body')

    mocks.findUnique.mockResolvedValue({ cvrServiceOrderId: orderId, customer: { cvrWorkshopSlug: null } })
    await expect(syncCvrOrderExpense({ orderId, linkChanged: false })).resolves.toBe(true)
  })

  it('al desvincular avisa aunque el pedido ya no tenga orden ni cliente Carrocería', async () => {
    mocks.fetch.mockResolvedValue({ result: 'removed' })
    mocks.findUnique.mockResolvedValue({ cvrServiceOrderId: null, customer: { cvrWorkshopSlug: null } })
    await expect(syncCvrOrderExpense({ orderId, linkChanged: true })).resolves.toBe(true)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  it('no avisa por pedidos de otros clientes ni inexistentes', async () => {
    mocks.findUnique.mockResolvedValue({ cvrServiceOrderId: null, customer: { cvrWorkshopSlug: null } })
    await expect(syncCvrOrderExpense({ orderId, linkChanged: false })).resolves.toBe(false)
    mocks.findUnique.mockResolvedValue(null)
    await expect(syncCvrOrderExpense({ orderId, linkChanged: false })).resolves.toBe(false)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
})

describe('notifyCvrSalesOrderChanged', () => {
  it('sin token de sync no avisa, no usa el de consulta y lo deja en el log', async () => {
    mocks.syncToken.value = ' '
    await expect(notifyCvrSalesOrderChanged(orderId)).resolves.toBe(false)
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(console.warn).toHaveBeenCalledTimes(1)
    const message = vi.mocked(console.warn).mock.calls[0]!.join(' ')
    expect(message).toContain('NUXT_CVR_SYNC_TOKEN')
    expect(message).not.toContain('t'.repeat(40))
  })

  it('avisa con el token de sync aunque falte el de consulta', async () => {
    mocks.config.token = ''
    mocks.fetch.mockResolvedValue({ result: 'unchanged' })
    await expect(notifyCvrSalesOrderChanged(orderId)).resolves.toBe(true)
    expect(mocks.fetch.mock.calls[0]![1].headers).toEqual({ Authorization: `Bearer ${'s'.repeat(40)}` })
  })

  it('sin URL la integración está apagada: no avisa ni registra', async () => {
    mocks.config.url = ''
    await expect(notifyCvrSalesOrderChanged(orderId)).resolves.toBe(false)
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('si CVR falla o la URL no usa HTTPS, no lanza error', async () => {
    mocks.fetch.mockRejectedValue(Object.assign(new Error('caído'), { statusCode: 502 }))
    await expect(notifyCvrSalesOrderChanged(orderId)).resolves.toBe(false)
    mocks.config.url = 'http://cvr.example.test'
    await expect(notifyCvrSalesOrderChanged(orderId)).resolves.toBe(false)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })
})

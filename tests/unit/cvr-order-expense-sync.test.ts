import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'

// CVR-23 · Aviso a CVR cuando cambia un pedido de Carrocería (gasto de la orden de trabajo).

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  config: { url: 'https://cvr.example.test', token: 't'.repeat(40) },
  findUnique: vi.fn()
}))

vi.stubGlobal('createError', createError)
vi.stubGlobal('$fetch', mocks.fetch)
vi.mock('#app/nuxt', async importOriginal => ({ ...(await importOriginal<object>()), useRuntimeConfig: () => ({ cvrIntegration: mocks.config }) }))
vi.mock('../../server/utils/prisma', () => ({
  usePrisma: () => ({ salesOrder: { findUnique: mocks.findUnique } })
}))

const { notifyCvrSalesOrderChanged } = await import('../../server/utils/cvr-integration')
const { cvrExpenseSyncOrderId, syncCvrOrderExpense } = await import('../../server/utils/cvr-order-expense-sync')

const orderId = '3f2b6c1e-8a4d-4f7e-9b2a-1c5d7e9f0a12'
const itemId = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f'

beforeEach(() => {
  mocks.fetch.mockReset()
  mocks.findUnique.mockReset()
  mocks.config.url = 'https://cvr.example.test'
  mocks.config.token = 't'.repeat(40)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('cvrExpenseSyncOrderId', () => {
  it('avisa al crear, editar, cambiar estado o vínculo, y al cambiar partidas que mueven el total', () => {
    expect(cvrExpenseSyncOrderId('POST', '/api/orders', { id: orderId })).toBe(orderId)
    expect(cvrExpenseSyncOrderId('PUT', `/api/orders/${orderId}`, null)).toBe(orderId)
    expect(cvrExpenseSyncOrderId('PATCH', `/api/orders/${orderId}/status`, null)).toBe(orderId)
    expect(cvrExpenseSyncOrderId('PATCH', `/api/orders/${orderId}/cvr-order?x=1`, null)).toBe(orderId)
    expect(cvrExpenseSyncOrderId('DELETE', `/api/orders/${orderId}/items/${itemId}`, null)).toBe(orderId)
    expect(cvrExpenseSyncOrderId('PATCH', `/api/orders/${orderId}/items/${itemId}/cantidad`, null)).toBe(orderId)
    expect(cvrExpenseSyncOrderId('PATCH', `/api/orders/${orderId}/items/${itemId}/precio`, null)).toBe(orderId)
  })

  it('no avisa en lecturas ni en cambios que no mueven total, estado o vínculo', () => {
    expect(cvrExpenseSyncOrderId('GET', `/api/orders/${orderId}`, null)).toBeNull()
    expect(cvrExpenseSyncOrderId('POST', '/api/orders', { ok: true })).toBeNull()
    expect(cvrExpenseSyncOrderId('PATCH', `/api/orders/${orderId}/tags`, null)).toBeNull()
    expect(cvrExpenseSyncOrderId('PATCH', `/api/orders/${orderId}/remision`, null)).toBeNull()
    expect(cvrExpenseSyncOrderId('POST', `/api/orders/${orderId}/payments`, null)).toBeNull()
    expect(cvrExpenseSyncOrderId('PATCH', `/api/orders/${orderId}/items/${itemId}/observaciones`, null)).toBeNull()
    expect(cvrExpenseSyncOrderId('PUT', '/api/orders/no-es-uuid', null)).toBeNull()
  })
})

describe('syncCvrOrderExpense', () => {
  it('avisa por pedidos con orden vinculada o de cliente Carrocería', async () => {
    mocks.fetch.mockResolvedValue({ result: 'created' })
    mocks.findUnique.mockResolvedValue({ cvrServiceOrderId: null, customer: { cvrWorkshopSlug: 'carroceria' } })
    await expect(syncCvrOrderExpense(orderId)).resolves.toBe(true)
    expect(mocks.fetch).toHaveBeenCalledWith(`/api/integrations/carolina/sales-orders/${orderId}/sync`, expect.objectContaining({
      baseURL: 'https://cvr.example.test',
      method: 'POST',
      headers: { Authorization: `Bearer ${'t'.repeat(40)}` },
      retry: 0
    }))
    // El aviso no lleva importes: CVR relee el pedido.
    expect(mocks.fetch.mock.calls[0]![1]).not.toHaveProperty('body')

    mocks.findUnique.mockResolvedValue({ cvrServiceOrderId: orderId, customer: { cvrWorkshopSlug: null } })
    await expect(syncCvrOrderExpense(orderId)).resolves.toBe(true)
  })

  it('no avisa por pedidos de otros clientes ni inexistentes', async () => {
    mocks.findUnique.mockResolvedValue({ cvrServiceOrderId: null, customer: { cvrWorkshopSlug: null } })
    await expect(syncCvrOrderExpense(orderId)).resolves.toBe(false)
    mocks.findUnique.mockResolvedValue(null)
    await expect(syncCvrOrderExpense(orderId)).resolves.toBe(false)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
})

describe('notifyCvrSalesOrderChanged', () => {
  it('si CVR falla o no está configurado, no lanza error', async () => {
    mocks.fetch.mockRejectedValue(Object.assign(new Error('caído'), { statusCode: 502 }))
    await expect(notifyCvrSalesOrderChanged(orderId)).resolves.toBe(false)
    mocks.config.token = ''
    await expect(notifyCvrSalesOrderChanged(orderId)).resolves.toBe(false)
    mocks.config.token = 't'.repeat(40)
    mocks.config.url = 'http://cvr.example.test'
    await expect(notifyCvrSalesOrderChanged(orderId)).resolves.toBe(false)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })
})

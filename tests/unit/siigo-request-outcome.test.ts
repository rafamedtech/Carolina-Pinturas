import { createError } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { siigoRequest } from '../../server/utils/siigo'
import { isSiigoOutcomeUnknown } from '../../server/utils/siigo-errors'

vi.mock('#app/nuxt', async importOriginal => ({
  ...(await importOriginal<object>()),
  useRuntimeConfig: () => ({
    siigo: { apiUrl: 'https://siigo.test', username: 'u', accessKey: 'k', applicationId: 'app' }
  })
}))

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn()
  // El plugin de Nuxt llama a `$fetch.create(...)` al importar el módulo.
  return Object.assign(mock, { create: () => mock })
})

vi.mock('ofetch', async importOriginal => ({ ...(await importOriginal<object>()), $fetch: fetchMock }))

function httpError(status: number, data?: unknown) {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status }, data })
}

// `siigoRequest` guarda el token en memoria del módulo: la primera llamada lo pide y
// las demás lo reutilizan, así que cada prueba responde primero `/auth` si hace falta.
beforeEach(() => {
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('$fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/auth')) return { access_token: 'token' }
    throw new Error(`Sin respuesta preparada para ${url}`)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function failPost(error: unknown) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/auth')) return { access_token: 'token' }
    throw error
  })
  return siigoRequest('/v1/customers', { method: 'POST', body: {} }).catch(e => e)
}

describe('siigoRequest: resultado desconocido de una escritura', () => {
  it('un timeout queda marcado como resultado desconocido y conserva el 504 y su mensaje', async () => {
    const error = await failPost(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))

    expect(error).toMatchObject({ statusCode: 504, statusMessage: 'Siigo tardó demasiado en responder. Intenta actualizar de nuevo.' })
    expect(isSiigoOutcomeUnknown(error)).toBe(true)
  })

  it('un fallo de red sin respuesta queda marcado y conserva el 502', async () => {
    const error = await failPost(new Error('fetch failed'))

    expect(error).toMatchObject({ statusCode: 502, statusMessage: 'Siigo no pudo completar la consulta.' })
    expect(isSiigoOutcomeUnknown(error)).toBe(true)
  })

  it('un 5xx de Siigo queda marcado y conserva el 502', async () => {
    const error = await failPost(httpError(503))

    expect(error).toMatchObject({ statusCode: 502 })
    expect(isSiigoOutcomeUnknown(error)).toBe(true)
  })

  it.each([400, 401, 403, 409, 422, 429])('un %s de Siigo es un rechazo: no se marca y conserva su status', async (status) => {
    const error = await failPost(httpError(status, { Errors: [{ Code: 'invalid_value', Message: 'Dato inválido' }] }))

    expect(error).toMatchObject({ statusCode: status })
    expect(isSiigoOutcomeUnknown(error)).toBe(false)
  })

  it('el fallo de autenticación previo al POST no se marca: no se envió nada', async () => {
    // El token vive en memoria del módulo: se recarga para forzar la autenticación.
    vi.resetModules()
    const fresh = await import('../../server/utils/siigo')
    const freshErrors = await import('../../server/utils/siigo-errors')
    fetchMock.mockReset()
    fetchMock.mockRejectedValue(new Error('fetch failed'))

    const error = await fresh.siigoRequest('/v1/customers', { method: 'POST', body: {} }).catch(e => e)

    expect(error).toMatchObject({ statusCode: 502, statusMessage: expect.stringContaining('No se pudo autenticar') })
    expect(freshErrors.isSiigoOutcomeUnknown(error)).toBe(false)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('isSiigoOutcomeUnknown es falso para valores que no son errores marcados', () => {
    expect(isSiigoOutcomeUnknown(undefined)).toBe(false)
    expect(isSiigoOutcomeUnknown(null)).toBe(false)
    expect(isSiigoOutcomeUnknown(new Error('x'))).toBe(false)
    expect(isSiigoOutcomeUnknown('timeout')).toBe(false)
  })
})

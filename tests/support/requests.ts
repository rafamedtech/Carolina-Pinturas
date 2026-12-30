import { flushPromises } from '@vue/test-utils'
import { registerEndpoint } from '@nuxt/test-utils/runtime'

const CONTROL_URL = '/api/__control'

/**
 * Para comprobar que NO llega otra petición: envía una de control por el mismo camino y espera su respuesta.
 * Las que ya se habían iniciado llegan antes a su endpoint, así que después basta con contarlas.
 */
export async function flushRequests() {
  await flushPromises()
  let received = false
  const unregister = registerEndpoint(CONTROL_URL, () => {
    received = true
    return {}
  })
  try {
    await globalThis.$fetch(CONTROL_URL)
  } finally {
    unregister()
  }
  if (!received) throw new Error('La petición de control no llegó a su endpoint.')
}

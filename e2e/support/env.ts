import { fileURLToPath } from 'node:url'
import { APP_URL, CVR_LOCAL_URL, LOCAL_HOSTS, SIIGO_LOCAL_URL } from '../../scripts/local-stack-env.mjs'

export const PINTURAS_URL = process.env.E2E_PINTURAS_URL || APP_URL
export const CVR_URL = process.env.E2E_CVR_URL || CVR_LOCAL_URL
export const SIIGO_URL = process.env.E2E_SIIGO_URL || SIIGO_LOCAL_URL

export const authFile = (role: string) => fileURLToPath(new URL(`../.auth/${role}.json`, import.meta.url))

export const HOW_TO_START = 'Arranca el entorno local desde la raíz del workspace: node scripts/local.mjs up'

/** Cada URL debe ser localhost/127.0.0.1 y usar el puerto del entorno local. */
export function assertLocalServices() {
  for (const [name, value, expected] of [
    ['E2E_PINTURAS_URL', PINTURAS_URL, APP_URL],
    ['E2E_CVR_URL', CVR_URL, CVR_LOCAL_URL],
    ['E2E_SIIGO_URL', SIIGO_URL, SIIGO_LOCAL_URL]
  ] as const) {
    const url = new URL(value)
    const port = new URL(expected).port
    if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.hostname) || url.port !== port) {
      throw new Error(`E2E cancelado: ${name}=${value} no es local. Solo se permite http://localhost o http://127.0.0.1 en el puerto ${port}.`)
    }
  }
}

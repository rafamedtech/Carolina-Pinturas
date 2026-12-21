import { readApiErrorMessage } from '@rafamedtech/nuxt-shared/utils'

/**
 * Devuelve el `statusMessage` que una ruta de la API envía en el cuerpo del error.
 *
 * Desde Nuxt 4.7 `useFetch`/`useAsyncData` tipan `error.data` como `unknown`; en tiempo
 * de ejecución sigue llegando el cuerpo de `createError` (`{ statusMessage, data }`).
 * Delega en el helper de la capa compartida.
 */
export function apiErrorMessage(error: unknown): string | undefined {
  return readApiErrorMessage(error, ['data.statusMessage'])
}

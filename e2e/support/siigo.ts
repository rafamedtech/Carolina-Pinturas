import { SIIGO_URL } from './env'

export async function setSiigoDown(caido: boolean) {
  const response = await fetch(`${SIIGO_URL}/_simulador/estado`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ caido }),
    signal: AbortSignal.timeout(5_000)
  })
  if (!response.ok) throw new Error(`El simulador de Siigo no aceptó el cambio de estado (${response.status}). Reinícialo para cargar la versión actual.`)
}

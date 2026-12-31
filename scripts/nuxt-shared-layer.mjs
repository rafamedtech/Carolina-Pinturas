// Decide de dónde sale la capa `@rafamedtech/nuxt-shared`.
//
// Sin `NUXT_SHARED_LOCAL` se usa el paquete publicado (versión exacta de
// package.json), como en CI y Vercel. Con `NUXT_SHARED_LOCAL=1` se usa la
// copia hermana `../nuxt-shared` (o la ruta que indique la variable) para
// probar cambios de la capa sin publicar ni empaquetar. Las utilidades se leen
// de su `dist/`: deja `bun run dev` corriendo en nuxt-shared para recompilarlas.
//
// La capa declara `@nuxt/ui` como peer y solo importa sus tipos. El paquete
// publicado lo encuentra en el `node_modules` de la app; la copia local usa un
// enlace simbólico en `nuxt-shared/node_modules` hacia la copia de la app, para
// que el compilador de SFC resuelva `defineProps<ButtonProps>()`.
//
// Nunca se permite en CI, Vercel ni con NODE_ENV=production: el build debe
// usar la versión publicada.

import { existsSync, lstatSync, mkdirSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

export const SHARED_PACKAGE = '@rafamedtech/nuxt-shared'
export const TYPE_ONLY_PEERS = ['@nuxt/ui']

export function linkTypeOnlyPeers(layerRoot, appRoot) {
  for (const peer of TYPE_ONLY_PEERS) {
    const target = resolve(appRoot, 'node_modules', peer)
    const link = resolve(layerRoot, 'node_modules', peer)
    if (!existsSync(target)) continue
    if (existsSync(link) && realpathSync(link) === realpathSync(target)) continue
    // Un enlace roto o hacia otra app se reemplaza; una instalación real se respeta.
    try {
      if (!lstatSync(link).isSymbolicLink()) continue
      unlinkSync(link)
    } catch {
      // No hay enlace previo.
    }
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(target, link, 'dir')
  }
}

export function nuxtSharedLayer(appRoot, env = process.env) {
  const value = env.NUXT_SHARED_LOCAL?.trim()
  if (!value || value === '0' || value === 'false') return { layer: SHARED_PACKAGE, alias: {}, local: false }

  if (env.CI || env.VERCEL || env.NODE_ENV === 'production') {
    throw new Error('NUXT_SHARED_LOCAL solo es para desarrollo local; quítalo en CI, Vercel y builds de producción.')
  }

  const root = value === '1' || value === 'true'
    ? resolve(appRoot, '../nuxt-shared')
    : isAbsolute(value) ? value : resolve(appRoot, value)
  const dist = resolve(root, 'dist')

  if (!existsSync(resolve(root, 'nuxt.config.ts'))) {
    throw new Error(`NUXT_SHARED_LOCAL: ${root} no es la capa nuxt-shared (falta nuxt.config.ts).`)
  }
  if (!existsSync(resolve(dist, 'index.js'))) {
    throw new Error(`NUXT_SHARED_LOCAL: falta ${dist}/index.js; ejecuta bun run build (o bun run dev) en nuxt-shared.`)
  }

  linkTypeOnlyPeers(root, appRoot)

  return {
    layer: root,
    local: true,
    alias: {
      [`${SHARED_PACKAGE}/utils`]: resolve(dist, 'index.js'),
      [`${SHARED_PACKAGE}/siigo-mexico`]: resolve(dist, 'siigo-mexico/index.js'),
      [`${SHARED_PACKAGE}/siigo-mexico-locations`]: resolve(dist, 'siigo-mexico-locations.js')
    }
  }
}

import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { nuxtSharedLayer } from '../../scripts/nuxt-shared-layer.mjs'

function workspace(withDist = true) {
  const root = mkdtempSync(join(tmpdir(), 'nuxt-shared-layer-'))
  const app = join(root, 'app')
  const layer = join(root, 'nuxt-shared')
  mkdirSync(app)
  mkdirSync(join(layer, 'dist'), { recursive: true })
  writeFileSync(join(layer, 'nuxt.config.ts'), 'export default {}')
  if (withDist) writeFileSync(join(layer, 'dist', 'index.js'), '')
  return { app, layer }
}

describe('nuxtSharedLayer', () => {
  it('usa el paquete publicado sin NUXT_SHARED_LOCAL', () => {
    expect(nuxtSharedLayer('/app', {})).toEqual({ layer: '@rafamedtech/nuxt-shared', alias: {}, local: false })
    expect(nuxtSharedLayer('/app', { NUXT_SHARED_LOCAL: '0' }).local).toBe(false)
  })

  it('usa la copia hermana y sus utilidades compiladas con NUXT_SHARED_LOCAL=1', () => {
    const { app, layer } = workspace()
    const result = nuxtSharedLayer(app, { NUXT_SHARED_LOCAL: '1' })
    expect(result.layer).toBe(layer)
    expect(result.alias['@rafamedtech/nuxt-shared/utils']).toBe(join(layer, 'dist', 'index.js'))
    expect(result.alias['@rafamedtech/nuxt-shared/siigo-mexico-locations']).toBe(join(layer, 'dist', 'siigo-mexico-locations.js'))
    expect(result.alias['@rafamedtech/nuxt-shared/siigo-mexico']).toBe(join(layer, 'dist', 'siigo-mexico', 'index.js'))
  })

  it('nunca se activa en CI, Vercel ni builds de producción', () => {
    const { app } = workspace()
    expect(() => nuxtSharedLayer(app, { NUXT_SHARED_LOCAL: '1', CI: 'true' })).toThrow(/CI, Vercel/)
    expect(() => nuxtSharedLayer(app, { NUXT_SHARED_LOCAL: '1', VERCEL: '1' })).toThrow(/CI, Vercel/)
    expect(() => nuxtSharedLayer(app, { NUXT_SHARED_LOCAL: '1', NODE_ENV: 'production' })).toThrow(/builds de producción/)
  })

  it('enlaza @nuxt/ui de la app dentro de la capa y lo corrige si apunta a otra app', () => {
    const { app, layer } = workspace()
    const other = join(app, '..', 'otra-app')
    for (const root of [app, other]) mkdirSync(join(root, 'node_modules', '@nuxt', 'ui'), { recursive: true })
    nuxtSharedLayer(other, { NUXT_SHARED_LOCAL: '1' })
    expect(realpathSync(join(layer, 'node_modules', '@nuxt', 'ui'))).toBe(realpathSync(join(other, 'node_modules', '@nuxt', 'ui')))
    nuxtSharedLayer(app, { NUXT_SHARED_LOCAL: '1' })
    expect(realpathSync(join(layer, 'node_modules', '@nuxt', 'ui'))).toBe(realpathSync(join(app, 'node_modules', '@nuxt', 'ui')))
  })

  it('exige la capa compilada', () => {
    const { app } = workspace(false)
    expect(() => nuxtSharedLayer(app, { NUXT_SHARED_LOCAL: '1' })).toThrow(/bun run build/)
  })

  it('rechaza una ruta que no es la capa', () => {
    const { app } = workspace()
    expect(() => nuxtSharedLayer(app, { NUXT_SHARED_LOCAL: app })).toThrow(/no es la capa/)
  })
})

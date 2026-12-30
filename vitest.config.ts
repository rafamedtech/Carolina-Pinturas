import { defineVitestConfig } from '@nuxt/test-utils/config'
import { configDefaults } from 'vitest/config'

// Los tests unitarios (tests/unit) corren en Node; los de componentes
// (tests/nuxt) declaran `@vitest-environment nuxt` en el propio archivo.
export default defineVitestConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Solo muestra la salida de consola de las pruebas que fallan.
    silent: 'passed-only',
    // e2e/ son pruebas de Playwright (`bun run test:e2e`), no de Vitest.
    exclude: [...configDefaults.exclude, 'e2e/**'],
    environmentOptions: {
      nuxt: {
        domEnvironment: 'happy-dom'
      }
    }
  }
})

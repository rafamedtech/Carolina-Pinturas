import { defineConfig, devices } from '@playwright/test'
import { assertLocalServices } from './e2e/support/env'

// Solo contra el entorno local, ya arriba (`node scripts/local.mjs up`): aquí
// no se arrancan servidores. Ver README § «Pruebas E2E».
assertLocalServices()

export default defineConfig({
  testDir: './e2e',
  // Los flujos comparten inventario y reporte: uno a la vez y sin reintentos.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // `nuxt dev` compila cada página la primera vez que se visita.
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  globalSetup: './e2e/support/global-setup.ts',
  globalTeardown: './e2e/support/global-teardown.ts',
  use: {
    ...devices['Desktop Chrome'],
    locale: 'es-MX',
    timezoneId: 'America/Tijuana',
    actionTimeout: 20_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  }
})

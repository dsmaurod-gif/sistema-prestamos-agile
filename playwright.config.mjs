import { defineConfig, devices } from '@playwright/test';
import { defineBddConfig } from 'playwright-bdd';
import { LLAVE_ANON, URL_API, URL_WEB } from './scripts/local/config.mjs';

// Pruebas E2E y de comportamiento (Gherkin en español) sobre la app Angular real y el despliegue local.
const testDir = defineBddConfig({
  features: 'tests/e2e/features/*.feature',
  steps: 'tests/e2e/pasos/*.mjs',
});

export default defineConfig({
  testDir,
  workers: 1, // los escenarios comparten la base de datos local
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: URL_WEB, locale: 'es-PE', timezoneId: 'America/Lima', trace: 'retain-on-failure', ...devices['Desktop Chrome'] },
  webServer: [
    {
      command: 'node scripts/local/entorno-local.mjs',
      url: `${URL_API}/auth/v1/user`,
      timeout: 180_000,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'npm --prefix frontend start',
      url: URL_WEB,
      timeout: 180_000,
      reuseExistingServer: !process.env.CI,
      env: { SUPABASE_URL: URL_API, SUPABASE_PUBLISHABLE_KEY: LLAVE_ANON },
    },
  ],
});

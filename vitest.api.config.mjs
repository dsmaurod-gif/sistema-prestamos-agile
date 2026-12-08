import { defineConfig } from 'vitest/config';

// Pruebas de API contra el despliegue local (PostgreSQL + PostgREST + pasarela de Auth).
export default defineConfig({
  test: {
    include: ['tests/api/**/*.test.mjs'],
    globalSetup: ['tests/api/entorno.mjs'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 200_000,
  },
});

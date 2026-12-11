import { defineConfig } from 'vitest/config';

// Pruebas de integración de la base de datos (PostgreSQL embebido con PGlite).
export default defineConfig({
  test: {
    include: ['tests/db/**/*.test.mjs', 'tests/funciones/**/*.test.mjs'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

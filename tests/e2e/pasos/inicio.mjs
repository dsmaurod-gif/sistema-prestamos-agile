import { expect } from '@playwright/test';
import { Cuando, Dado, Entonces } from './comunes.mjs';

/** La fila pagada se ve en negro PAGO_VISIBLE_MS (5 s, frontend/src/app/pages/inicio.ts) y luego sale. */
const ESPERA_RETIRO_MS = 15_000;

const bloque = (page, titulo) => page.getByRole('region', { name: titulo });
const fila = (page, titulo, texto) => bloque(page, titulo).getByRole('listitem').filter({ hasText: texto });

Entonces('estoy en {string}', async ({ page }, ruta) => {
  await expect(page).toHaveURL((url) => url.pathname === ruta);
});

Entonces('en el bloque {string} veo {string} con la etiqueta {string}', async ({ page }, titulo, texto, etiqueta) => {
  await expect(fila(page, titulo, texto).getByText(etiqueta, { exact: true })).toBeVisible();
});

Entonces('al rato el bloque {string} ya no muestra {string}', async ({ page }, titulo, texto) => {
  await expect(fila(page, titulo, texto)).toHaveCount(0, { timeout: ESPERA_RETIRO_MS });
});

Dado('que el cliente {string} tiene un préstamo desembolsado el {string}', async ({ page }, dni, fecha) => {
  await page.goto('/clientes');
  await page.getByRole('button', { name: '+ Registrar' }).click();
  await page.locator('#inp-dni').fill(dni);
  await page.locator('#inp-caducidad').fill('2032-01-01');
  await page.locator('#inp-nombres').fill('Prueba');
  await page.locator('#inp-apellidos').fill('Cartera Inicio');
  await page.locator('#inp-telefono').fill('987654321');
  await page.getByRole('button', { name: 'Registrar cliente' }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]{36}$/);
  await page.getByRole('link', { name: '+ Nuevo préstamo' }).click();
  await expect(page.getByText(`DNI ${dni}`).first()).toBeVisible();
  await page.getByPlaceholder('0.00').fill('600');
  await page.getByLabel('Plazo (meses)').fill('3');
  await page.locator('#inp-fecha-desembolso').fill(fecha);
  await page.getByRole('button', { name: 'Evaluar solicitud' }).click();
  await page.getByLabel(/El cliente está conforme/).check();
  await page.getByRole('button', { name: 'Aprobar préstamo' }).click();
  await expect(page.getByText('Detalle del préstamo')).toBeVisible();
});

Cuando('cobro desde el inicio el préstamo de {string}', async ({ page }, texto) => {
  await fila(page, 'Préstamos vigentes del mes', texto)
    .or(fila(page, 'Préstamos morosos', texto))
    .getByRole('button', { name: 'Cobrar' })
    .click();
  await expect(page.getByRole('heading', { name: 'Registrar pago' })).toBeVisible();
});

Cuando('elijo en el inicio la sede {string}', async ({ page }, sede) => {
  await page.locator('#sel-sede-inicio').selectOption({ label: sede });
});

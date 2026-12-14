import { expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Cuando, Entonces } from './comunes.mjs';

const VOUCHER = join(dirname(fileURLToPath(import.meta.url)), '..', 'archivos', 'voucher.png');

Cuando('ingreso el número de operación {string}', async ({ page }, numero) => {
  await page.locator('#inp-ref-transf').fill(numero);
});

Cuando('adjunto el voucher de la transferencia', async ({ page }) => {
  await page.locator('#inp-voucher-transf').setInputFiles(VOUCHER);
  await expect(page.locator('app-registrar-transferencia img')).toBeVisible();
});

Cuando('adjunto un archivo que no es un voucher', async ({ page }) => {
  await page.locator('#inp-voucher-transf').setInputFiles({
    name: 'voucher.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('esto es texto y no una imagen '.repeat(100)),
  });
});

Cuando('registro la transferencia', async ({ page }) => {
  await page.locator('#btn-registrar-transferencia').click();
});

Cuando('abro la lista de transferencias', async ({ page }) => {
  await page.goto('/transferencias');
  await expect(page.getByRole('heading', { name: 'Transferencias' })).toBeVisible();
});

Cuando('abro el filtro de rechazadas', async ({ page }) => {
  await page.locator('#filtro-RECHAZADO').click();
});

Cuando('confirmo la primera transferencia pendiente', async ({ page }) => {
  await page.locator('.btn-confirmar').first().click();
});

Cuando('rechazo la primera transferencia pendiente con el motivo {string}', async ({ page }, motivo) => {
  await page.locator('.btn-rechazar').first().click();
  await page.locator('#txt-motivo-rechazo').fill(motivo);
  await page.locator('#btn-confirmar-rechazo').click();
});

Entonces('en la lista hay una transferencia {string} por el número {string}', async ({ page }, estado, numero) => {
  const fila = page.locator('tbody tr', { hasText: numero });
  await expect(fila).toContainText(estado);
});

Entonces('el comprobante muestra el voucher adjunto', async ({ page }) => {
  await expect(page.locator('#voucher-adjunto img')).toBeVisible();
});

Entonces('el botón de registrar la transferencia está deshabilitado', async ({ page }) => {
  await expect(page.locator('#btn-registrar-transferencia')).toBeDisabled();
});

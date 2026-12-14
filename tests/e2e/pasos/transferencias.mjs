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

Entonces('el comprobante muestra el voucher adjunto', async ({ page }) => {
  await expect(page.locator('#voucher-adjunto img')).toBeVisible();
});

Entonces('el botón de registrar la transferencia está deshabilitado', async ({ page }) => {
  await expect(page.locator('#btn-registrar-transferencia')).toBeDisabled();
});

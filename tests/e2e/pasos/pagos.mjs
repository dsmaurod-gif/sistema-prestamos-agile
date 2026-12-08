import { expect } from '@playwright/test';
import { Cuando, Entonces } from './comunes.mjs';

Cuando('abro el detalle del préstamo del cliente {string}', async ({ page }, dni) => {
  await page.goto('/clientes');
  await page.locator('#input-busqueda-cliente').fill(dni);
  await page.locator('#btn-buscar-cliente').click();
  await page.getByRole('link', { name: 'Ver detalle y registrar pago' }).first().click();
  await expect(page.getByRole('heading', { name: 'Registrar pago' })).toBeVisible();
});

Cuando('elijo la operación {string}', async ({ page }, texto) => {
  await page.getByLabel(new RegExp(texto)).check();
});

Cuando('ingreso el monto {string}', async ({ page }, monto) => {
  await page.locator('#inp-monto-pago').fill(monto);
});

Cuando('elijo el medio de pago {string}', async ({ page }, medio) => {
  await page.locator('#sel-medio-pago').selectOption({ label: medio });
});

Cuando('registro el pago', async ({ page }) => {
  await page.getByRole('button', { name: 'Registrar pago' }).click();
});

Entonces('el botón {string} está deshabilitado', async ({ page }, texto) => {
  await expect(page.getByRole('button', { name: texto })).toBeDisabled();
});

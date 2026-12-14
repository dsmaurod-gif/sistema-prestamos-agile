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

Entonces('veo la ventana de confirmación del pago con el medio {string}', async ({ page }, medio) => {
  const ventana = page.getByRole('alertdialog');
  await expect(ventana.getByRole('heading', { name: 'Pago registrado' })).toBeVisible();
  await expect(ventana).toContainText(`Medio de pago: ${medio}`);
});

Cuando('abro el comprobante del pago', async ({ page }) => {
  await page.getByRole('alertdialog').getByRole('button', { name: 'Ver comprobante' }).click();
  await expect(page.getByRole('alertdialog')).toBeHidden();
  const ventana = page.getByRole('dialog', { name: 'Comprobante de pago' });
  await expect(ventana).toBeVisible();
  await expect(ventana.getByRole('button', { name: 'Descargar PDF' })).toBeVisible();
  await expect(ventana.getByRole('button', { name: 'Imprimir' })).toBeVisible();
});

Cuando('cierro el comprobante', async ({ page }) => {
  await page.locator('#btn-cerrar-comprobante').click();
  await expect(page.getByRole('dialog', { name: 'Comprobante de pago' })).toBeHidden();
});

Cuando('acepto la confirmación del pago', async ({ page }) => {
  await page.getByRole('button', { name: 'Aceptar' }).click();
  await expect(page.getByRole('alertdialog')).toBeHidden();
});

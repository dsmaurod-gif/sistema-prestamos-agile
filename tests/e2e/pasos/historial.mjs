import { expect } from '@playwright/test';
import { Cuando } from './comunes.mjs';

Cuando('filtro el historial por estado {string}', async ({ page }, estado) => {
  await page.getByRole('group', { name: 'Estado del préstamo' }).getByRole('button', { name: estado, exact: true }).click();
});

Cuando('abro del historial el préstamo de {string}', async ({ page }, texto) => {
  const fila = page.getByRole('row').filter({ hasText: texto });
  await fila.getByRole('button', { name: /Ver/ }).or(fila.getByRole('link', { name: /Ver/ })).first().click();
});

Cuando('filtro el historial por sede {string}', async ({ page }, sede) => {
  await expect(page.locator('#sel-filtro-sede option', { hasText: sede })).toHaveCount(1);
  await page.locator('#sel-filtro-sede').selectOption({ label: sede });
});

Cuando('filtro el historial con desembolso desde {string} hasta {string}', async ({ page }, desde, hasta) => {
  await page.locator('#sel-tipo-fecha').selectOption('DESEMBOLSO');
  await page.locator('#inp-desde').fill(desde);
  await page.locator('#inp-hasta').fill(hasta);
});

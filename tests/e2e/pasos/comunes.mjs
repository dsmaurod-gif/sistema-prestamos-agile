import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { CONTRASENA_DEMO, URL_API } from '../../../scripts/local/config.mjs';

export const { Given: Dado, When: Cuando, Then: Entonces } = createBdd();

Dado('que los datos de ejemplo están cargados con fecha del sistema {string}', async ({ request }, fecha) => {
  const r = await request.post(`${URL_API}/local/reiniciar`, { data: { fecha } });
  expect(r.ok()).toBeTruthy();
});

Dado('que abro la página de inicio de sesión', async ({ page }) => {
  await page.goto('/login');
});

Cuando('ingreso con {string} y la contraseña {string}', async ({ page }, email, clave) => {
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(clave);
  await page.getByRole('button', { name: 'Ingresar' }).click();
});

Dado('que inicié sesión como {string}', async ({ page }, email) => {
  await page.goto('/login');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(CONTRASENA_DEMO);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
});

Cuando('cierro la sesión', async ({ page }) => {
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
});

Entonces('estoy en la página de inicio de sesión', async ({ page }) => {
  await expect(page).toHaveURL(/\/login$/);
});

Entonces('veo el texto {string}', async ({ page }, texto) => {
  await expect(page.getByText(texto, { exact: false }).first()).toBeVisible();
});

Entonces('no veo el texto {string}', async ({ page }, texto) => {
  await expect(page.getByText(texto, { exact: false })).toHaveCount(0);
});

Cuando('voy a {string}', async ({ page }, ruta) => {
  await page.goto(ruta);
});

Cuando('pulso {string}', async ({ page }, texto) => {
  await page.getByRole('link', { name: texto }).or(page.getByRole('button', { name: texto })).first().click();
});

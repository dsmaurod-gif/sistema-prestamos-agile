import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { CONTRASENA_DEMO } from '../../../scripts/local/config.mjs';
import { reiniciar } from '../../destino.mjs';

export const { Given: Dado, When: Cuando, Then: Entonces } = createBdd();

Dado('que los datos de ejemplo están cargados con fecha del sistema {string}', async ({}, fecha) => {
  await reiniciar(fecha);
});

Dado('que abro la página de inicio de sesión', async ({ page }) => {
  await page.goto('/login');
});

Cuando('ingreso con {string} y la contraseña {string}', async ({ page }, email, clave) => {
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(clave);
  await page.getByRole('button', { name: 'Ingresar' }).click();
});

Dado('que inicié sesión como {string}', async ({ page }, email) => {
  await page.goto('/login');
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(CONTRASENA_DEMO);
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

/**
 * Registra un cliente por la pantalla. Las consultas a RENIEC/SUNAT se simulan (no hay Edge Functions en el entorno de prueba):
 * `reniec` = la consulta responde con los nombres; `caido` = el servicio no responde y se ingresan a mano con confirmación.
 */
export async function registrarCliente(page, dni, nombres, apellidos, { servicio = 'caido' } = {}) {
  await page.route('**/functions/v1/consultar-dni', (ruta) =>
    servicio === 'reniec'
      ? ruta.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ existe: true, nombres: nombres.toUpperCase(), apellidos: apellidos.toUpperCase() }) })
      : ruta.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Servicio de consulta de DNI no disponible' }) }),
  );
  await page.goto('/clientes');
  await page.getByRole('button', { name: '+ Registrar' }).click();
  await page.locator('#inp-dni').fill(dni);
  await page.locator('#btn-consultar-dni').click();
  if (servicio === 'caido') {
    await page.locator('#aviso-dni').waitFor();
    await page.locator('#inp-nombres').fill(nombres);
    await page.locator('#inp-apellidos').fill(apellidos);
    await page.locator('#chk-confirma-manual').check();
  } else {
    await page.locator('#aviso-verificado').waitFor();
  }
  await page.locator('#inp-caducidad').fill('2032-01-01');
  await page.locator('#inp-telefono').fill('987654321');
}

import { expect } from '@playwright/test';
import { Cuando, Entonces, registrarCliente } from './comunes.mjs';

Cuando('registro al cliente con DNI {string}, nombres {string} y apellidos {string}', async ({ page }, dni, nombres, apellidos) => {
  await registrarCliente(page, dni, nombres, apellidos);
  await page.getByRole('button', { name: 'Registrar cliente' }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]{36}$/);
});

Cuando('busco al cliente {string}', async ({ page }, texto) => {
  await page.goto('/clientes');
  await page.locator('#input-busqueda-cliente').fill(texto);
  await page.locator('#btn-buscar-cliente').click();
});

Cuando(
  'evalúo un préstamo de {string} a {string} meses con fecha de desembolso {string} para el DNI {string}',
  async ({ page }, monto, plazo, fecha, dni) => {
    await page.goto('/prestamos/nuevo');
    // La búsqueda sugiere coincidencias mientras se escribe
    await page.locator('#inp-buscar-cliente').fill(dni);
    await page.getByRole('button', { name: new RegExp(`DNI ${dni}`) }).click();
    await page.getByPlaceholder('0.00').fill(monto);
    await page.getByLabel('Plazo (meses)').fill(plazo);
    await page.locator('#inp-fecha-desembolso').fill(fecha);
    await page.getByRole('button', { name: 'Evaluar solicitud' }).click();
  },
);

// El menú lateral también tiene "Nuevo préstamo" (sin cliente): se usa el botón de la ficha
Cuando('pulso "Nuevo préstamo" en la ficha del cliente', async ({ page }) => {
  await page.locator('#btn-nuevo-prestamo').click();
});

Cuando('apruebo el préstamo con la conformidad del cliente', async ({ page }) => {
  await page.getByLabel(/El cliente está conforme/).check();
  await page.getByRole('button', { name: 'Aprobar préstamo' }).click();
});

Cuando('consulto el DNI {string} en RENIEC y registro al cliente {string} {string}', async ({ page }, dni, nombres, apellidos) => {
  await registrarCliente(page, dni, nombres, apellidos, { servicio: 'reniec' });
  await expect(page.locator('#inp-nombres')).toBeDisabled();
  await expect(page.locator('#inp-apellidos')).toBeDisabled();
  await expect(page.locator('#inp-nombres')).toHaveValue(nombres.toUpperCase());
  await page.getByRole('button', { name: 'Registrar cliente' }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]{36}$/);
});

Cuando('registro al cliente con DNI {string} y RUC {string} que SUNAT informa {string} y {string}', async ({ page }, dni, ruc, estado, condicion) => {
  await page.route('**/functions/v1/consultar-ruc', (ruta) =>
    ruta.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ existe: true, ruc, razon_social: 'COMERCIAL DEMO SAC', estado, condicion }) }),
  );
  await registrarCliente(page, dni, 'Rosa', 'Vega Luna', { servicio: 'reniec' });
  await page.locator('#modo-ruc').click();
  await page.locator('#inp-ruc').fill(ruc);
  await page.locator('#btn-consultar-ruc').click();
  await page.locator('#datos-ruc').waitFor();
});

Entonces('no puedo registrar al cliente', async ({ page }) => {
  await expect(page.locator('#aviso-ruc')).toContainText('ACTIVO y HABIDO');
  await expect(page.getByRole('button', { name: 'Registrar cliente' })).toBeDisabled();
});

Cuando('registro al cliente', async ({ page }) => {
  await page.getByRole('button', { name: 'Registrar cliente' }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]{36}$/);
});

import { expect } from '@playwright/test';
import { Cuando } from './comunes.mjs';

Cuando('registro al cliente con DNI {string}, nombres {string} y apellidos {string}', async ({ page }, dni, nombres, apellidos) => {
  await page.goto('/clientes');
  await page.getByRole('button', { name: '+ Registrar' }).click();
  await page.locator('#inp-dni').fill(dni);
  await page.locator('#inp-caducidad').fill('2032-01-01');
  await page.locator('#inp-nombres').fill(nombres);
  await page.locator('#inp-apellidos').fill(apellidos);
  await page.locator('#inp-telefono').fill('987654321');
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

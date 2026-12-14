import { expect } from '@playwright/test';
import { Cuando, Dado, Entonces, registrarCliente } from './comunes.mjs';

/** Fila de la tabla de préstamos de /inicio. El color del estado va en el atributo title del distintivo. */
const fila = (page, texto) => page.getByRole('row').filter({ hasText: texto });

Entonces('estoy en {string}', async ({ page }, ruta) => {
  await expect(page).toHaveURL((url) => url.pathname === ruta);
});

Entonces('en la tabla veo {string} con el color {string}', async ({ page }, texto, color) => {
  await expect(fila(page, texto).locator(`[title="${color}"]`)).toBeVisible();
});

Entonces('la tabla ya no muestra {string}', async ({ page }, texto) => {
  await expect(fila(page, texto)).toHaveCount(0);
});

Entonces('en la tabla veo {string} con el estado {string}', async ({ page }, texto, estado) => {
  await expect(fila(page, texto).getByText(estado, { exact: true })).toBeVisible();
});

Dado('que el cliente {string} tiene un préstamo desembolsado el {string}', async ({ page }, dni, fecha) => {
  await registrarCliente(page, dni, 'Prueba', 'Cartera Inicio');
  await page.getByRole('button', { name: 'Registrar cliente' }).click();
  await expect(page).toHaveURL(/\/clientes\/[0-9a-f-]{36}$/);
  await page.locator('#btn-nuevo-prestamo').click();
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
  await fila(page, texto).getByRole('button', { name: 'Cobrar' }).click();
  await expect(page.getByRole('heading', { name: 'Registrar pago' })).toBeVisible();
});

Cuando('elijo en el inicio la sede {string}', async ({ page }, sede) => {
  await page.locator('#sel-filtro-sede').selectOption({ label: sede });
});

Cuando('elijo en el inicio el estado {string}', async ({ page }, estado) => {
  await page.getByRole('group', { name: 'Estado del préstamo' }).getByRole('button', { name: estado }).click();
});

const MES = { Ene: 1, Feb: 2, Mar: 3, Abr: 4, May: 5, Jun: 6, Jul: 7, Ago: 8, Set: 9, Oct: 10, Nov: 11, Dic: 12 };

Cuando('abro el calendario de meses', async ({ page }) => {
  await page.locator('#btn-selector-mes').click();
  await expect(page.getByRole('dialog', { name: 'Elegir mes' })).toBeVisible();
});

Cuando('elijo el año {int} en el calendario', async ({ page }, anio) => {
  await page.locator('#btn-elegir-anio').click();
  await page.locator(`#anio-${anio}`).click();
});

Cuando('elijo el mes {string} en el calendario', async ({ page }, mes) => {
  await page.locator(`#mes-${MES[mes]}`).click();
  await expect(page.getByRole('dialog', { name: 'Elegir mes' })).toBeHidden();
});

Entonces('el mes {string} está deshabilitado en el calendario', async ({ page }, mes) => {
  await expect(page.locator(`#mes-${MES[mes]}`)).toBeDisabled();
});

Entonces('el año {int} no está disponible en el calendario', async ({ page }, anio) => {
  await page.locator('#btn-elegir-anio').click();
  await expect(page.locator(`#anio-${anio}`)).toHaveCount(0);
  await page.locator('#btn-elegir-anio').click();
});

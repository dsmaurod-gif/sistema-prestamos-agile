// Cálculo de cuotas (cronograma): suma de capital, saldo final, interés y fechas.
import { beforeAll, describe, expect, it } from 'vitest';
import { crearBase, n } from './bd.mjs';

let db;
beforeAll(async () => {
  db = await crearBase();
});

const cronograma = async (monto, plazo, fecha = '2026-06-15') =>
  (await db.query(`select * from fn_generar_cronograma($1, $2, $3::date)`, [monto, plazo, fecha])).rows;

describe('cronograma', () => {
  it('genera una cuota por mes de plazo, cada 30 días desde el desembolso', async () => {
    const filas = await cronograma(1200, 12);
    expect(filas).toHaveLength(12);
    expect(filas[0].fecha_vencimiento.toISOString().slice(0, 10)).toBe('2026-07-15');
    expect(filas[11].fecha_vencimiento.toISOString().slice(0, 10)).toBe('2027-06-10');
  });

  it.each([
    [1000, 1],
    [1000, 3],
    [3333.33, 7],
    [10000, 60],
    [0.01, 1],
    [50, 12],
  ])('el capital suma exactamente el monto y el saldo final es 0 (S/ %s a %s meses)', async (monto, plazo) => {
    const filas = await cronograma(monto, plazo);
    const capital = filas.reduce((s, f) => s + Math.round(Number(f.capital) * 100), 0) / 100;
    expect(capital).toBe(monto);
    expect(n(filas.at(-1).saldo)).toBe(0);
    for (const f of filas) {
      expect(Number(f.capital)).toBeGreaterThanOrEqual(0);
      expect(n(f.cuota)).toBe(n(Number(f.capital) + Number(f.interes)));
    }
  });

  it('cobra el interés mensual equivalente a la TEA del 30% sobre el saldo', async () => {
    const [primera] = await cronograma(1000, 2);
    const tem = Math.pow(1.3, 30 / 360) - 1;
    expect(n(primera.interes)).toBe(n(1000 * tem));
  });

  it('rechaza montos no positivos y plazos fuera de rango', async () => {
    await expect(cronograma(0, 12)).rejects.toThrow(/mayor a 0/);
    await expect(cronograma(1000, 0)).rejects.toThrow(/plazo/);
    await expect(cronograma(1000, 61)).rejects.toThrow(/plazo/);
  });
});

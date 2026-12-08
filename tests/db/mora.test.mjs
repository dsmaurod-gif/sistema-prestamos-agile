// Mora del 1% diario sobre cuotas vencidas (requisito 3.1).
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, n, nuevoCliente, uno } from './bd.mjs';

let db;
beforeEach(async () => {
  db = await crearBase({ fecha: '2026-01-01' });
});

const deuda = async (c) => uno(db, `select * from fn_deuda_cliente($1)`, [c]);

describe('mora diaria', () => {
  it('no hay mora el mismo día del vencimiento', async () => {
    const c = await nuevoCliente(db);
    await aprobar(db, c, 1000, 2); // 1.ª cuota vence 31/01
    await fijarFecha(db, '2026-01-31');
    expect(n((await deuda(c)).mora)).toBe(0);
  });

  it('desde el día siguiente al vencimiento cobra 1% diario de la cuota vencida', async () => {
    const c = await nuevoCliente(db);
    const p = await aprobar(db, c, 1000, 2);
    const { cuota } = await uno(db, `select cuota from cuotas where prestamo_id = $1 and numero = 1`, [p]);
    await fijarFecha(db, '2026-02-10'); // 10 días de atraso
    const d = await deuda(c);
    expect(d.dias_atraso).toBe(10);
    expect(n(d.mora)).toBe(n(Number(cuota) * 0.01 * 10));
    expect(n(d.total_a_regularizar)).toBe(n(Number(cuota) * 1.1));
  });

  it('la mora se acumula día a día de forma lineal (1% por día)', async () => {
    const c = await nuevoCliente(db);
    const p = await aprobar(db, c, 1000, 2);
    const { cuota } = await uno(db, `select cuota from cuotas where prestamo_id = $1 and numero = 1`, [p]);
    await fijarFecha(db, '2026-03-02'); // 30 días de atraso de la 1.ª cuota; la 2.ª vence ese día
    expect(n((await deuda(c)).mora)).toBe(n(Number(cuota) * 0.3));
  });
});

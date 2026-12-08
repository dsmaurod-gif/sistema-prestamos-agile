// Evaluación y aprobación de préstamos: tope de capital, bloqueo por mora y fecha de desembolso.
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, nuevoCliente, sesion, uno, valor } from './bd.mjs';

let db;
beforeEach(async () => {
  db = await crearBase({ fecha: '2026-06-15' });
});

const evaluar = async (c, monto, plazo) =>
  (await uno(db, `select fn_evaluar_prestamo($1, $2, $3) as r`, [c, monto, plazo])).r;

describe('evaluar y aprobar préstamo', () => {
  it('aprueba un préstamo dentro del tope y crea su cronograma en la sede del trabajador', async () => {
    const c = await nuevoCliente(db);
    const p = await aprobar(db, c, 5000, 12, 'Piura');
    const fila = await uno(db, `select p.estado, s.ciudad, p.fecha_desembolso::text f, (select count(*) from cuotas where prestamo_id = p.id)::int n
                                  from prestamos p join sedes s on s.id = p.sede_id where p.id = $1`, [p]);
    expect(fila).toEqual({ estado: 'VIGENTE', ciudad: 'Piura', f: '2026-06-15', n: 12 });
  });

  it('rechaza un monto que supera el disponible (tope S/ 10,000 de capital vigente)', async () => {
    const c = await nuevoCliente(db);
    await aprobar(db, c, 7000, 12);
    const r = await evaluar(c, 5000, 12);
    expect(r.aprobable).toBe(false);
    expect(Number(r.disponible)).toBe(3000);
  });

  it('rechaza a un cliente MOROSO aunque tenga cupo', async () => {
    const c = await nuevoCliente(db);
    await aprobar(db, c, 1000, 3);
    await fijarFecha(db, '2026-07-20');
    const r = await evaluar(c, 500, 3);
    expect(r.aprobable).toBe(false);
    expect(r.estado_cliente).toBe('MOROSO');
  });

  it('exige la conformidad del cliente', async () => {
    const c = await nuevoCliente(db);
    await sesion(db);
    await expect(db.query(`select fn_aprobar_prestamo($1, 1000, 3, false)`, [c])).rejects.toThrow(/conforme/);
  });

  it('permite registrar un préstamo con fecha de desembolso pasada', async () => {
    const c = await nuevoCliente(db);
    const p = await valor(db, `select fn_aprobar_prestamo($1, 1000, 3, true, date '2026-06-01')`, [c]);
    const fila = await uno(db, `select fecha_desembolso::text f,
                                       (select min(fecha_vencimiento)::text from cuotas where prestamo_id = $1) v1
                                  from prestamos where id = $1`, [p]);
    expect(fila).toEqual({ f: '2026-06-01', v1: '2026-07-01' });
  });

  it('no permite una fecha de desembolso futura', async () => {
    const c = await nuevoCliente(db);
    await expect(
      db.query(`select fn_aprobar_prestamo($1, 1000, 3, true, date '2026-06-16')`, [c]),
    ).rejects.toThrow(/futura/);
  });

  it('un préstamo con fecha pasada deja vencidas las cuotas cuyo plazo ya pasó', async () => {
    const c = await nuevoCliente(db);
    const p = await valor(db, `select fn_aprobar_prestamo($1, 900, 3, true, date '2026-04-01')`, [c]);
    const vencidas = await valor(db, `select count(*)::int from cuotas where prestamo_id = $1 and estado = 'VENCIDA'`, [p]);
    expect(vencidas).toBe(2); // vencían el 01/05 y el 31/05
    expect(await valor(db, `select estado from clientes where id = $1`, [c])).toBe('MOROSO');
  });

  it('las cuotas que ya vencieron al registrarlo cobran mora desde su vencimiento (decisión 08/12/2026)', async () => {
    const c = await nuevoCliente(db);
    const p = await valor(db, `select fn_aprobar_prestamo($1, 900, 3, true, date '2026-04-01')`, [c]);
    // Cuota 1 vence el 01/05: al 15/06 lleva 45 días de atraso -> 45% de su monto
    const c1 = await uno(db, `select cuota, mora, dias_atraso from fn_cuotas_prestamo($1) where numero = 1`, [p]);
    expect(c1.dias_atraso).toBe(45);
    expect(Number(c1.mora)).toBe(Math.round(Number(c1.cuota) * 0.45 * 100) / 100);
  });
});

// Estados de cuotas y clientes: VENCIDA, MOROSO, EXTRAJUDICIAL y regreso a AL_DIA.
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, nuevoCliente, pagar, uno, valor } from './bd.mjs';

let db;
beforeEach(async () => {
  db = await crearBase({ fecha: '2026-01-01' });
});

const estadoCliente = (id) => valor(db, `select estado from clientes where id = $1`, [id]);

describe('estados', () => {
  it('el día del vencimiento la cuota sigue pendiente y el cliente al día', async () => {
    const c = await nuevoCliente(db);
    await aprobar(db, c, 1000, 3); // 1.ª cuota vence el 31/01/2026
    await fijarFecha(db, '2026-01-31');
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await estadoCliente(c)).toBe('AL_DIA');
  });

  it('al día siguiente la cuota pasa a VENCIDA y el cliente a MOROSO', async () => {
    const c = await nuevoCliente(db);
    await aprobar(db, c, 1000, 3);
    await fijarFecha(db, '2026-02-01');
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await estadoCliente(c)).toBe('MOROSO');
    const cl = await uno(db, `select fecha_moroso::text from clientes where id = $1`, [c]);
    expect(cl.fecha_moroso).toBe('2026-02-01');
  });

  it('más de 365 días como moroso sin pagos lo pasa a EXTRAJUDICIAL', async () => {
    const c = await nuevoCliente(db);
    await aprobar(db, c, 1000, 3);
    await fijarFecha(db, '2026-02-01');
    await db.query(`select fn_actualizar_estados(null)`);
    await fijarFecha(db, '2027-02-02');
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await estadoCliente(c)).toBe('EXTRAJUDICIAL');
  });

  it('un moroso que ya no tiene cuotas vencidas vuelve a AL_DIA', async () => {
    const c = await nuevoCliente(db);
    const p = await aprobar(db, c, 1000, 3);
    await fijarFecha(db, '2026-02-05');
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await estadoCliente(c)).toBe('MOROSO');
    // Se regulariza la cuota vencida (equivale a un pago completo)
    await db.query(`update cuotas set estado = 'PAGADA', fecha_pago = '2026-02-05' where prestamo_id = $1 and numero = 1`, [p]);
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await estadoCliente(c)).toBe('AL_DIA');
  });

  it('al retroceder la fecha simulada, la cuota sin movimientos vuelve a PENDIENTE y el cliente a AL_DIA', async () => {
    const c = await nuevoCliente(db);
    const p = await aprobar(db, c, 1000, 3); // 1.ª cuota vence el 31/01/2026
    await fijarFecha(db, '2026-02-10');
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await estadoCliente(c)).toBe('MOROSO');
    await fijarFecha(db, '2026-01-20'); // modo demostración: volver a una fecha anterior al vencimiento
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await valor(db, `select estado from cuotas where prestamo_id = $1 and numero = 1`, [p])).toBe('PENDIENTE');
    expect(await estadoCliente(c)).toBe('AL_DIA');
    expect(await valor(db, `select fecha_moroso is null from clientes where id = $1`, [c])).toBe(true);
  });

  it('al retroceder la fecha, una cuota con un abono ya registrado sigue VENCIDA (el pago no se deshace)', async () => {
    const c = await nuevoCliente(db);
    const p = await aprobar(db, c, 1000, 3);
    await fijarFecha(db, '2026-02-10');
    await pagar(db, p, 50);
    await fijarFecha(db, '2026-01-20');
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await valor(db, `select estado from cuotas where prestamo_id = $1 and numero = 1`, [p])).toBe('VENCIDA');
  });

  it('un préstamo con todas sus cuotas pagadas pasa a CANCELADO', async () => {
    const c = await nuevoCliente(db);
    const p = await aprobar(db, c, 1000, 2);
    await db.query(`update cuotas set estado = 'PAGADA', fecha_pago = '2026-01-01' where prestamo_id = $1`, [p]);
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await valor(db, `select estado from prestamos where id = $1`, [p])).toBe('CANCELADO');
  });
});

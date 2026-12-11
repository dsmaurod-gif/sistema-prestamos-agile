// Registro de pagos (requisito 4) y mora con congelamiento y reactivación (requisito 3).
// Préstamo base: S/ 1,000 a 2 meses desembolsado el 01/01/2026 -> cuota 1 vence 31/01, cuota 2 vence 02/03.
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, cuotas, fijarFecha, n, nuevoCliente, pagar, uno, valor } from './bd.mjs';

let db, cliente, prestamo, cuota1, cuota2;
beforeEach(async () => {
  db = await crearBase({ fecha: '2026-01-01' });
  cliente = await nuevoCliente(db);
  prestamo = await aprobar(db, cliente, 1000, 2);
  [cuota1, cuota2] = (await db.query(`select * from cuotas where prestamo_id = $1 order by numero`, [prestamo])).rows;
});

const pago = (id) => uno(db, `select * from pagos where id = $1`, [id]);
const estadoCliente = () => valor(db, `select estado from clientes where id = $1`, [cliente]);
const estadoPrestamo = () => valor(db, `select estado from prestamos where id = $1`, [prestamo]);

describe('validaciones del pago', () => {
  it('exige monto mayor a cero, como máximo 2 decimales y un medio válido', async () => {
    await expect(pagar(db, prestamo, 0)).rejects.toThrow(/mayor a 0/);
    await expect(pagar(db, prestamo, -5)).rejects.toThrow(/mayor a 0/);
    await expect(pagar(db, prestamo, 1.005)).rejects.toThrow(/2 decimales/);
    await expect(pagar(db, prestamo, 10, 'TARJETA')).rejects.toThrow(/medio de pago/i);
  });

  it('acepta montos pequeños (S/ 0.01)', async () => {
    const id = await pagar(db, prestamo, 0.01, 'YAPE');
    expect(n((await pago(id)).monto)).toBe(0.01);
  });

  it('no permite pagar más que el total pendiente del préstamo', async () => {
    const total = Number(cuota1.cuota) + Number(cuota2.cuota);
    await expect(pagar(db, prestamo, n(total + 0.01))).rejects.toThrow(/supera el total pendiente/);
  });

  it('registra trabajador, sede, fecha operativa, medio y desglose', async () => {
    await fijarFecha(db, '2026-01-20');
    const id = await pagar(db, prestamo, 100, 'TRANSFERENCIA', 'Piura');
    const p = await uno(
      db,
      `select pg.*, s.ciudad, t.nombre, pg.fecha::text f from pagos pg join sedes s on s.id = pg.sede_id
         join trabajadores t on t.id = pg.trabajador_id where pg.id = $1`,
      [id],
    );
    expect(p.ciudad).toBe('Piura');
    expect(p.nombre).toBe('Asesor Piura');
    expect(p.f).toBe('2026-01-20');
    expect(p.medio).toBe('TRANSFERENCIA');
    expect(n(Number(p.capital) + Number(p.interes) + Number(p.mora))).toBe(100);
    expect(p.numero).toBeGreaterThan(0);
  });
});

describe('pago total y prelación', () => {
  it('pagar la cuota del mes la deja PAGADA, sin mora, como PAGO_TOTAL', async () => {
    await fijarFecha(db, '2026-01-25');
    const id = await pagar(db, prestamo, Number(cuota1.cuota));
    const p = await pago(id);
    expect(p.tipo).toBe('PAGO_TOTAL');
    expect(n(p.mora)).toBe(0);
    expect(n(p.interes)).toBe(n(cuota1.interes));
    expect(n(p.capital)).toBe(n(cuota1.capital));
    const [c1, c2] = await cuotas(db, prestamo);
    expect(c1.estado).toBe('PAGADA');
    expect(c2.estado).toBe('PENDIENTE');
    expect(n(p.saldo_pendiente)).toBe(n(cuota2.cuota));
  });

  it('pagar una cuota vencida con su mora la regulariza y el cliente vuelve a AL_DIA', async () => {
    await fijarFecha(db, '2026-02-10'); // 10 días de atraso
    await db.query(`select fn_actualizar_estados(null)`);
    const [c1] = await cuotas(db, prestamo);
    expect(n(c1.mora_pendiente)).toBe(n(Number(cuota1.cuota) * 0.1));
    expect(await estadoCliente()).toBe('MOROSO');
    const id = await pagar(db, prestamo, Number(c1.total_pendiente));
    const p = await pago(id);
    expect(p.tipo).toBe('PAGO_TOTAL');
    expect(n(p.mora)).toBe(n(Number(cuota1.cuota) * 0.1));
    expect((await cuotas(db, prestamo))[0].estado).toBe('PAGADA');
    expect(await estadoCliente()).toBe('AL_DIA');
  });

  it('aplica el pago a la deuda más antigua primero (mora, interés y luego capital)', async () => {
    await fijarFecha(db, '2026-03-05'); // cuota 1 con 33 días de atraso, cuota 2 con 3
    const [c1, c2] = await cuotas(db, prestamo);
    const id = await pagar(db, prestamo, n(Number(c1.total_pendiente) + 1));
    const p = await pago(id);
    const detalle = p.cuotas;
    expect(detalle.map((d) => d.numero)).toEqual([1, 2]);
    expect(n(detalle[1].mora)).toBe(1); // el sol extra va primero a la mora de la cuota 2
    expect(n(detalle[1].interes) + n(detalle[1].capital)).toBe(0);
    const [d1, d2] = await cuotas(db, prestamo);
    expect(d1.estado).toBe('PAGADA');
    expect(n(d2.mora_pendiente)).toBe(n(Number(c2.mora_pendiente) - 1));
  });

  it('cancelar todo el préstamo lo deja CANCELADO con saldo pendiente 0', async () => {
    await fijarFecha(db, '2026-01-15');
    const total = n(Number(cuota1.cuota) + Number(cuota2.cuota));
    const id = await pagar(db, prestamo, total);
    expect(n((await pago(id)).saldo_pendiente)).toBe(0);
    expect(await estadoPrestamo()).toBe('CANCELADO');
  });
});

describe('amortización parcial y congelamiento de mora', () => {
  it('un abono parcial de deuda atrasada es AMORTIZACION y el cliente sigue MOROSO', async () => {
    await fijarFecha(db, '2026-02-10');
    const id = await pagar(db, prestamo, 200);
    expect((await pago(id)).tipo).toBe('AMORTIZACION');
    expect(await estadoCliente()).toBe('MOROSO');
    expect((await cuotas(db, prestamo))[0].estado).toBe('VENCIDA');
  });

  it('congela la mora desde el abono hasta fin de mes y la reactiva el día 1 sobre el saldo restante', async () => {
    await fijarFecha(db, '2026-02-10'); // 10 días de atraso: mora = 10% de la cuota
    const moraAlAbono = n(Number(cuota1.cuota) * 0.1);
    await pagar(db, prestamo, 200); // cubre la mora y parte de interés/capital
    const saldoRestante = n(Number(cuota1.cuota) - (200 - moraAlAbono));

    let [c1] = await cuotas(db, prestamo);
    expect(n(c1.saldo_cuota)).toBe(saldoRestante);
    expect(n(c1.mora_pendiente)).toBe(0);

    await fijarFecha(db, '2026-02-28'); // mismo mes: sin mora nueva
    [c1] = await cuotas(db, prestamo);
    expect(n(c1.mora_pendiente)).toBe(0);

    await fijarFecha(db, '2026-03-01'); // nuevo mes: 1 día de mora sobre el saldo restante
    [c1] = await cuotas(db, prestamo);
    expect(n(c1.mora_pendiente)).toBe(n(saldoRestante * 0.01));

    await fijarFecha(db, '2026-03-05');
    [c1] = await cuotas(db, prestamo);
    expect(n(c1.mora_pendiente)).toBe(n(saldoRestante * 0.05));
  });

  it('la mora no pagada en el abono se conserva congelada (no crece) durante el mes', async () => {
    await fijarFecha(db, '2026-02-10');
    const mora = n(Number(cuota1.cuota) * 0.1);
    await pagar(db, prestamo, 20); // menos que la mora
    await fijarFecha(db, '2026-02-25');
    const [c1] = await cuotas(db, prestamo);
    expect(n(c1.mora_pendiente)).toBe(n(mora - 20));
    expect(n(c1.saldo_cuota)).toBe(n(cuota1.cuota));
  });

  it('sin abonos la mora sigue corriendo todo el mes', async () => {
    await fijarFecha(db, '2026-02-25');
    const [c1] = await cuotas(db, prestamo);
    expect(n(c1.mora_pendiente)).toBe(n(Number(cuota1.cuota) * 0.25));
  });

  it('un abono parcial también reinicia el plazo de 365 días para pasar a EXTRAJUDICIAL', async () => {
    await fijarFecha(db, '2026-02-01');
    await db.query(`select fn_actualizar_estados(null)`);
    await fijarFecha(db, '2026-12-01');
    await pagar(db, prestamo, 5);
    await fijarFecha(db, '2027-02-10'); // más de 365 días desde que es moroso, pero menos desde el abono
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await estadoCliente()).toBe('MOROSO');
  });
});

describe('cliente judicial', () => {
  it('un cliente EXTRAJUDICIAL no puede registrar pagos', async () => {
    await db.query(`update clientes set estado = 'EXTRAJUDICIAL' where id = $1`, [cliente]);
    await expect(pagar(db, prestamo, 10)).rejects.toThrow(/judicial/i);
    expect(await valor(db, `select count(*) from pagos where prestamo_id = $1`, [prestamo])).toBe(0);
  });

  it('el cliente que pasa a EXTRAJUDICIAL por el año de mora ya no puede pagar', async () => {
    await fijarFecha(db, '2026-02-01');
    await db.query(`select fn_actualizar_estados(null)`);
    await fijarFecha(db, '2027-02-02'); // más de 365 días como moroso sin pagos
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await estadoCliente()).toBe('EXTRAJUDICIAL');
    await expect(pagar(db, prestamo, 10)).rejects.toThrow(/judicial/i);
  });

  it('un cliente moroso (aún no judicial) sí puede pagar', async () => {
    await fijarFecha(db, '2026-02-01');
    await pagar(db, prestamo, 10);
    expect(await estadoCliente()).toBe('MOROSO');
  });
});

describe('comprobante', () => {
  it('trae los datos exigidos por el requisito 4.2', async () => {
    await fijarFecha(db, '2026-02-10');
    const id = await pagar(db, prestamo, 200, 'YAPE');
    const c = await valor(db, `select fn_comprobante($1)`, [id]);
    expect(c).toMatchObject({
      tipo: 'AMORTIZACION',
      medio: 'YAPE',
      fecha: '2026-02-10',
      sede: 'Sede Trujillo',
      trabajador: 'Asesor Trujillo',
      cliente: { nombres: 'PRUEBA', apellidos: 'CLIENTE TEST' },
      prestamo: { id: prestamo },
      cancelado: false,
    });
    expect(c.numero).toBeGreaterThan(0);
    expect(c.registrado_en).toBeTruthy();
    expect(c.cliente.dni).toMatch(/^\d{8}$/);
    expect(c.cuotas[0].numero).toBe(1);
    expect(n(c.monto)).toBe(200);
    expect(n(c.capital) + n(c.interes) + n(c.mora)).toBe(200);
    expect(Number(c.saldo_pendiente)).toBeGreaterThan(0);
  });
});

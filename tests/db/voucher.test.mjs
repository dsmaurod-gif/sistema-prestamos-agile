// Pago por Yape o transferencia con la fecha de su voucher (sql/16_pago_con_voucher.sql): el caso del domingo.
// Préstamo base: S/ 1,000 a 2 meses desembolsado el 01/01/2026 -> cuota 1 vence 31/01, cuota 2 vence 02/03.
// La cuota vence "el domingo" (31/01), el cliente transfiere ese día y el trabajador lo registra al día siguiente.
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, n, nuevoCliente, pagar, SCRIPTS, sesion, uno, valor } from './bd.mjs';

let db, cliente, prestamo, cuota1;
beforeEach(async () => {
  db = await crearBase({ scripts: [...SCRIPTS, '16_pago_con_voucher.sql'], fecha: '2026-01-01' });
  cliente = await nuevoCliente(db);
  prestamo = await aprobar(db, cliente, 1000, 2);
  [cuota1] = (await db.query(`select * from cuotas where prestamo_id = $1 order by numero`, [prestamo])).rows;
  await fijarFecha(db, '2026-02-01'); // el lunes: la cuota que vencía el 31/01 ya figura vencida
  await sesion(db);
});

const conVoucher = (monto, medio, fecha, referencia, p = prestamo) =>
  valor(db, `select fn_registrar_pago($1, $2, $3, $4, $5)`, [p, monto, medio, fecha, referencia]);
const pago = (id) => uno(db, `select * from pagos where id = $1`, [id]);
const estadoCliente = () => valor(db, `select estado from clientes where id = $1`, [cliente]);

describe('el caso del domingo: pagó el día del vencimiento y lo registra al día siguiente', () => {
  it('el lunes la cuota figura vencida y el cliente moroso, con 1 día de mora', async () => {
    await db.query(`select fn_actualizar_estados(null)`);
    expect(await estadoCliente()).toBe('MOROSO');
    const x = await uno(db, `select * from fn_cuotas_prestamo($1) where numero = 1`, [prestamo]);
    expect(x.estado).toBe('VENCIDA');
    expect(n(x.mora)).toBe(n(Number(cuota1.cuota) * 0.01));
  });

  it('con la fecha del voucher no hay mora: la cuota queda pagada a tiempo y el cliente al día', async () => {
    const id = await conVoucher(cuota1.cuota, 'TRANSFERENCIA', '2026-01-31', 'OP-123456');
    const p = await pago(id);
    expect(p.tipo).toBe('PAGO_TOTAL');
    expect(n(p.mora)).toBe(0);
    expect(n(p.monto)).toBe(n(cuota1.cuota));
    expect(p.referencia).toBe('OP-123456');
    expect(String(p.fecha.toISOString?.() ?? p.fecha)).toContain('2026-01-31');
    const c = await uno(db, `select estado, fecha_pago, mora_acumulada from cuotas where id = $1`, [cuota1.id]);
    expect(c.estado).toBe('PAGADA');
    expect(String(c.fecha_pago.toISOString?.() ?? c.fecha_pago)).toContain('2026-01-31');
    expect(n(c.mora_acumulada)).toBe(0);
    expect(await estadoCliente()).toBe('AL_DIA');
  });

  it('sin voucher, el mismo monto el lunes ya no alcanza: queda la mora de 1 día', async () => {
    const id = await pagar(db, prestamo, Number(cuota1.cuota), 'TRANSFERENCIA');
    const p = await pago(id);
    expect(n(p.mora)).toBe(n(Number(cuota1.cuota) * 0.01));
    expect(p.referencia).toBeNull();
  });

  it('el voucher de un día después del vencimiento solo cobra mora hasta esa fecha, no hasta hoy', async () => {
    await fijarFecha(db, '2026-02-05');
    const mora1dia = n(Number(cuota1.cuota) * 0.01);
    const id = await conVoucher(n(Number(cuota1.cuota) + mora1dia), 'YAPE', '2026-02-01', 'YAPE-998877');
    const p = await pago(id);
    expect(p.tipo).toBe('PAGO_TOTAL');
    expect(n(p.mora)).toBe(mora1dia);
    expect(await estadoCliente()).toBe('AL_DIA');
  });

  it('una amortización con voucher del día del vencimiento no congela la mora y el resto sigue corriendo', async () => {
    const id = await conVoucher(100, 'TRANSFERENCIA', '2026-01-31', 'OP-777777');
    expect((await pago(id)).tipo).toBe('AMORTIZACION');
    const c = await uno(db, `select mora_congelada_hasta, estado from cuotas where id = $1`, [cuota1.id]);
    expect(c.mora_congelada_hasta).toBeNull();
    expect(c.estado).toBe('VENCIDA');
  });

  it('el comprobante muestra el N.° de operación y la fecha del voucher', async () => {
    const id = await conVoucher(cuota1.cuota, 'TRANSFERENCIA', '2026-01-31', 'OP-123456');
    const c = await valor(db, `select fn_comprobante($1)`, [id]);
    expect(c.referencia).toBe('OP-123456');
    expect(c.fecha).toBe('2026-01-31');
    expect(c.registrado_en).toBeTruthy(); // cu�ndo se registr� de verdad (distinto de la fecha del voucher)
  });
});

describe('reglas de la fecha del voucher', () => {
  it('solo Yape o transferencia: en efectivo no se puede registrar con otra fecha', async () => {
    await expect(conVoucher(100, 'EFECTIVO', '2026-01-31', 'OP-123456')).rejects.toThrow(/Yape o transferencia/);
  });

  it('no admite fechas futuras ni vouchers de más de 7 días', async () => {
    await expect(conVoucher(100, 'YAPE', '2026-02-02', 'OP-123456')).rejects.toThrow(/futura/);
    await fijarFecha(db, '2026-02-10');
    await expect(conVoucher(100, 'YAPE', '2026-01-31', 'OP-123456')).rejects.toThrow(/más de 7 días/);
    await db.query(`update parametros set valor = '15' where clave = 'dias_max_voucher'`);
    expect(await conVoucher(100, 'YAPE', '2026-01-31', 'OP-123456')).toBeTruthy();
  });

  it('exige el número de operación y que sea razonable', async () => {
    await expect(conVoucher(100, 'TRANSFERENCIA', '2026-01-31', null)).rejects.toThrow(/número de operación/);
    await expect(conVoucher(100, 'TRANSFERENCIA', '2026-01-31', '  ')).rejects.toThrow(/número de operación/);
    await expect(conVoucher(100, 'TRANSFERENCIA', '2026-01-31', '12')).rejects.toThrow(/entre 4 y 40/);
  });

  it('un voucher no se cobra dos veces (mismo medio y mismo N.° de operación)', async () => {
    await conVoucher(100, 'TRANSFERENCIA', '2026-01-31', 'OP-123456');
    await expect(conVoucher(50, 'TRANSFERENCIA', '2026-01-31', 'op-123456')).rejects.toThrow(/unique|duplicate/i);
    expect(await conVoucher(50, 'YAPE', '2026-01-31', 'OP-123456')).toBeTruthy();
  });

  it('no puede ser anterior al desembolso ni al último pago del préstamo', async () => {
    await db.query(`update parametros set valor = '60' where clave = 'dias_max_voucher'`);
    await expect(conVoucher(100, 'TRANSFERENCIA', '2025-12-31', 'OP-123456')).rejects.toThrow(/anterior al desembolso/);
    await conVoucher(100, 'TRANSFERENCIA', '2026-01-31', 'OP-123456');
    await expect(conVoucher(50, 'TRANSFERENCIA', '2026-01-20', 'OP-654321')).rejects.toThrow(/anterior al último pago/);
  });

  it('el monto no puede superar lo que se debía a la fecha del voucher', async () => {
    const total = Number(cuota1.cuota) + Number((await db.query(`select cuota from cuotas where prestamo_id = $1 and numero = 2`, [prestamo])).rows[0].cuota);
    await expect(conVoucher(n(total + 0.01), 'TRANSFERENCIA', '2026-01-31', 'OP-123456')).rejects.toThrow(/supera el total pendiente/);
  });

  it('un pago normal (sin fecha de voucher) se comporta igual que antes', async () => {
    const id = await valor(db, `select fn_registrar_pago($1, $2, 'EFECTIVO')`, [prestamo, 50]);
    expect(String((await pago(id)).fecha.toISOString?.() ?? (await pago(id)).fecha)).toContain('2026-02-01');
  });
});

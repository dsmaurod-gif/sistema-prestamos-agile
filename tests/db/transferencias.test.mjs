// Transferencia con voucher (sql/18 a 20): se registra como PAGO al instante, con voucher obligatorio y la fecha del voucher.
// No hay estado pendiente ni bandeja de confirmación. Préstamo base: S/ 1,000 a 2 meses desembolsado el 01/01/2026 ->
// cuota 1 vence el 31/01. Hoy simulado: 01/02 (la cuota ya figura vencida). Con la IA apagada (por defecto) se registra sin verificar;
// la verificación con IA se prueba en lectura-ia.test.mjs.
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, n, nuevoCliente, SCRIPTS, sesion, uno, valor } from './bd.mjs';

const jpg = (relleno = 'a') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1500, relleno), Buffer.from([0xff, 0xd9])]).toString('base64');
const png = () =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(1500, 7), Buffer.from('IEND'), Buffer.alloc(4)]).toString('base64');
const pdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1500, 32), Buffer.from('\n%%EOF\n')]).toString('base64');

let db, cliente, prestamo, cuota1;
beforeEach(async () => {
  db = await crearBase({
    scripts: [...SCRIPTS, '16_pago_con_voucher.sql', '18_transferencias.sql', '19_lectura_ia_voucher.sql', '20_transferencia_directa.sql'],
    fecha: '2026-01-01',
  });
  cliente = await nuevoCliente(db);
  prestamo = await aprobar(db, cliente, 1000, 2);
  [cuota1] = (await db.query(`select * from cuotas where prestamo_id = $1 order by numero`, [prestamo])).rows;
  await fijarFecha(db, '2026-02-01');
  await sesion(db);
});

/** Devuelve el id del PAGO (la transferencia ya no es un paso previo). */
const registrar = (o = {}) =>
  valor(db, `select fn_registrar_pago_transferencia($1,$2,$3,$4,$5,$6)`, [
    o.prestamo ?? prestamo, o.monto ?? cuota1.cuota, o.fecha ?? '2026-01-31', o.ref ?? '48291736', o.canal ?? 'APP_BANCO', 'archivo' in o ? o.archivo : jpg(),
  ]);
const pago = (id) => uno(db, `select * from pagos where id = $1`, [id]);
const transferencia = (pagoId) => uno(db, `select * from transferencias where pago_id = $1`, [pagoId]);

describe('registrar el pago por transferencia', () => {
  it('queda REGISTRADO al instante, con la fecha del voucher (sin mora) y su voucher guardado', async () => {
    const id = await registrar();
    const p = await pago(id);
    expect(p.medio).toBe('TRANSFERENCIA');
    expect(p.referencia).toBe('48291736');
    expect(n(p.mora)).toBe(0); // pagó el 31/01, el día del vencimiento
    expect(String(p.fecha.toISOString?.() ?? p.fecha)).toContain('2026-01-31');
    const t = await transferencia(id);
    expect(t.estado).toBe('REALIZADO');
    expect(t.voucher_mime).toBe('image/jpeg');
    expect(t.ia_veredicto).toBeNull(); // IA apagada: sin verificar
    expect(await valor(db, `select estado from clientes where id = $1`, [cliente])).toBe('AL_DIA');
    const c = await uno(db, `select estado from fn_cuotas_prestamo($1) where numero = 1`, [prestamo]);
    expect(c.estado).toBe('PAGADA');
  });

  it('acepta JPG, PNG y PDF y detecta el tipo por el contenido', async () => {
    expect((await transferencia(await registrar({ ref: 'A-1001', archivo: png(), monto: 100 }))).voucher_mime).toBe('image/png');
    expect((await transferencia(await registrar({ ref: 'A-1002', archivo: pdf(), monto: 100 }))).voucher_mime).toBe('application/pdf');
  });

  it('sugiere el canal por el N.° de operación: pocos dígitos = agente, más = app', async () => {
    expect(await valor(db, `select fn_detectar_canal('483921')`)).toBe('AGENTE');
    expect(await valor(db, `select fn_detectar_canal('4839211')`)).toBe('AGENTE');
    expect(await valor(db, `select fn_detectar_canal('48392115')`)).toBe('APP_BANCO');
    expect(await valor(db, `select fn_detectar_canal('OP-48392115')`)).toBe('OTRO');
    expect((await transferencia(await registrar({ ref: '482917', canal: 'APP_BANCO', monto: 100 }))).canal_sugerido).toBe('AGENTE');
  });

  it('el voucher es obligatorio y se valida el archivo', async () => {
    await expect(registrar({ archivo: null })).rejects.toThrow(/obligatorio/);
    await expect(registrar({ archivo: Buffer.alloc(2000, 65).toString('base64') })).rejects.toThrow(/JPG o PNG, o un PDF/);
    await expect(registrar({ archivo: jpg().slice(0, 200) })).rejects.toThrow(/incompleta|dañada|pequeño/);
    const sinFin = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1500, 1)]).toString('base64');
    await expect(registrar({ archivo: sinFin })).rejects.toThrow(/incompleta o dañada/);
    await expect(registrar({ archivo: Buffer.alloc(3 * 1024 * 1024 + 10, 1).toString('base64') })).rejects.toThrow(/pesa más/);
    expect(Number(await valor(db, `select count(*) from pagos`))).toBe(0);
  });

  it('rechaza N.° de operación repetido y voucher repetido: no se cobra dos veces', async () => {
    await registrar({ monto: 100 });
    await expect(registrar({ monto: 100, archivo: jpg('b') })).rejects.toThrow(/N\.° de operación/);
    await expect(registrar({ monto: 100, ref: '99887766' })).rejects.toThrow(/mismo voucher/);
    expect(Number(await valor(db, `select count(*) from pagos`))).toBe(1);
  });

  it('valida fecha, monto y canal', async () => {
    await expect(registrar({ fecha: '2026-02-02' })).rejects.toThrow(/futura/);
    await expect(registrar({ fecha: '2026-01-20' })).rejects.toThrow(/más de 7 días/);
    await expect(registrar({ monto: 99999 })).rejects.toThrow(/supera el total pendiente/);
    await expect(registrar({ ref: 'ab' })).rejects.toThrow(/entre 4 y 40/);
    await expect(registrar({ ref: 'ab cd ef' })).rejects.toThrow(/solo puede tener/);
    await expect(registrar({ canal: 'X' })).rejects.toThrow(/agente o por la app/);
    await expect(registrar({ fecha: '2025-12-30' })).rejects.toThrow(/anterior al desembolso|más de 7/);
    expect(Number(await valor(db, `select count(*) from pagos`))).toBe(0);
  });

  it('un trabajador no registra transferencias de otra sede', async () => {
    await sesion(db, 'Piura');
    await expect(registrar()).rejects.toThrow(/de su sede/);
  });

  it('un cliente en cobranza judicial no puede pagar', async () => {
    await db.query(`update clientes set estado = 'EXTRAJUDICIAL' where id = $1`, [cliente]);
    await expect(registrar()).rejects.toThrow(/cobranza judicial/);
  });
});

describe('sin atajos', () => {
  it('fn_registrar_pago no admite el medio TRANSFERENCIA sin voucher', async () => {
    await expect(valor(db, `select fn_registrar_pago($1,$2,'TRANSFERENCIA')`, [prestamo, cuota1.cuota])).rejects.toThrow(/se registran con su voucher/);
    await expect(valor(db, `select fn_registrar_pago($1,$2,'TRANSFERENCIA',$3,$4)`, [prestamo, cuota1.cuota, '2026-01-31', 'OP-777777'])).rejects.toThrow(
      /se registran con su voucher/,
    );
    expect(Number(await valor(db, `select count(*) from pagos`))).toBe(0);
  });

  it('el cobro con tarjeta (cobro_ok) y los demás medios siguen funcionando', async () => {
    await db.query(`select set_config('app.cobro_ok', 'on', false)`);
    expect(await valor(db, `select fn_registrar_pago($1,$2,'TRANSFERENCIA')`, [prestamo, 100])).toBeTruthy();
    await db.query(`select set_config('app.cobro_ok', 'off', false)`);
    expect(await valor(db, `select fn_registrar_pago($1,$2,'EFECTIVO')`, [prestamo, 50])).toBeTruthy();
  });

  it('ya no existen la bandeja ni la confirmación', async () => {
    for (const f of ['fn_confirmar_transferencia', 'fn_rechazar_transferencia', 'fn_listar_transferencias', 'fn_confirmar_automatica', 'fn_registrar_transferencia']) {
      expect(Number(await valor(db, `select count(*) from pg_proc where proname = $1`, [f])), f).toBe(0);
    }
  });
});

describe('comprobante y voucher', () => {
  it('el comprobante enlaza la transferencia y se puede pedir su voucher', async () => {
    const id = await registrar();
    const c = await valor(db, `select fn_comprobante($1)`, [id]);
    const t = await transferencia(id);
    expect(c.transferencia).toMatchObject({ id: t.id, canal: 'APP_BANCO', estado: 'REALIZADO' });
    expect(c.transferencia.verificado_ia).toBeFalsy();
    const v = await valor(db, `select fn_voucher_transferencia($1)`, [t.id]);
    expect(v.mime).toBe('image/jpeg');
    expect(Buffer.from(v.base64, 'base64').length).toBeGreaterThan(1000);
  });

  it('un trabajador no ve el voucher de otra sede', async () => {
    const id = await registrar();
    const t = await transferencia(id);
    await sesion(db, 'Piura');
    await expect(valor(db, `select fn_voucher_transferencia($1)`, [t.id])).rejects.toThrow(/otra sede/);
  });
});

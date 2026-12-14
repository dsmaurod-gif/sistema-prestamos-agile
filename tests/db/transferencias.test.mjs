// Transferencia con voucher obligatorio (sql/18_transferencias.sql): se registra PENDIENTE y recién al confirmarla
// pasa a REALIZADO y se registra el pago (con la fecha del voucher). Préstamo base: S/ 1,000 a 2 meses desembolsado el
// 01/01/2026 -> cuota 1 vence el 31/01. Hoy simulado: 01/02 (la cuota ya figura vencida).
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, n, nuevoCliente, SCRIPTS, sesion, uno, valor } from './bd.mjs';

const jpg = (relleno = 'a') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1500, relleno), Buffer.from([0xff, 0xd9])]).toString('base64');
const png = () =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(1500, 7), Buffer.from('IEND'), Buffer.alloc(4)]).toString('base64');
const pdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1500, 32), Buffer.from('\n%%EOF\n')]).toString('base64');

let db, cliente, prestamo, cuota1;
beforeEach(async () => {
  db = await crearBase({ scripts: [...SCRIPTS, '16_pago_con_voucher.sql', '18_transferencias.sql'], fecha: '2026-01-01' });
  cliente = await nuevoCliente(db);
  prestamo = await aprobar(db, cliente, 1000, 2);
  [cuota1] = (await db.query(`select * from cuotas where prestamo_id = $1 order by numero`, [prestamo])).rows;
  await fijarFecha(db, '2026-02-01');
  await sesion(db);
});

const registrar = (o = {}) =>
  valor(db, `select fn_registrar_transferencia($1,$2,$3,$4,$5,$6)`, [
    o.prestamo ?? prestamo, o.monto ?? cuota1.cuota, o.fecha ?? '2026-01-31', o.ref ?? '48291736', o.canal ?? 'APP_BANCO', 'archivo' in o ? o.archivo : jpg(),
  ]);
const fila = (id) => uno(db, `select * from transferencias where id = $1`, [id]);

describe('registrar la transferencia', () => {
  it('queda PENDIENTE y no cambia la deuda: todavía no hay pago', async () => {
    const id = await registrar();
    const t = await fila(id);
    expect(t.estado).toBe('PENDIENTE');
    expect(t.voucher_mime).toBe('image/jpeg');
    expect(t.pago_id).toBeNull();
    expect(Number(await valor(db, `select count(*) from pagos`))).toBe(0);
    await db.query(`select fn_actualizar_estados(null)`);
    const c = await uno(db, `select estado from fn_cuotas_prestamo($1) where numero = 1`, [prestamo]);
    expect(c.estado).toBe('VENCIDA');
  });

  it('acepta JPG, PNG y PDF y detecta el tipo por el contenido', async () => {
    expect((await fila(await registrar({ ref: 'A-1001', archivo: png() }))).voucher_mime).toBe('image/png');
    expect((await fila(await registrar({ ref: 'A-1002', archivo: pdf(), monto: 100 }))).voucher_mime).toBe('application/pdf');
  });

  it('sugiere el canal por el N.° de operación: pocos dígitos = agente, más = app', async () => {
    expect(await valor(db, `select fn_detectar_canal('483921')`)).toBe('AGENTE');
    expect(await valor(db, `select fn_detectar_canal('4839211')`)).toBe('AGENTE');
    expect(await valor(db, `select fn_detectar_canal('48392115')`)).toBe('APP_BANCO');
    expect(await valor(db, `select fn_detectar_canal('OP-48392115')`)).toBe('OTRO');
    expect((await fila(await registrar({ ref: '482917', canal: 'APP_BANCO' }))).canal_sugerido).toBe('AGENTE');
  });

  it('el voucher es obligatorio y se valida el archivo', async () => {
    await expect(registrar({ archivo: null })).rejects.toThrow(/obligatorio/);
    await expect(registrar({ archivo: Buffer.alloc(2000, 65).toString('base64') })).rejects.toThrow(/JPG o PNG, o un PDF/);
    await expect(registrar({ archivo: jpg().slice(0, 200) })).rejects.toThrow(/incompleta|dañada|pequeño/);
    const sinFin = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1500, 1)]).toString('base64');
    await expect(registrar({ archivo: sinFin })).rejects.toThrow(/incompleta o dañada/);
    await expect(registrar({ archivo: Buffer.alloc(3 * 1024 * 1024 + 10, 1).toString('base64') })).rejects.toThrow(/pesa más/);
  });

  it('rechaza N.° de operación repetido y voucher repetido (si el anterior no fue rechazado)', async () => {
    await registrar();
    await expect(registrar({ archivo: jpg('b') })).rejects.toThrow(/N\.° de operación/);
    await expect(registrar({ ref: '99887766' })).rejects.toThrow(/mismo voucher/);
  });

  it('valida fecha, monto y canal', async () => {
    await expect(registrar({ fecha: '2026-02-02' })).rejects.toThrow(/futura/);
    await expect(registrar({ fecha: '2026-01-20' })).rejects.toThrow(/más de 7 días/);
    await expect(registrar({ monto: 99999 })).rejects.toThrow(/supera el total pendiente/);
    await expect(registrar({ ref: 'ab' })).rejects.toThrow(/entre 4 y 40/);
    await expect(registrar({ ref: 'ab cd ef' })).rejects.toThrow(/solo puede tener/);
    await expect(registrar({ canal: 'X' })).rejects.toThrow(/agente o por la app/);
    await expect(registrar({ fecha: '2025-12-30' })).rejects.toThrow(/anterior al desembolso|más de 7/);
  });

  it('un trabajador no registra transferencias de otra sede', async () => {
    await sesion(db, 'Piura');
    await expect(registrar()).rejects.toThrow(/de su sede/);
  });
});

describe('confirmar o rechazar', () => {
  it('el trabajador no puede confirmar; el asesor sí: queda REALIZADO y se registra el pago con la fecha del voucher', async () => {
    const id = await registrar();
    await expect(valor(db, `select fn_confirmar_transferencia($1)`, [id])).rejects.toThrow(/asesor o un administrador/);
    await sesion(db, 'Trujillo', 'ASESOR');
    const pagoId = await valor(db, `select fn_confirmar_transferencia($1)`, [id]);
    const t = await fila(id);
    expect(t.estado).toBe('REALIZADO');
    expect(t.pago_id).toBe(pagoId);
    const p = await uno(db, `select * from pagos where id = $1`, [pagoId]);
    expect(p.medio).toBe('TRANSFERENCIA');
    expect(p.referencia).toBe('48291736');
    expect(n(p.mora)).toBe(0); // pagó el 31/01, el día del vencimiento
    expect(String(p.fecha.toISOString?.() ?? p.fecha)).toContain('2026-01-31');
    expect(await valor(db, `select estado from clientes where id = $1`, [cliente])).toBe('AL_DIA');
  });

  it('el comprobante enlaza la transferencia y se puede pedir su voucher', async () => {
    const id = await registrar();
    await sesion(db, 'Trujillo', 'ASESOR');
    const pagoId = await valor(db, `select fn_confirmar_transferencia($1)`, [id]);
    const c = await valor(db, `select fn_comprobante($1)`, [pagoId]);
    expect(c.transferencia.id).toBe(id);
    expect(c.transferencia.canal).toBe('APP_BANCO');
    const v = await valor(db, `select fn_voucher_transferencia($1)`, [id]);
    expect(v.mime).toBe('image/jpeg');
    expect(Buffer.from(v.base64, 'base64').length).toBeGreaterThan(1000);
  });

  it('no se confirma dos veces', async () => {
    const id = await registrar();
    await sesion(db, 'Trujillo', 'ADMIN');
    await valor(db, `select fn_confirmar_transferencia($1)`, [id]);
    await expect(valor(db, `select fn_confirmar_transferencia($1)`, [id])).rejects.toThrow(/ya fue resuelta/);
    await expect(valor(db, `select fn_rechazar_transferencia($1, 'no coincide')`, [id])).rejects.toThrow(/ya fue resuelta/);
  });

  it('se confirma aunque pasen más de 7 días desde la fecha del voucher (los días se miden al registrar)', async () => {
    const id = await registrar();
    await fijarFecha(db, '2026-02-20');
    await sesion(db, 'Trujillo', 'ASESOR');
    const pagoId = await valor(db, `select fn_confirmar_transferencia($1)`, [id]);
    expect(n((await uno(db, `select mora from pagos where id = $1`, [pagoId])).mora)).toBe(0);
  });

  it('rechazar exige motivo, no crea pago y permite volver a registrar el mismo N.° y voucher', async () => {
    const id = await registrar();
    await sesion(db, 'Trujillo', 'ASESOR');
    await expect(valor(db, `select fn_rechazar_transferencia($1, 'no')`, [id])).rejects.toThrow(/motivo/);
    await db.query(`select fn_rechazar_transferencia($1, 'El abono no figura en el estado de cuenta')`, [id]);
    const t = await fila(id);
    expect(t.estado).toBe('RECHAZADO');
    expect(t.motivo_rechazo).toMatch(/estado de cuenta/);
    expect(Number(await valor(db, `select count(*) from pagos`))).toBe(0);
    await sesion(db);
    expect((await fila(await registrar())).estado).toBe('PENDIENTE');
  });
});

describe('lista', () => {
  it('muestra pendientes primero y un trabajador solo ve su sede', async () => {
    const a = await registrar();
    await sesion(db, 'Trujillo', 'ASESOR');
    await db.query(`select fn_rechazar_transferencia($1, 'datos incorrectos')`, [a]);
    await sesion(db);
    await registrar({ ref: '55443322', archivo: png() });
    const todas = (await db.query(`select estado from fn_listar_transferencias()`)).rows.map((r) => r.estado);
    expect(todas).toEqual(['PENDIENTE', 'RECHAZADO']);
    expect((await db.query(`select * from fn_listar_transferencias('PENDIENTE')`)).rows).toHaveLength(1);
    await sesion(db, 'Piura');
    expect((await db.query(`select * from fn_listar_transferencias()`)).rows).toHaveLength(0);
    await expect(valor(db, `select fn_voucher_transferencia($1)`, [a])).rejects.toThrow(/otra sede/);
  });
});

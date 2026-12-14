// Detalle del pago con Yape y registro automático del cobro (sql/21_detalle_cobro.sql).
// Préstamo base: S/ 1,000 a 2 meses desembolsado el 01/01/2026 -> cuota 1 vence el 31/01. Hoy simulado: 01/02 (cuota 1 vencida, con mora).
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, n, nuevoCliente, SCRIPTS, sesion, uno, valor } from './bd.mjs';

const SECRETO = 'secreto-de-prueba';
const SCRIPTS_COBROS = [...SCRIPTS, '13_cobros_yape.sql', '14_cobros_tarjeta.sql', '16_pago_con_voucher.sql', '18_transferencias.sql', '19_lectura_ia_voucher.sql', '20_transferencia_directa.sql', '21_detalle_cobro.sql'];

let db, prestamo, cuotas;
beforeEach(async () => {
  db = await crearBase({ scripts: SCRIPTS_COBROS, fecha: '2026-01-01' });
  await db.query(`insert into secretos (clave, valor) values ('cobro_secreto', $1)`, [SECRETO]);
  prestamo = await aprobar(db, await nuevoCliente(db), 1000, 2);
  await fijarFecha(db, '2026-02-01');
  await sesion(db);
  cuotas = (await db.query(`select * from fn_cuotas_prestamo($1)`, [prestamo])).rows;
});

const detalle = async (monto) => (await uno(db, `select fn_detalle_pago($1, $2) as d`, [prestamo, monto])).d;
const sinSesion = () => db.query(`select set_config('request.jwt.claims', '', false)`);
const crear = (monto) => uno(db, `select * from fn_crear_cobro($1, $2)`, [prestamo, monto]);
const suma = (d) => Math.round((n(d.mora) + n(d.interes) + n(d.capital)) * 100) / 100;

describe('fn_detalle_pago: de qué se compone un pago (sin registrar nada)', () => {
  it('reparte mora → interés → capital y su suma es el monto', async () => {
    const exigible = n(cuotas[0].total_pendiente);
    const d = await detalle(exigible);
    expect(n(d.mora)).toBeGreaterThan(0); // la cuota 1 lleva un día de mora
    expect(n(d.interes)).toBeGreaterThan(0);
    expect(n(d.capital)).toBeGreaterThan(0);
    expect(suma(d)).toBe(exigible);
    expect(d.cuotas).toHaveLength(1);
    expect(d.cuotas[0]).toMatchObject({ numero: 1, completa: true });
  });

  it('un monto chico solo cubre mora y la cuota queda a medias', async () => {
    const d = await detalle(1);
    expect(n(d.mora)).toBe(1);
    expect(n(d.interes)).toBe(0);
    expect(n(d.capital)).toBe(0);
    expect(d.cuotas[0]).toMatchObject({ numero: 1, completa: false });
  });

  it('más que lo exigible llega a la cuota siguiente (completa la 1 y parte de la 2)', async () => {
    const monto = Math.round((n(cuotas[0].total_pendiente) + 100) * 100) / 100;
    const d = await detalle(monto);
    expect(suma(d)).toBe(monto);
    expect(d.cuotas.map((c) => [c.numero, c.completa])).toEqual([[1, true], [2, false]]);
  });

  it('no registra ningún pago ni toca las cuotas', async () => {
    await detalle(100);
    expect(n(await valor(db, `select count(*) from pagos`))).toBe(0);
    expect(n(await valor(db, `select sum(pagado) from cuotas where prestamo_id = $1`, [prestamo]))).toBe(0);
  });

  it.each([
    ['exigible', () => n(cuotas[0].total_pendiente)],
    ['parte de la mora', () => 1],
    ['parte del interés', () => Math.round((n(cuotas[0].mora_pendiente) + 10) * 100) / 100],
    ['la cuota 1 y parte de la 2', () => Math.round((n(cuotas[0].total_pendiente) + 100) * 100) / 100],
  ])('coincide con lo que registra fn_registrar_pago realmente: %s', async (_nombre, monto) => {
    const m = monto();
    const previsto = await detalle(m);
    const pagoId = await valor(db, `select fn_registrar_pago($1, $2, 'EFECTIVO')`, [prestamo, m]);
    const pago = await uno(db, `select * from pagos where id = $1`, [pagoId]);
    expect(n(pago.mora)).toBe(n(previsto.mora));
    expect(n(pago.interes)).toBe(n(previsto.interes));
    expect(n(pago.capital)).toBe(n(previsto.capital));
    expect(pago.cuotas.map((c) => c.numero)).toEqual(previsto.cuotas.map((c) => c.numero));
  });

  it('con monto vacío o 0 no devuelve detalle', async () => {
    expect(await detalle(0)).toBeNull();
  });

  it('exige sesión', async () => {
    await sinSesion();
    await expect(detalle(100)).rejects.toThrow(/Sesión no válida/);
  });
});

describe('el cobro guarda el detalle y el cliente lo ve por su token', () => {
  it('fn_crear_cobro guarda el detalle del monto y fn_cobro_publico lo devuelve sin sesión', async () => {
    const monto = n(cuotas[0].total_pendiente);
    const c = await crear(monto);
    expect(suma(c.detalle)).toBe(monto);
    await sinSesion();
    const publico = await uno(db, `select * from fn_cobro_publico($1)`, [c.token]);
    expect(publico.detalle).toEqual(c.detalle);
  });
});

describe('fn_cobro_registrar_servidor: registra el pago sin la sesión del asesor', () => {
  const asociar = (c, mpId = 'MP-1') => db.query(`select fn_cobro_asociar_pago($1, $2, $3)`, [c.token, SECRETO, mpId]);
  const registrar = (c, { secreto = SECRETO, mpId = 'MP-1', monto } = {}) =>
    valor(db, `select fn_cobro_registrar_servidor($1, $2, $3, $4)`, [c.token, secreto, mpId, monto ?? c.monto]);

  it('con el secreto y el pago aprobado queda REGISTRADO, a nombre de quien creó el cobro', async () => {
    const c = await crear(n(cuotas[0].total_pendiente));
    const creador = await valor(db, `select id from trabajadores where auth_user_id = (select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid)`);
    await asociar(c);
    await sinSesion(); // el cliente no tiene sesión: es la Edge Function pagar-cobro
    const pagoId = await registrar(c);
    expect(pagoId).toBeTruthy();
    const pago = await uno(db, `select * from pagos where id = $1`, [pagoId]);
    expect(pago.medio).toBe('YAPE');
    expect(pago.trabajador_id).toBe(creador);
    expect(n(pago.monto)).toBe(n(c.monto));
    const cobro = await uno(db, `select estado, pago_id from cobros where id = $1`, [c.id]);
    expect(cobro).toMatchObject({ estado: 'REGISTRADO', pago_id: pagoId });
  });

  it('no deja una sesión activa después: la conexión sigue sin sesión', async () => {
    const c = await crear(50);
    await asociar(c);
    await sinSesion();
    await registrar(c);
    expect(await valor(db, `select coalesce(nullif(current_setting('request.jwt.claims', true), ''), 'vacío')`)).toBe('vacío');
  });

  it('es idempotente: un segundo aviso devuelve el mismo pago y no cobra otra vez', async () => {
    const c = await crear(50);
    await asociar(c);
    await sinSesion();
    const a = await registrar(c);
    const b = await registrar(c);
    expect(b).toBe(a);
    expect(n(await valor(db, `select count(*) from pagos`))).toBe(1);
  });

  it('rechaza un secreto incorrecto, un pago que no es el del cobro y un monto distinto', async () => {
    const c = await crear(50);
    await asociar(c);
    await sinSesion();
    await expect(registrar(c, { secreto: 'otro' })).rejects.toThrow(/no autorizada/);
    await expect(registrar(c, { mpId: 'MP-2' })).rejects.toThrow(/no corresponde/);
    await expect(registrar(c, { monto: 49.99 })).rejects.toThrow(/no coincide/);
    expect(n(await valor(db, `select count(*) from pagos`))).toBe(0);
  });

  it('no registra un cobro al que nunca se le asoció un pago de Mercado Pago', async () => {
    const c = await crear(50);
    await sinSesion();
    await expect(registrar(c)).rejects.toThrow(/no corresponde/);
  });

  it('un cobro cancelado no se registra', async () => {
    const c = await crear(50);
    await asociar(c);
    await db.query(`select fn_cobro_cancelar($1)`, [c.id]);
    await sinSesion();
    await expect(registrar(c)).rejects.toThrow(/cancelado|ya no está pendiente/);
  });
});

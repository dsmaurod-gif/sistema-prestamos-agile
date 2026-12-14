// Cobro con QR de Yape y con tarjeta (sql/13_cobros_yape.sql y sql/14_cobros_tarjeta.sql): crear el cobro, lo que ve el cliente y el registro del pago
// solo con la confirmación de Mercado Pago (secreto compartido con la Edge Function).
// Préstamo base: S/ 1,000 a 2 meses desembolsado el 01/01/2026 -> cuota 1 vence 31/01.
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, n, nuevoCliente, pagar, SCRIPTS, sesion, uno, valor } from './bd.mjs';

const SECRETO = 'secreto-de-prueba';
let db, prestamo;

beforeEach(async () => {
  db = await crearBase({ scripts: [...SCRIPTS, '13_cobros_yape.sql', '14_cobros_tarjeta.sql'], fecha: '2026-01-01' });
  await db.query(`insert into secretos (clave, valor) values ('cobro_secreto', $1)`, [SECRETO]);
  prestamo = await aprobar(db, await nuevoCliente(db), 1000, 2);
  await sesion(db);
});

const crear = (monto, p = prestamo) => uno(db, `select * from fn_crear_cobro($1, $2)`, [p, monto]);
const asociar = (cobro, mpId = 'MP-1', secreto = SECRETO) =>
  db.query(`select fn_cobro_asociar_pago($1, $2, $3)`, [cobro.token, secreto, mpId]);
/** Lo que hace la Edge Function: el cliente paga (se asocia el pago) y luego se confirma y registra. */
const registrar = async (cobro, secreto = SECRETO, mpId = 'MP-1', mpMonto) => {
  await asociar(cobro, mpId);
  return valor(db, `select fn_cobro_registrar($1, $2, $3, $4)`, [cobro.id, secreto, mpId, mpMonto ?? cobro.monto]);
};

describe('crear un cobro', () => {
  it('fija el monto, genera un token de 64 caracteres y una vigencia de 15 minutos', async () => {
    const c = await crear(100);
    expect(n(c.monto)).toBe(100);
    expect(c.token).toMatch(/^[0-9a-f]{64}$/);
    const minutos = await valor(db, `select round(extract(epoch from (vence_en - creado_en)) / 60) from cobros where id = $1`, [c.id]);
    expect(Number(minutos)).toBe(15);
  });

  it('acepta montos pequeños (S/ 0.01)', async () => {
    expect(n((await crear(0.01)).monto)).toBe(0.01);
  });

  it('rechaza montos inválidos, mayores al máximo o al total pendiente', async () => {
    await expect(crear(0)).rejects.toThrow(/mayor a 0/);
    await expect(crear(1.005)).rejects.toThrow(/2 decimales/);
    await expect(crear(5000)).rejects.toThrow(/no puede superar S\/ 2,000/);
    await db.query(`update parametros set valor = '999999' where clave = 'yape_monto_maximo'`);
    await expect(crear(5000)).rejects.toThrow(/supera el total pendiente/);
  });

  it('no se crea sin sesión', async () => {
    await db.query(`select set_config('request.jwt.claims', '', false)`);
    await expect(crear(100)).rejects.toThrow(/Sesión no válida/);
  });
});

describe('lo que ve el cliente', () => {
  it('solo monto, estado, vigencia y último intento, por el token', async () => {
    const c = await crear(100);
    const p = await uno(db, `select * from fn_cobro_publico($1)`, [c.token]);
    expect(p.estado).toBe('PENDIENTE');
    expect(n(p.monto)).toBe(100);
    expect(Object.keys(p).sort()).toEqual(['estado', 'id', 'medio', 'monto', 'mp_payment_id', 'numero', 'vence_en']);
  });

  it('un token desconocido no devuelve nada y uno vencido figura EXPIRADO', async () => {
    expect(await uno(db, `select * from fn_cobro_publico($1)`, ['x'.repeat(64)])).toBeUndefined();
    const c = await crear(100);
    await db.query(`update cobros set vence_en = now() - interval '1 minute' where id = $1`, [c.id]);
    expect((await uno(db, `select * from fn_cobro_publico($1)`, [c.token])).estado).toBe('EXPIRADO');
  });
});

describe('registrar el pago de un cobro', () => {
  it('con el secreto y el monto correctos registra el pago como Yape con la fecha del sistema', async () => {
    const c = await crear(100);
    const pagoId = await registrar(c);
    const p = await uno(db, `select * from pagos where id = $1`, [pagoId]);
    expect(p.medio).toBe('YAPE');
    expect(n(p.monto)).toBe(100);
    const cobro = await uno(db, `select estado, pago_id, mp_payment_id from cobros where id = $1`, [c.id]);
    expect(cobro).toMatchObject({ estado: 'REGISTRADO', pago_id: pagoId, mp_payment_id: 'MP-1' });
  });

  it('es idempotente: confirmar dos veces devuelve el mismo pago y no duplica', async () => {
    const c = await crear(100);
    const uno1 = await registrar(c);
    const dos = await valor(db, `select fn_cobro_registrar($1, $2, 'MP-1', 100)`, [c.id, SECRETO]);
    expect(dos).toBe(uno1);
    expect(Number(await valor(db, `select count(*) from pagos`))).toBe(1);
  });

  it('un secreto incorrecto no registra nada', async () => {
    const c = await crear(100);
    await expect(registrar(c, 'otro')).rejects.toThrow(/no autorizada/);
    await expect(registrar(c, null)).rejects.toThrow(/no autorizada/);
    expect(Number(await valor(db, `select count(*) from pagos`))).toBe(0);
  });

  it('el monto aprobado por Mercado Pago debe ser el del cobro', async () => {
    const c = await crear(100);
    await expect(registrar(c, SECRETO, 'MP-1', 99.99)).rejects.toThrow(/no coincide/);
    await expect(registrar(c, SECRETO, 'MP-1', 100.01)).rejects.toThrow(/no coincide/);
  });

  it('un mismo pago de Mercado Pago no sirve para dos cobros', async () => {
    const a = await crear(100);
    const b = await crear(50);
    await registrar(a, SECRETO, 'MP-9');
    await expect(registrar(b, SECRETO, 'MP-9')).rejects.toThrow(/unique|duplicate/i);
  });

  it('no se registra un pago distinto del que el cliente asoció al cobro', async () => {
    const c = await crear(100);
    await asociar(c, 'MP-REAL');
    await expect(valor(db, `select fn_cobro_registrar($1, $2, 'MP-AJENO', 100)`, [c.id, SECRETO])).rejects.toThrow(/no corresponde/);
  });

  it('asociar el pago exige el secreto y un cobro pendiente', async () => {
    const c = await crear(100);
    await expect(asociar(c, 'MP-1', 'malo')).rejects.toThrow(/no autorizada/);
    await db.query(`select fn_cobro_cancelar($1)`, [c.id]);
    await expect(asociar(c)).rejects.toThrow(/ya no está pendiente/);
  });

  it('un cobro cancelado no se registra', async () => {
    const c = await crear(100);
    await db.query(`select fn_cobro_cancelar($1)`, [c.id]);
    await expect(registrar(c)).rejects.toThrow(/ya no está pendiente/);
  });

  it('otro trabajador no puede confirmar ni ver un cobro ajeno, pero un asesor sí', async () => {
    const c = await crear(100);
    await sesion(db, 'Piura');
    await expect(registrar(c)).rejects.toThrow(/otro trabajador/);
    await expect(valor(db, `select estado from fn_cobro_obtener($1)`, [c.id])).rejects.toThrow(/otro trabajador/);
    await sesion(db, 'Trujillo', 'ASESOR_GENERAL');
    expect(await valor(db, `select estado from fn_cobro_obtener($1)`, [c.id])).toBe('PENDIENTE');
  });
});

describe('compuerta del parámetro yape_requiere_cobro', () => {
  it('en NO (por defecto) el pago manual con Yape sigue funcionando', async () => {
    expect(await pagar(db, prestamo, 10, 'YAPE')).toBeTruthy();
  });

  it('en SI el pago manual con Yape se rechaza, pero Efectivo y el cobro con QR no', async () => {
    await db.query(`update parametros set valor = 'SI' where clave = 'yape_requiere_cobro'`);
    await expect(pagar(db, prestamo, 10, 'YAPE')).rejects.toThrow(/se cobran con el QR/);
    expect(await pagar(db, prestamo, 10, 'EFECTIVO')).toBeTruthy();
    await sesion(db);
    expect(await registrar(await crear(20))).toBeTruthy();
    await expect(pagar(db, prestamo, 10, 'YAPE')).rejects.toThrow(/se cobran con el QR/);
  });
});

describe('cobro con tarjeta (medio Transferencia)', () => {
  const crearTarjeta = (monto, p = prestamo) => uno(db, `select * from fn_crear_cobro($1, $2, 'TRANSFERENCIA')`, [p, monto]);

  it('un cobro sin medio sigue siendo de Yape', async () => {
    const c = await crear(100);
    expect((await uno(db, `select * from fn_cobro_publico($1)`, [c.token])).medio).toBe('YAPE');
  });

  it('el cobro guarda su medio y el cliente lo ve por el token', async () => {
    const c = await crearTarjeta(100);
    expect((await uno(db, `select * from fn_cobro_publico($1)`, [c.token])).medio).toBe('TRANSFERENCIA');
    expect((await uno(db, `select * from fn_cobro_obtener($1)`, [c.id])).medio).toBe('TRANSFERENCIA');
  });

  it('solo admite Yape o Transferencia', async () => {
    await expect(uno(db, `select * from fn_crear_cobro($1, 100, 'EFECTIVO')`, [prestamo])).rejects.toThrow(/solo admite Yape o tarjeta/);
    await expect(uno(db, `select * from fn_crear_cobro($1, 100, null)`, [prestamo])).rejects.toThrow(/solo admite Yape o tarjeta/);
  });

  it('el máximo de Yape no limita un cobro con tarjeta', async () => {
    await db.query(`update parametros set valor = '50' where clave = 'yape_monto_maximo'`);
    await expect(crear(100)).rejects.toThrow(/no puede superar S\/ 50/);
    expect(n((await crearTarjeta(100)).monto)).toBe(100);
  });

  it('con cobro_tarjeta en NO no se puede crear un cobro con tarjeta, pero el de Yape sí', async () => {
    await db.query(`update parametros set valor = 'NO' where clave = 'cobro_tarjeta'`);
    await expect(crearTarjeta(100)).rejects.toThrow(/desactivado/);
    expect(n((await crear(100)).monto)).toBe(100);
  });

  it('mantiene las demás validaciones del monto', async () => {
    await expect(crearTarjeta(0)).rejects.toThrow(/mayor a 0/);
    await expect(crearTarjeta(1.005)).rejects.toThrow(/2 decimales/);
    await db.query(`update parametros set valor = '999999' where clave = 'yape_monto_maximo'`);
    await expect(crearTarjeta(5000)).rejects.toThrow(/supera el total pendiente/);
  });

  it('al confirmar el pago se registra como Transferencia, con el monto exacto y el secreto', async () => {
    const c = await crearTarjeta(100);
    await expect(registrar(c, 'otro')).rejects.toThrow(/no autorizada/);
    await expect(registrar(c, SECRETO, 'MP-1', 99.99)).rejects.toThrow(/no coincide/);
    const pagoId = await registrar(c);
    const p = await uno(db, `select * from pagos where id = $1`, [pagoId]);
    expect(p.medio).toBe('TRANSFERENCIA');
    expect(n(p.monto)).toBe(100);
    expect(await valor(db, `select estado from cobros where id = $1`, [c.id])).toBe('REGISTRADO');
  });

  it('con yape_requiere_cobro en SI el cobro con tarjeta se registra igual y la Transferencia manual sigue permitida', async () => {
    await db.query(`update parametros set valor = 'SI' where clave = 'yape_requiere_cobro'`);
    expect(await registrar(await crearTarjeta(20))).toBeTruthy();
    expect(await pagar(db, prestamo, 10, 'TRANSFERENCIA')).toBeTruthy();
  });
});

// Boleta de venta electrónica de demostración (sql/15_boleta.sql).
// Préstamo base: S/ 1,000 a 2 meses desembolsado el 01/01/2026 -> cuota 1 vence 31/01.
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, n, nuevoCliente, pagar, SCRIPTS, sesion, uno, valor } from './bd.mjs';

const TODOS = [...SCRIPTS, '13_cobros_yape.sql', '14_cobros_tarjeta.sql', '15_boleta.sql'];
const SECRETO = 'secreto-de-prueba';
let db, prestamo;

beforeEach(async () => {
  db = await crearBase({ scripts: TODOS, fecha: '2026-01-01' });
  await db.query(`insert into secretos (clave, valor) values ('cobro_secreto', $1)`, [SECRETO]);
  prestamo = await aprobar(db, await nuevoCliente(db), 1000, 2);
});

const boleta = (pago) => valor(db, `select fn_boleta($1)`, [pago]);

describe('boleta de un pago', () => {
  it('separa el interés en base e IGV, deja la mora inafecta y el capital fuera del total', async () => {
    await fijarFecha(db, '2026-02-10');
    const c = await boleta(await pagar(db, prestamo, 200));
    const b = c.boleta;
    expect(c.mora).toBeGreaterThan(0);
    expect(n(b.op_gravada)).toBe(n(c.interes / 1.18));
    expect(n(b.op_gravada + b.igv)).toBe(n(c.interes));
    expect(n(b.op_inafecta)).toBe(n(c.mora));
    expect(n(b.importe_total)).toBe(n(c.interes + c.mora));
    expect(n(b.importe_total + c.capital)).toBe(200);
  });

  it('trae los datos del emisor, la serie y el número del pago', async () => {
    const id = await pagar(db, prestamo, 100);
    const c = await boleta(id);
    expect(c.boleta).toMatchObject({ serie: 'B001', ruc: '20601847390', razon_social: 'PRÉSTAMOS CASTILLO S.A.C.', igv_porcentaje: 18 });
    expect(c.numero).toBe(Number(await valor(db, `select numero from pagos where id = $1`, [id])));
  });

  it('un pago inexistente no devuelve boleta', async () => {
    expect(await boleta('00000000-0000-0000-0000-000000000000')).toBeNull();
  });
});

describe('boleta del cliente que pagó con QR', () => {
  const deToken = (token) => valor(db, `select fn_cobro_boleta($1)`, [token]);
  const cobrar = async () => {
    await sesion(db);
    const cobro = await uno(db, `select * from fn_crear_cobro($1, 100)`, [prestamo]);
    await db.query(`select fn_cobro_asociar_pago($1, $2, 'MP-1')`, [cobro.token, SECRETO]);
    return cobro;
  };
  const confirmar = (cobro) => valor(db, `select fn_cobro_registrar($1, $2, 'MP-1', $3)`, [cobro.id, SECRETO, cobro.monto]);

  it('solo aparece cuando el pago ya está registrado, y sin necesidad de sesión', async () => {
    const cobro = await cobrar();
    expect(await deToken(cobro.token)).toBeNull();
    const pago = await confirmar(cobro);
    await db.query(`select set_config('request.jwt.claims', '', false)`);
    expect((await deToken(cobro.token)).id).toBe(pago);
    expect(await deToken('otro-token')).toBeNull();
  });

  it('deja de estar disponible a las 24 horas', async () => {
    const cobro = await cobrar();
    await confirmar(cobro);
    await db.query(`update cobros set registrado_en = now() - interval '25 hours' where id = $1`, [cobro.id]);
    expect(await deToken(cobro.token)).toBeNull();
  });
});

// Pantalla principal /inicio (requisitos 1 y 2): bloques, exclusiones, colores y sede.
// Hoy = miércoles 17/06/2026 -> semana del lunes 15 al domingo 21; mes hasta el 30/06.
// Cada cuota vence 30 días después de la anterior, empezando 30 días después del desembolso.
import { beforeEach, describe, expect, it } from 'vitest';
import { crearBase, nuevoCliente, pagar, sesion, valor } from './bd.mjs';

let db;
const prestamoCon = async (desembolso, { ciudad = 'Trujillo', monto = 600, plazo = 3 } = {}) => {
  const cliente = await nuevoCliente(db, ciudad);
  await sesion(db, ciudad);
  const id = await valor(db, `select fn_aprobar_prestamo($1, $2, $3, true, $4::date)`, [cliente, monto, plazo, desembolso]);
  return { cliente, id };
};
const cartera = async (ciudad = 'Trujillo', rol = 'ASESOR_SEDE', args = '') => {
  await sesion(db, ciudad, rol);
  return (await db.query(`select * from fn_cartera_inicio(${args})`)).rows;
};
const fila = (filas, id) => filas.find((f) => f.prestamo_id === id);

beforeEach(async () => {
  db = await crearBase({ fecha: '2026-06-17' });
});

describe('bloques y exclusiones', () => {
  it('clasifica por bloque y color según el vencimiento de la próxima cuota', async () => {
    const hoy = await prestamoCon('2026-05-18'); // vence 17/06
    const semana = await prestamoCon('2026-05-21'); // vence 20/06
    const mes = await prestamoCon('2026-05-29'); // vence 28/06
    const futuro = await prestamoCon('2026-06-05'); // vence 05/07: fuera
    const moroso = await prestamoCon('2026-04-01'); // venció 01/05

    const filas = await cartera();
    expect(fila(filas, hoy.id)).toMatchObject({ bloque: 'MES', color: 'AMARILLO' });
    expect(fila(filas, semana.id)).toMatchObject({ bloque: 'MES', color: 'VERDE' });
    expect(fila(filas, mes.id)).toMatchObject({ bloque: 'MES', color: 'NEUTRO' });
    expect(fila(filas, futuro.id)).toBeUndefined();
    expect(fila(filas, moroso.id)).toMatchObject({ bloque: 'MOROSO', color: 'ROJO', cuota_numero: 1 });
    expect(fila(filas, moroso.id).dias_atraso).toBe(47);
    // El bloque del mes va del vencimiento más próximo al más lejano
    expect(filas.filter((f) => f.bloque === 'MES').map((f) => f.prestamo_id)).toEqual([hoy.id, semana.id, mes.id]);
  });

  it('el moroso suma todas sus cuotas vencidas con su mora y va primero el más antiguo', async () => {
    const antiguo = await prestamoCon('2026-03-01'); // vencidas 31/03, 30/04, 30/05
    const reciente = await prestamoCon('2026-05-01'); // vencida 31/05
    const filas = (await cartera()).filter((f) => f.bloque === 'MOROSO');
    expect(filas.map((f) => f.prestamo_id)).toEqual([antiguo.id, reciente.id]);
    const deuda = await valor(
      db,
      `select sum(total_pendiente) from fn_cuotas_prestamo($1) where estado = 'VENCIDA'`,
      [antiguo.id],
    );
    expect(Number(filas[0].monto_exigible)).toBe(Number(deuda));
  });

  it('excluye préstamos pagados, clientes judiciales y otras sedes', async () => {
    const pagado = await prestamoCon('2026-05-18', { plazo: 1 });
    const total = await valor(db, `select sum(total_pendiente) from fn_cuotas_prestamo($1)`, [pagado.id]);
    await pagar(db, pagado.id, Number(total));
    const judicial = await prestamoCon('2026-04-01');
    await db.query(`update clientes set estado = 'EXTRAJUDICIAL' where id = $1`, [judicial.cliente]);
    const piura = await prestamoCon('2026-05-18', { ciudad: 'Piura' });

    const filas = await cartera();
    expect(fila(filas, pagado.id)).toBeUndefined();
    expect(fila(filas, judicial.id)).toBeUndefined();
    expect(fila(filas, piura.id)).toBeUndefined();
    expect(fila(await cartera('Piura'), piura.id)).toMatchObject({ bloque: 'MES', sede: 'Sede Piura' });
  });

  it('un préstamo al día de un cliente moroso por otro préstamo sale en el bloque del mes', async () => {
    // Primero el préstamo al día; el segundo, con fecha pasada, deja al cliente MOROSO
    const cliente = await nuevoCliente(db);
    await sesion(db);
    const primero = await valor(db, `select fn_aprobar_prestamo($1, 300, 2, true, '2026-05-21'::date)`, [cliente]);
    const segundo = await valor(db, `select fn_aprobar_prestamo($1, 300, 3, true, '2026-04-01'::date)`, [cliente]);
    const filas = await cartera();
    expect(await valor(db, `select estado from clientes where id = $1`, [cliente])).toBe('MOROSO');
    expect(fila(filas, primero)).toMatchObject({ bloque: 'MES', color: 'VERDE' });
    expect(fila(filas, segundo)).toMatchObject({ bloque: 'MOROSO', color: 'ROJO' });
  });

  it('una amortización parcial no saca al préstamo de los morosos', async () => {
    const moroso = await prestamoCon('2026-04-01');
    await pagar(db, moroso.id, 50);
    expect(fila(await cartera(), moroso.id)).toMatchObject({ bloque: 'MOROSO', color: 'ROJO' });
  });

  it('al pagar lo vencido el préstamo sale de morosos y, si su próxima cuota es de otro mes, de la vista', async () => {
    const moroso = await prestamoCon('2026-04-01'); // cuotas: 01/05 (vencida), 31/05 (vencida), 30/06
    const vencido = await valor(
      db,
      `select sum(total_pendiente) from fn_cuotas_prestamo($1) where estado = 'VENCIDA'`,
      [moroso.id],
    );
    await pagar(db, moroso.id, Number(vencido));
    expect(fila(await cartera(), moroso.id)).toMatchObject({ bloque: 'MES', color: 'NEUTRO', cuota_numero: 3 });
  });
});

describe('navegación por mes', () => {
  const enMes = (mes, ciudad = 'Trujillo', rol = 'ASESOR_SEDE') => cartera(ciudad, rol, `p_mes => '${mes}'::date`);

  it('en otro mes aparecen las cuotas de ese mes, todo como vigente, y los morosos de hoy', async () => {
    const alDia = await prestamoCon('2026-05-18'); // cuotas: 17/06, 17/07, 16/08
    const moroso = await prestamoCon('2026-04-01'); // cuotas vencidas 01/05 y 31/05; 30/06 pendiente

    expect(fila(await cartera(), alDia.id)).toMatchObject({ bloque: 'MES', color: 'AMARILLO', cuota_numero: 1 });
    const julio = await enMes('2026-07-01');
    expect(fila(julio, alDia.id)).toMatchObject({ bloque: 'MES', color: 'NEUTRO', cuota_numero: 2 });
    expect(fila(julio, alDia.id).fecha_vencimiento.toISOString().slice(0, 10)).toBe('2026-07-17');
    expect(fila(julio, moroso.id)).toMatchObject({ bloque: 'MOROSO', color: 'ROJO' });
    // Cualquier día del mes sirve para elegirlo; un mes sin cuotas solo trae a los morosos
    expect(fila(await enMes('2026-07-20'), alDia.id)).toMatchObject({ cuota_numero: 2 });
    const octubre = await enMes('2026-10-01');
    expect(fila(octubre, alDia.id)).toBeUndefined();
    expect(fila(octubre, moroso.id)).toMatchObject({ bloque: 'MOROSO' });
  });

  it('si la cuota de ese mes ya se pagó por adelantado, no hay nada que cobrar y no aparece', async () => {
    const adelantado = await prestamoCon('2026-05-18');
    const dos = await valor(db, `select sum(total_pendiente) from fn_cuotas_prestamo($1) where numero <= 2`, [adelantado.id]);
    await pagar(db, adelantado.id, Number(dos)); // cuota de junio (hoy) y de julio (adelanto)
    expect(fila(await cartera(), adelantado.id)).toBeUndefined();
    expect(fila(await enMes('2026-07-01'), adelantado.id)).toBeUndefined();
    expect(fila(await enMes('2026-08-01'), adelantado.id)).toMatchObject({ bloque: 'MES', color: 'NEUTRO', cuota_numero: 3 });
  });

  it('un préstamo con deuda anterior sin vencer aparece en cada mes con su cuota', async () => {
    const p = await prestamoCon('2026-05-21'); // cuotas: 20/06 (pendiente, aún no vence), 20/07, 19/08
    expect(fila(await cartera(), p.id)).toMatchObject({ color: 'VERDE', cuota_numero: 1 });
    expect(fila(await enMes('2026-07-01'), p.id)).toMatchObject({ color: 'NEUTRO', cuota_numero: 2 });
    expect(fila(await enMes('2026-08-01'), p.id)).toMatchObject({ color: 'NEUTRO', cuota_numero: 3 });
  });
});

describe('sede del usuario', () => {
  it('el asesor de sede ve por defecto su sede y también puede pedir otra o todas, con sus colores', async () => {
    const trujillo = await prestamoCon('2026-05-18');
    const piura = await prestamoCon('2026-05-21', { ciudad: 'Piura' }); // vence 20/06: verde
    const idPiura = await valor(db, `select id from sedes where ciudad = 'Piura'`);
    expect(fila(await cartera('Trujillo', 'ASESOR_SEDE'), piura.id)).toBeUndefined();
    expect(fila(await cartera('Trujillo', 'ASESOR_SEDE', `p_sede => ${idPiura}`), piura.id)).toMatchObject({ color: 'VERDE' });
    const todas = await cartera('Trujillo', 'ASESOR_SEDE', 'p_todas => true');
    expect(fila(todas, piura.id) && fila(todas, trujillo.id)).toBeTruthy();
  });

  it('el asesor ve por defecto su sede y puede pedir otra o todas', async () => {
    const trujillo = await prestamoCon('2026-05-18');
    const piura = await prestamoCon('2026-05-18', { ciudad: 'Piura' });
    const idPiura = await valor(db, `select id from sedes where ciudad = 'Piura'`);

    const propia = await cartera('Trujillo', 'ASESOR_GENERAL');
    expect(fila(propia, trujillo.id)).toBeDefined();
    expect(fila(propia, piura.id)).toBeUndefined();
    const otra = await cartera('Trujillo', 'ASESOR_GENERAL', `p_sede => ${idPiura}`);
    expect(fila(otra, piura.id)).toBeDefined();
    expect(fila(otra, trujillo.id)).toBeUndefined();
    const todas = await cartera('Trujillo', 'ASESOR_GENERAL', 'p_todas => true');
    expect(fila(todas, piura.id) && fila(todas, trujillo.id)).toBeTruthy();
  });
});

describe('roles: asesor de sede, asesor general y administrador', () => {
  it('el administrador también puede ver otra sede o todas, con sus colores', async () => {
    const piura = await prestamoCon('2026-05-21', { ciudad: 'Piura' }); // vence 20/06: verde
    const idPiura = await valor(db, `select id from sedes where ciudad = 'Piura'`);
    expect(fila(await cartera('Trujillo', 'ADMIN', `p_sede => ${idPiura}`), piura.id)).toMatchObject({ color: 'VERDE' });
    expect(fila(await cartera('Trujillo', 'ADMIN', 'p_todas => true'), piura.id)).toBeDefined();
  });

  it('existen los tres roles y no queda ningún TRABAJADOR', async () => {
    const roles = (await db.query(`select rol, count(*)::int n from trabajadores group by rol order by rol`)).rows;
    expect(roles).toEqual([
      { rol: 'ADMIN', n: 1 },
      { rol: 'ASESOR_GENERAL', n: 1 },
      { rol: 'ASESOR_SEDE', n: 5 },
    ]);
  });
});

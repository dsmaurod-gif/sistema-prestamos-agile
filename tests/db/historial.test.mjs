// Historial /prestamos ("Ver más", requisito 1.4): filtros por cliente, estado, sede y rango de fechas.
import { beforeEach, describe, expect, it } from 'vitest';
import { crearBase, nuevoCliente, pagar, sesion, valor } from './bd.mjs';

let db, vigente, moroso, pagado, judicial, piura;
const prestamoCon = async (desembolso, { ciudad = 'Trujillo', plazo = 3 } = {}) => {
  const cliente = await nuevoCliente(db, ciudad);
  await sesion(db, ciudad);
  const id = await valor(db, `select fn_aprobar_prestamo($1, 600, $2, true, $3::date)`, [cliente, plazo, desembolso]);
  return { cliente, id };
};
const buscar = async (args = '') => {
  await sesion(db);
  return (await db.query(`select * from fn_buscar_prestamos(${args})`)).rows.map((f) => f.id);
};

beforeEach(async () => {
  db = await crearBase({ fecha: '2026-06-17' });
  vigente = await prestamoCon('2026-06-01');
  moroso = await prestamoCon('2026-04-01');
  pagado = await prestamoCon('2026-05-18', { plazo: 1 });
  await pagar(db, pagado.id, Number(await valor(db, `select sum(total_pendiente) from fn_cuotas_prestamo($1)`, [pagado.id])));
  judicial = await prestamoCon('2026-03-01');
  await db.query(`update clientes set estado = 'EXTRAJUDICIAL' where id = $1`, [judicial.cliente]);
  piura = await prestamoCon('2026-06-10', { ciudad: 'Piura' });
});

describe('filtros del historial', () => {
  it('sin filtros trae todo, incluidos pagados, judiciales y otras sedes', async () => {
    expect(new Set(await buscar())).toEqual(new Set([vigente.id, moroso.id, pagado.id, judicial.id, piura.id]));
  });

  it('distingue vigentes, morosos, pagados y judiciales', async () => {
    expect(await buscar(`p_estado => 'MOROSO'`)).toEqual([moroso.id]);
    expect(await buscar(`p_estado => 'PAGADO'`)).toEqual([pagado.id]);
    expect(await buscar(`p_estado => 'JUDICIAL'`)).toEqual([judicial.id]);
    expect(new Set(await buscar(`p_estado => 'VIGENTE'`))).toEqual(new Set([vigente.id, piura.id]));
    await expect(buscar(`p_estado => 'OTRO'`)).rejects.toThrow(/Estado no válido/);
  });

  it('filtra por cliente y por sede', async () => {
    expect(await buscar(`p_cliente => '${moroso.cliente}'`)).toEqual([moroso.id]);
    const idPiura = await valor(db, `select id from sedes where ciudad = 'Piura'`);
    expect(await buscar(`p_sede => ${idPiura}`)).toEqual([piura.id]);
  });

  it('filtra por rango de fecha de desembolso o de vencimiento', async () => {
    expect(new Set(await buscar(`p_desde => '2026-06-01', p_hasta => '2026-06-30'`))).toEqual(
      new Set([vigente.id, piura.id]),
    );
    // Cuotas que vencen en julio: vigente (01/07) y piura (10/07)
    expect(new Set(await buscar(`p_tipo_fecha => 'VENCIMIENTO', p_desde => '2026-07-01', p_hasta => '2026-07-31'`))).toEqual(
      new Set([vigente.id, piura.id]),
    );
    await expect(buscar(`p_desde => '2026-07-01', p_hasta => '2026-06-01'`)).rejects.toThrow(/posterior/);
  });
});

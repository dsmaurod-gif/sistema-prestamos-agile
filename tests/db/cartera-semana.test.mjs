// sql/22: /inicio muestra las cuotas que vencen en la semana actual aunque la semana cruce de mes.
// Hoy = miércoles 30/12/2026 -> semana del lunes 28/12 al domingo 03/01/2027; mes hasta el 31/12.
import { beforeEach, describe, expect, it } from 'vitest';
import { SCRIPTS, crearBase, nuevoCliente, sesion, valor } from './bd.mjs';

let db;
const prestamoCon = async (desembolso) => {
  const cliente = await nuevoCliente(db, 'Trujillo');
  await sesion(db, 'Trujillo');
  const id = await valor(db, `select fn_aprobar_prestamo($1, $2, $3, true, $4::date)`, [cliente, 600, 3, desembolso]);
  return { cliente, id };
};
const cartera = async (args = '') => {
  await sesion(db, 'Trujillo');
  return (await db.query(`select * from fn_cartera_inicio(${args})`)).rows;
};
const fila = (filas, id) => filas.find((f) => f.prestamo_id === id);
const dia = (f) => new Date(f.fecha_vencimiento).getUTCDate();

beforeEach(async () => {
  db = await crearBase({ scripts: [...SCRIPTS, '22_cartera_semana.sql'], fecha: '2026-12-30' });
});

describe('semana que cruza de mes', () => {
  it('la cuota que vence esta semana en enero se ve en verde en el mes actual', async () => {
    const enSemana = await prestamoCon('2026-12-03'); // vence 02/01/2027 (sábado de esta semana)
    const domingo = await prestamoCon('2026-12-04'); // vence 03/01/2027 (domingo)
    const siguiente = await prestamoCon('2026-12-05'); // vence 04/01/2027 (semana siguiente): no
    const delMes = await prestamoCon('2026-12-01'); // vence 31/12/2026: neutro? es del mes y de la semana -> verde
    const filas = await cartera();
    expect(fila(filas, enSemana.id)).toMatchObject({ bloque: 'MES', color: 'VERDE' });
    expect(dia(fila(filas, enSemana.id))).toBe(2);
    expect(fila(filas, domingo.id)).toMatchObject({ bloque: 'MES', color: 'VERDE' });
    expect(fila(filas, siguiente.id)).toBeUndefined();
    expect(fila(filas, delMes.id)).toMatchObject({ bloque: 'MES', color: 'VERDE' });
  });

  it('al ver otro mes sigue igual: solo lo que vence en ese mes, todo neutro', async () => {
    const enSemana = await prestamoCon('2026-12-03'); // vence 02/01/2027
    const delMes = await prestamoCon('2026-12-01'); // vence 31/12/2026
    const ene = await cartera(`null, false, '2027-01-10'`);
    expect(fila(ene, enSemana.id)).toMatchObject({ color: 'NEUTRO' });
    expect(fila(ene, enSemana.id).cuota_numero).toBe(1); // la cuota 1 vence el 02/01
    expect(fila(ene, delMes.id)).toMatchObject({ color: 'NEUTRO', cuota_numero: 2 }); // su cuota 1 (31/12) ya no es de enero
  });

  it('un préstamo moroso sigue saliendo una sola vez, en rojo', async () => {
    const moroso = await prestamoCon('2026-11-01'); // venció 01/12
    const filas = (await cartera()).filter((f) => f.prestamo_id === moroso.id);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ bloque: 'MOROSO', color: 'ROJO' });
  });
});

// sql/24: con RLS activada y sin políticas, la boleta llega vacía; el script devuelve la lectura sin permitir escribir.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { aprobar, crearBase, nuevoCliente, pagar, SCRIPTS, sesion, valor } from './bd.mjs';

const script = readFileSync(new URL('../../sql/24_lectura_pagos.sql', import.meta.url), 'utf8');

describe('lectura del comprobante con RLS activada', () => {
  it('sin política la boleta llega vacía y sql/24 la devuelve sin permitir escribir', async () => {
    const db = await crearBase({ scripts: [...SCRIPTS, '15_boleta.sql'] });
    const pago = await pagar(db, await aprobar(db, await nuevoCliente(db), 1000, 2), 100);
    await db.exec(`
      create role anon; create role authenticated;
      grant usage on schema public, auth to authenticated;
      grant select on all tables in schema public to authenticated;
      grant execute on all functions in schema public to authenticated;
      alter table pagos enable row level security;
    `);
    const comoTrabajador = async (consulta, parametros) => {
      await sesion(db);
      await db.exec('set role authenticated');
      try {
        return await valor(db, consulta, parametros);
      } finally {
        await db.exec('reset role');
      }
    };

    expect(await comoTrabajador('select fn_boleta($1)', [pago])).toBeNull();

    await db.exec(script);
    await db.exec(script);

    expect((await comoTrabajador('select fn_boleta($1)', [pago])).id).toBe(pago);
    await expect(comoTrabajador('update pagos set monto = 1 returning id')).rejects.toThrow();
  });
});

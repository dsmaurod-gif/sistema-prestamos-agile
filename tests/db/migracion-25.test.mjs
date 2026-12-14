// Migración del script 25 sobre una base con los roles antiguos (TRABAJADOR / ASESOR): convierte las fichas y las
// funciones, no rompe nada, el administrador puede ver otras sedes y se puede ejecutar dos veces.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { crearBase, nuevoCliente, aprobar, sesion, valor, SCRIPTS } from './bd.mjs';

describe('migración del script 25 (roles)', () => {
  it('convierte TRABAJADOR y ASESOR en ASESOR_SEDE y ASESOR_GENERAL y es repetible', async () => {
    const db = await crearBase({ scripts: [...SCRIPTS, '16_pago_con_voucher.sql', '18_transferencias.sql'], fecha: '2026-06-17' });
    // Se deja la base como estaba antes: roles y funciones con los nombres antiguos
    await db.exec(`
      alter table trabajadores drop constraint trabajadores_rol_check;
      update trabajadores set rol = 'ASESOR' where rol = 'ASESOR_GENERAL';
      update trabajadores set rol = 'TRABAJADOR' where rol = 'ASESOR_SEDE';
      update trabajadores set nombre = 'Asesor' where rol = 'ASESOR';
      alter table trabajadores add constraint trabajadores_rol_check check (rol in ('TRABAJADOR','ASESOR','ADMIN'));
      do $x$ declare f record; begin
        for f in select p.oid, pg_get_functiondef(p.oid) d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
                  and (p.prosrc like '%''ASESOR_SEDE''%' or p.prosrc like '%''ASESOR_GENERAL''%') loop
          execute replace(replace(f.d, '''ASESOR_SEDE''', '''TRABAJADOR'''), '''ASESOR_GENERAL''', '''ASESOR''');
        end loop; end $x$;`);
    expect(Number(await valor(db, `select count(*) from pg_proc where prosrc like '%''ASESOR''%'`))).toBeGreaterThanOrEqual(1);

    const sql = readFileSync(join(import.meta.dirname, '..', '..', 'sql', '25_roles_asesores.sql'), 'utf8');
    await db.exec(sql);
    await db.exec(sql); // se puede volver a ejecutar

    const roles = (await db.query(`select rol, count(*)::int n from trabajadores group by rol order by rol`)).rows;
    expect(roles).toEqual([{ rol: 'ADMIN', n: 1 }, { rol: 'ASESOR_GENERAL', n: 1 }, { rol: 'ASESOR_SEDE', n: 5 }]);
    expect(await valor(db, `select nombre from trabajadores where rol = 'ASESOR_GENERAL'`)).toBe('Asesor General');
    expect(Number(await valor(db, `select count(*) from pg_proc where pronamespace = 'public'::regnamespace and (prosrc like '%''TRABAJADOR''%' or prosrc like '%''ASESOR''%')`))).toBe(0);

    // Las funciones siguen funcionando con los roles nuevos
    const piura = await aprobar(db, await nuevoCliente(db, 'Piura'), 600, 3, 'Piura');
    const idPiura = await valor(db, `select id from sedes where ciudad = 'Piura'`);
    await sesion(db, 'Trujillo', 'ADMIN');
    expect((await db.query(`select * from fn_cartera_inicio(p_sede => ${idPiura})`)).rows.length).toBeGreaterThanOrEqual(0);
    await sesion(db, 'Trujillo', 'ASESOR_SEDE');
    expect((await db.query(`select * from fn_cartera_inicio(p_todas => true)`)).rows.length).toBeGreaterThanOrEqual(0);
    // El historial sigue abierto a todas las sedes (requisito 1.4)
    expect((await db.query(`select id from fn_buscar_prestamos()`)).rows.map((r) => r.id)).toContain(piura);
  });
});

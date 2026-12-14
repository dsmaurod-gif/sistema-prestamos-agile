// sql/06_migrar_desde_v1_3.sql: una base creada con los scripts de la v1.3 (los de main antes de esta
// rama) queda igual que una instalación nueva y sus datos siguen funcionando.
// Los scripts viejos se leen del historial de git; sin ese commit (clon superficial) se omite.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { crearBase, fijarFecha, sesion, valor } from './bd.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Último commit con el esquema v1.3. */
const V1_3 = 'd6348a0';
const SCRIPTS_V1_3 = ['01_schema', '02_funciones', '03_seed_base', '08_ajustes_v1_3', '04_seed_demo', '09_demo_reiniciar', '10_fix_reporte_sede'];

const viejo = (script) => {
  try {
    return execFileSync('git', ['show', `${V1_3}:sql/${script}.sql`], { cwd: RAIZ, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
};
const hayHistorial = viejo('01_schema') !== null;
const actual = (script) => readFileSync(join(RAIZ, 'sql', `${script}.sql`), 'utf8');

const AUTH_STUB = `
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid language sql stable as
    $$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid $$;
`;

/** Columnas, restricciones y funciones del esquema public, para comparar dos bases. */
async function esquema(db) {
  const columnas = (
    await db.query(`select table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable as c
                      from information_schema.columns where table_schema = 'public' order by 1`)
  ).rows.map((r) => r.c);
  const restricciones = (
    await db.query(`select conrelid::regclass || ' ' || pg_get_constraintdef(oid) as c
                      from pg_constraint where connamespace = 'public'::regnamespace order by 1`)
  ).rows.map((r) => r.c);
  const funciones = (
    await db.query(`select p.oid::regprocedure::text as f from pg_proc p
                     where p.pronamespace = 'public'::regnamespace order by 1`)
  ).rows.map((r) => r.f);
  const triggers = (
    await db.query(`select tgrelid::regclass || ' ' || tgname as t from pg_trigger where not tgisinternal order by 1`)
  ).rows.map((r) => r.t);
  return { columnas, restricciones, funciones, triggers };
}

describe.skipIf(!hayHistorial)('migración desde la v1.3', () => {
  async function baseMigrada() {
    const db = new PGlite();
    await db.exec(AUTH_STUB);
    for (const s of SCRIPTS_V1_3) await db.exec(viejo(s));
    await db.exec(actual('06_migrar_desde_v1_3'));
    await db.exec(actual('02_funciones'));
    await db.exec(`update trabajadores set auth_user_id = gen_random_uuid() where auth_user_id is null`);
    return db;
  }

  it('deja el mismo esquema que una instalación nueva', async () => {
    const migrada = await esquema(await baseMigrada());
    const nueva = await esquema(await crearBase({ fecha: null }));
    expect(migrada.columnas).toEqual(nueva.columnas);
    expect(migrada.restricciones).toEqual(nueva.restricciones);
    expect(migrada.funciones).toEqual(nueva.funciones);
    expect(migrada.triggers).toEqual(nueva.triggers);
  });

  it('conserva los datos y permiten operar: cuotas pagadas, asesor, pagos y cartera', async () => {
    const db = await baseMigrada();
    expect(await valor(db, `select count(*)::int from clientes`)).toBeGreaterThan(0);
    expect(await valor(db, `select count(*)::int from cuotas where estado = 'PAGADA' and pagado <> cuota`)).toBe(0);
    expect(await valor(db, `select rol from trabajadores where email = 'asesor@prestamos.demo'`)).toBe('ASESOR_GENERAL');
    expect(await valor(db, `select count(*)::int from parametros where clave in ('metodo_cuota','mora_modalidad','liberacion_cupo')`)).toBe(0);

    await fijarFecha(db, '');
    await sesion(db, 'Trujillo');
    const prestamo = await valor(db, `select p.id from prestamos p join clientes c on c.id = p.cliente_id where c.dni = '70000006'`);
    const pago = await valor(db, `select fn_registrar_pago($1, 10, 'YAPE')`, [prestamo]);
    expect(await valor(db, `select (fn_comprobante($1))->>'tipo'`, [pago])).toBe('AMORTIZACION');
    await sesion(db, 'Trujillo', 'ASESOR_GENERAL');
    expect(await valor(db, `select count(distinct sede)::int from fn_cartera_inicio(p_todas => true)`)).toBeGreaterThan(1);
  });

  it('se puede volver a ejecutar sin errores', async () => {
    const db = await baseMigrada();
    await db.exec(actual('06_migrar_desde_v1_3'));
    await db.exec(actual('02_funciones'));
  });
});

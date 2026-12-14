// Base de datos de prueba: PostgreSQL embebido (PGlite) con los scripts de /sql en el orden oficial.
// Cada prueba crea su propia base, así no se pisan los datos entre casos.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Orden de ejecución en una base nueva (ver README). */
export const SCRIPTS = ['01_schema.sql', '02_funciones.sql', '03_seed_base.sql'];

// Supabase trae el esquema auth; auth.uid() lee el 'sub' del JWT de la petición, igual que allí.
const AUTH_STUB = `
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid language sql stable as
    $$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid $$;
`;

export async function crearBase({ scripts = SCRIPTS, fecha = '2026-06-15' } = {}) {
  const db = new PGlite();
  await db.exec(AUTH_STUB);
  for (const archivo of scripts) {
    await db.exec(readFileSync(join(RAIZ, 'sql', archivo), 'utf8'));
  }
  // Cada trabajador queda vinculado a un usuario de Auth (equivale a sql/05_vincular_auth.sql)
  await db.exec(`update trabajadores set auth_user_id = gen_random_uuid()`);
  if (fecha !== null) await fijarFecha(db, fecha);
  return db;
}

/** Abre la sesión (JWT) del trabajador de esa ciudad y rol; las funciones lo toman de aquí. */
export async function sesion(db, ciudad = 'Trujillo', rol = 'ASESOR_SEDE') {
  await db.query(
    `select set_config('request.jwt.claims', json_build_object('sub', t.auth_user_id)::text, false)
       from trabajadores t join sedes s on s.id = t.sede_id where s.ciudad = $1 and t.rol = $2`,
    [ciudad, rol],
  );
}

export async function fijarFecha(db, fecha) {
  await db.query(`update parametros set valor = $1 where clave = 'fecha_referencia'`, [fecha]);
}

/** Primera fila de una consulta. */
export async function uno(db, sql, params = []) {
  const r = await db.query(sql, params);
  return r.rows[0];
}

export async function valor(db, sql, params = []) {
  const fila = await uno(db, sql, params);
  return fila ? Object.values(fila)[0] : undefined;
}

export async function trabajador(db, ciudad = 'Trujillo', rol = 'ASESOR_SEDE') {
  return valor(
    db,
    `select t.id from trabajadores t join sedes s on s.id = t.sede_id where s.ciudad = $1 and t.rol = $2 limit 1`,
    [ciudad, rol],
  );
}

let dniSecuencia = 10000000;
export async function nuevoCliente(db, ciudad = 'Trujillo') {
  await sesion(db, ciudad);
  dniSecuencia += 1;
  return valor(
    db,
    `select fn_registrar_cliente($1, 'PRUEBA', 'CLIENTE TEST', '999000111', null, date '2035-12-31')`,
    [String(dniSecuencia)],
  );
}

/** Aprueba un préstamo por la vía oficial (con fecha del sistema = la fijada). */
export async function aprobar(db, cliente, monto, plazo, ciudad = 'Trujillo') {
  await sesion(db, ciudad);
  return valor(db, `select fn_aprobar_prestamo($1, $2, $3, true)`, [cliente, monto, plazo]);
}

/** Registra un pago y devuelve el id del pago. */
export async function pagar(db, prestamo, monto, medio = 'EFECTIVO', ciudad = 'Trujillo') {
  await sesion(db, ciudad);
  return valor(db, `select fn_registrar_pago($1, $2, $3)`, [prestamo, monto, medio]);
}

/** Cuotas del préstamo con saldo, mora y total pendiente calculados a la fecha del sistema. */
export async function cuotas(db, prestamo) {
  return (await db.query(`select * from fn_cuotas_prestamo($1) order by numero`, [prestamo])).rows;
}

/** Número a 2 decimales (numeric de Postgres llega como texto). */
export const n = (v) => Math.round(Number(v) * 100) / 100;

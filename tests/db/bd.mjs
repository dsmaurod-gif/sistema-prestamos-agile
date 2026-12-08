// Base de datos de prueba: PostgreSQL embebido (PGlite) con los scripts de /sql en el orden oficial.
// Cada prueba crea su propia base, así no se pisan los datos entre casos.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Orden de ejecución en una base nueva (ver README). */
export const SCRIPTS = ['01_schema.sql', '02_funciones.sql', '03_seed_base.sql'];

// Supabase trae el esquema auth; aquí se simula auth.uid() leyendo la sesión de la prueba.
const AUTH_STUB = `
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('prueba.uid', true), '')::uuid $$;
`;

export async function crearBase({ scripts = SCRIPTS, fecha = '2026-06-15' } = {}) {
  const db = new PGlite();
  await db.exec(AUTH_STUB);
  for (const archivo of scripts) {
    await db.exec(readFileSync(join(RAIZ, 'sql', archivo), 'utf8'));
  }
  if (fecha !== null) await fijarFecha(db, fecha);
  return db;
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

export async function trabajador(db, ciudad = 'Trujillo', rol = 'TRABAJADOR') {
  return valor(
    db,
    `select t.id from trabajadores t join sedes s on s.id = t.sede_id where s.ciudad = $1 and t.rol = $2 limit 1`,
    [ciudad, rol],
  );
}

let dniSecuencia = 10000000;
export async function nuevoCliente(db, ciudad = 'Trujillo') {
  const t = await trabajador(db, ciudad);
  dniSecuencia += 1;
  return valor(
    db,
    `select fn_registrar_cliente($1, 'PRUEBA', 'CLIENTE TEST', '999000111', null, $2, date '2035-12-31')`,
    [String(dniSecuencia), t],
  );
}

/** Aprueba un préstamo por la vía oficial (con fecha del sistema = la fijada). */
export async function aprobar(db, cliente, monto, plazo, ciudad = 'Trujillo') {
  const t = await trabajador(db, ciudad);
  return valor(db, `select fn_aprobar_prestamo($1, $2, $3, $4, true)`, [cliente, monto, plazo, t]);
}

/** Registra un pago y devuelve el id del pago. */
export async function pagar(db, prestamo, monto, medio = 'EFECTIVO', ciudad = 'Trujillo') {
  const t = await trabajador(db, ciudad);
  return valor(db, `select fn_registrar_pago($1, $2, $3, $4)`, [prestamo, monto, medio, t]);
}

/** Cuotas del préstamo con saldo, mora y total pendiente calculados a la fecha del sistema. */
export async function cuotas(db, prestamo) {
  return (await db.query(`select * from fn_cuotas_prestamo($1) order by numero`, [prestamo])).rows;
}

/** Número a 2 decimales (numeric de Postgres llega como texto). */
export const n = (v) => Math.round(Number(v) * 100) / 100;

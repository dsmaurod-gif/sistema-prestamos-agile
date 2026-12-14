// Despliegue local desechable para pruebas reales (E2E y de API) sin Docker:
//   PostgreSQL 17 (embedded-postgres)  ->  PostgREST (binario oficial)  ->  pasarela :54421
// La pasarela expone las mismas rutas que usa supabase-js: /auth/v1 (login con contraseña y JWT
// HS256, como Supabase Auth) y /rest/v1 (reenviada a PostgREST). Los roles anon/authenticated y
// sus privilegios por defecto replican los de un proyecto Supabase nuevo.
// Uso: node scripts/local/entorno-local.mjs   (Ctrl+C para detener; los datos se borran)
import { createServer, request } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { CONTRASENA_DEMO, firmarJwt, JWT_SECRET, LLAVE_ANON, PUERTOS, verificarJwt } from './config.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOCAL = join(RAIZ, '.local');
const VERSION_POSTGREST = 'v16.7';
const SCRIPTS_SQL = ['01_schema.sql', '02_funciones.sql', '03_seed_base.sql', '04_seed_demo.sql', '15_boleta.sql', '16_pago_con_voucher.sql', '18_transferencias.sql', '19_lectura_ia_voucher.sql', '20_transferencia_directa.sql', '27_operacion_solo_digitos.sql'];

// Lo que Supabase ya trae en un proyecto nuevo (roles, auth.uid() y privilegios por defecto).
const BASE_SUPABASE = `
  create role anon nologin noinherit;
  create role authenticated nologin noinherit;
  create role authenticator login noinherit password 'authenticator';
  grant anon, authenticated to authenticator;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text unique not null, encrypted_password text not null);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                           nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

const log = (...m) => console.log('[entorno-local]', ...m);

async function descargarPostgrest() {
  const windows = process.platform === 'win32';
  const exe = join(LOCAL, 'postgrest', windows ? 'postgrest.exe' : 'postgrest');
  if (existsSync(exe)) return exe;
  mkdirSync(join(LOCAL, 'postgrest'), { recursive: true });
  const archivo = windows ? `postgrest-${VERSION_POSTGREST}-windows-x86-64.zip` : `postgrest-${VERSION_POSTGREST}-linux-static-x86-64.tar.xz`;
  log(`descargando ${archivo}…`);
  const r = await fetch(`https://github.com/PostgREST/postgrest/releases/download/${VERSION_POSTGREST}/${archivo}`);
  if (!r.ok) throw new Error(`No se pudo descargar PostgREST (${r.status})`);
  const destino = join(LOCAL, 'postgrest', archivo);
  writeFileSync(destino, Buffer.from(await r.arrayBuffer()));
  // En Windows se usa el tar del sistema (bsdtar): el de Git Bash toma 'C:' como un host remoto
  const tar = windows ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-xf', destino, '-C', join(LOCAL, 'postgrest')]);
  return exe;
}

const hashContrasena = (clave) => {
  const sal = randomUUID();
  return `${sal}:${scryptSync(clave, sal, 32).toString('hex')}`;
};
const contrasenaValida = (clave, guardada) => {
  const [sal, hash] = guardada.split(':');
  return timingSafeEqual(scryptSync(clave, sal, 32), Buffer.from(hash, 'hex'));
};

async function iniciarBase() {
  const dir = join(LOCAL, 'pg');
  rmSync(dir, { recursive: true, force: true });
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port: PUERTOS.postgres, persistent: false, onLog: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('prestamos');
  const db = pg.getPgClient('prestamos');
  await db.connect();
  await db.query(BASE_SUPABASE);
  for (const archivo of SCRIPTS_SQL) {
    await db.query(readFileSync(join(RAIZ, 'sql', archivo), 'utf8'));
  }
  // Usuarios de Auth para cada trabajador (equivale a sql/05_vincular_auth.sql en Supabase)
  const { rows } = await db.query('select id, email from trabajadores');
  for (const t of rows) {
    const { rows: [u] } = await db.query('insert into auth.users (email, encrypted_password) values ($1, $2) returning id', [t.email, hashContrasena(CONTRASENA_DEMO)]);
    await db.query('update trabajadores set auth_user_id = $1 where id = $2', [u.id, t.id]);
  }
  log(`PostgreSQL listo en :${PUERTOS.postgres} con ${rows.length} usuarios (contraseña ${CONTRASENA_DEMO})`);
  return { pg, db };
}

function iniciarPostgrest(exe) {
  // En Windows PostgREST necesita libpq.dll: se toma de los binarios de embedded-postgres
  const binPg = join(RAIZ, 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin');
  const sep = process.platform === 'win32' ? ';' : ':';
  const proceso = spawn(exe, [], {
    env: {
      ...process.env,
      PATH: `${binPg}${sep}${process.env.PATH ?? process.env.Path ?? ''}`,
      PGRST_DB_URI: `postgres://authenticator:authenticator@127.0.0.1:${PUERTOS.postgres}/prestamos`,
      PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_JWT_SECRET: JWT_SECRET,
      PGRST_SERVER_PORT: String(PUERTOS.postgrest),
      PGRST_SERVER_HOST: '127.0.0.1',
      PGRST_LOG_LEVEL: 'warn',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  return proceso;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
  'access-control-allow-headers': 'authorization,apikey,content-type,x-client-info,prefer,accept,accept-profile,content-profile,range,x-supabase-api-version',
  'access-control-expose-headers': 'content-range,content-profile',
};

const responder = (res, estado, cuerpo) => {
  res.writeHead(estado, { ...CORS, 'content-type': 'application/json' });
  res.end(cuerpo === undefined ? '' : JSON.stringify(cuerpo));
};

const leerCuerpo = (req) =>
  new Promise((ok) => {
    const partes = [];
    req.on('data', (p) => partes.push(p));
    req.on('end', () => ok(Buffer.concat(partes)));
  });

function sesionPara(usuario) {
  const ahora = Math.floor(Date.now() / 1000);
  const user = { id: usuario.id, aud: 'authenticated', role: 'authenticated', email: usuario.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
  const access_token = firmarJwt({ sub: usuario.id, email: usuario.email, role: 'authenticated', aud: 'authenticated', iat: ahora, exp: ahora + 3600 });
  return { access_token, token_type: 'bearer', expires_in: 3600, expires_at: ahora + 3600, refresh_token: `${usuario.id}.${randomUUID()}`, user };
}

function iniciarPasarela(db) {
  const errorCredenciales = { error: 'invalid_grant', error_description: 'Invalid login credentials', code: 'invalid_credentials', msg: 'Invalid login credentials' };
  return createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return responder(res, 204);
    const url = new URL(req.url, 'http://x');
    try {
      // Solo en este entorno local: deja los datos de ejemplo en un estado conocido para las pruebas.
      // { fecha: 'AAAA-MM-DD' | '' } fija la fecha del sistema antes de cargar sql/04 (sus fechas son relativas).
      if (url.pathname === '/local/reiniciar' && req.method === 'POST') {
        const { fecha = '' } = JSON.parse((await leerCuerpo(req)).toString() || '{}');
        await db.query(`update parametros set valor = $1 where clave = 'fecha_referencia'`, [fecha]);
        await db.query(readFileSync(join(RAIZ, 'sql', '04_seed_demo.sql'), 'utf8'));
        return responder(res, 200, { ok: true, fecha });
      }
      if (url.pathname === '/auth/v1/token') {
        const cuerpo = JSON.parse((await leerCuerpo(req)).toString() || '{}');
        if (url.searchParams.get('grant_type') === 'password') {
          const { rows: [u] } = await db.query('select id, email, encrypted_password from auth.users where lower(email) = lower($1)', [cuerpo.email ?? '']);
          if (!u || !contrasenaValida(String(cuerpo.password ?? ''), u.encrypted_password)) return responder(res, 400, errorCredenciales);
          return responder(res, 200, sesionPara(u));
        }
        if (url.searchParams.get('grant_type') === 'refresh_token') {
          const id = String(cuerpo.refresh_token ?? '').split('.')[0];
          const { rows: [u] } = await db.query('select id, email from auth.users where id::text = $1', [id]);
          return u ? responder(res, 200, sesionPara(u)) : responder(res, 400, errorCredenciales);
        }
        return responder(res, 400, { error: 'unsupported_grant_type' });
      }
      if (url.pathname === '/auth/v1/user') {
        const p = verificarJwt((req.headers.authorization ?? '').replace(/^Bearer /, ''));
        if (!p?.sub) return responder(res, 401, { code: 401, msg: 'invalid JWT' });
        return responder(res, 200, { id: p.sub, aud: 'authenticated', role: 'authenticated', email: p.email, app_metadata: {}, user_metadata: {} });
      }
      if (url.pathname === '/auth/v1/logout') return responder(res, 204);
      if (url.pathname.startsWith('/rest/v1/')) {
        const cuerpo = await leerCuerpo(req);
        const cabeceras = { ...req.headers, host: `127.0.0.1:${PUERTOS.postgrest}` };
        delete cabeceras.apikey;
        // Sin sesión, supabase-js envía la llave pública como Bearer: PostgREST la trata como anon.
        const proxy = request(
          { host: '127.0.0.1', port: PUERTOS.postgrest, method: req.method, path: url.pathname.slice('/rest/v1'.length) + url.search, headers: cabeceras },
          (r) => {
            res.writeHead(r.statusCode ?? 502, { ...r.headers, ...CORS });
            r.pipe(res);
          },
        );
        proxy.on('error', (e) => responder(res, 502, { message: `PostgREST no disponible: ${e.message}` }));
        proxy.end(cuerpo);
        return;
      }
      responder(res, 404, { message: 'Ruta no encontrada' });
    } catch (e) {
      responder(res, 500, { message: String(e) });
    }
  }).listen(PUERTOS.api, '127.0.0.1', () =>
    log(`API (Supabase local) en http://127.0.0.1:${PUERTOS.api} · llave pública: ${LLAVE_ANON}`),
  );
}

async function esperarPostgrest() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PUERTOS.postgrest}/`);
      if (r.status < 500) return;
    } catch {
      /* aún arrancando */
    }
    await new Promise((ok) => setTimeout(ok, 500));
  }
  throw new Error('PostgREST no arrancó');
}

const exe = await descargarPostgrest();
const { pg, db } = await iniciarBase();
const postgrest = iniciarPostgrest(exe);
await esperarPostgrest();
const pasarela = iniciarPasarela(db);
log('listo');

const detener = async () => {
  pasarela.close();
  postgrest.kill();
  await db.end().catch(() => {});
  await pg.stop().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', detener);
process.on('SIGTERM', detener);
// Las pruebas lo arrancan con un canal IPC: en Windows SIGTERM no deja limpiar y PostgreSQL quedaría huérfano
process.on('message', (m) => m === 'detener' && detener());

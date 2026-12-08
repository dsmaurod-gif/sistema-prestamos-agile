// Prepara el Supabase local (Docker, `npx supabase start`) para probar contra los servicios reales:
// reinicia la base, ejecuta sql/01-05, crea los usuarios en Supabase Auth y guarda la URL y la
// llave pública en .local/supabase.json. Uso: npm run supabase:preparar
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { CONTRASENA_DEMO } from './local/config.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ARCHIVO_DESTINO = join(RAIZ, '.local', 'supabase.json');
const sql = (archivo) => readFileSync(join(RAIZ, 'sql', archivo), 'utf8');

/** Ejecuta la CLI de Supabase del proyecto (los argumentos son fijos, no vienen del usuario). */
function supabase(...args) {
  return execSync(`npx supabase ${args.join(' ')}`, { cwd: RAIZ, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

/** URL de la API, llaves y conexión a la base del Supabase local en marcha. */
export function estado() {
  const e = JSON.parse(supabase('status', '-o', 'json'));
  return {
    url: e.API_URL,
    llave: e.ANON_KEY ?? e.PUBLISHABLE_KEY,
    llaveServicio: e.SERVICE_ROLE_KEY ?? e.SECRET_KEY,
    db: e.DB_URL,
  };
}

/** Fija la fecha simulada y vuelve a cargar los datos de ejemplo (sql/04). */
export async function reiniciarDatos(db, fecha = '') {
  const cliente = new pg.Client({ connectionString: db });
  await cliente.connect();
  try {
    await cliente.query(`update parametros set valor = $1 where clave = 'fecha_referencia'`, [fecha]);
    await cliente.query(sql('04_seed_demo.sql'));
  } finally {
    await cliente.end();
  }
}

async function preparar() {
  console.log('[supabase] reiniciando la base local…');
  supabase('db', 'reset', '--local', '--no-seed');
  const e = estado();

  const cliente = new pg.Client({ connectionString: e.db });
  await cliente.connect();
  for (const archivo of ['01_schema.sql', '02_funciones.sql', '03_seed_base.sql', '04_seed_demo.sql']) {
    console.log(`[supabase] ${archivo}`);
    await cliente.query(sql(archivo));
  }

  // Usuarios de Supabase Auth (API de administración de GoTrue), uno por trabajador
  const { rows } = await cliente.query('select email from trabajadores order by email');
  for (const { email } of rows) {
    const r = await fetch(`${e.url}/auth/v1/admin/users`, {
      method: 'POST',
      headers: { apikey: e.llaveServicio, Authorization: `Bearer ${e.llaveServicio}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: CONTRASENA_DEMO, email_confirm: true }),
    });
    if (!r.ok && r.status !== 422) throw new Error(`No se pudo crear ${email} en Auth: ${r.status} ${await r.text()}`);
  }
  console.log('[supabase] 05_vincular_auth.sql');
  await cliente.query(sql('05_vincular_auth.sql'));
  const { rows: sinVinculo } = await cliente.query('select email from trabajadores where auth_user_id is null');
  await cliente.end();
  if (sinVinculo.length) throw new Error(`Trabajadores sin usuario de Auth: ${sinVinculo.map((t) => t.email).join(', ')}`);

  mkdirSync(dirname(ARCHIVO_DESTINO), { recursive: true });
  writeFileSync(ARCHIVO_DESTINO, JSON.stringify({ url: e.url, llave: e.llave, db: e.db }, null, 2));
  console.log(`[supabase] listo: ${e.url} (${rows.length} usuarios, contraseña ${CONTRASENA_DEMO})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  preparar().catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exit(1);
  });
}

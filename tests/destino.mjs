// Contra qué backend corren las pruebas de API y E2E:
//   (por defecto)              entorno local sin Docker (npm run local)
//   PRUEBAS_DESTINO=supabase   Supabase local en Docker, preparado con npm run supabase:preparar
import { existsSync, readFileSync } from 'node:fs';
import { LLAVE_ANON as LLAVE_LOCAL, URL_API as URL_LOCAL } from '../scripts/local/config.mjs';
import { ARCHIVO_DESTINO, reiniciarDatos } from '../scripts/supabase-local.mjs';

export const ES_SUPABASE = process.env.PRUEBAS_DESTINO === 'supabase';

function leerSupabase() {
  if (!existsSync(ARCHIVO_DESTINO)) {
    throw new Error('Falta .local/supabase.json: ejecuta "npx supabase start" y "npm run supabase:preparar".');
  }
  return JSON.parse(readFileSync(ARCHIVO_DESTINO, 'utf8'));
}
const supabase = ES_SUPABASE ? leerSupabase() : null;

export const URL_API = supabase?.url ?? URL_LOCAL;
export const LLAVE_ANON = supabase?.llave ?? LLAVE_LOCAL;

/** Fija la fecha del sistema y vuelve a cargar los datos de ejemplo. */
export async function reiniciar(fecha) {
  if (supabase) return reiniciarDatos(supabase.db, fecha);
  const r = await fetch(`${URL_LOCAL}/local/reiniciar`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fecha }),
  });
  if (!r.ok) throw new Error(`No se pudo reiniciar el entorno local: ${r.status}`);
}

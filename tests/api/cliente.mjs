// Cliente HTTP mínimo con las mismas rutas y cabeceras que usa supabase-js.
import { CONTRASENA_DEMO } from '../../scripts/local/config.mjs';
import { LLAVE_ANON, URL_API } from '../destino.mjs';

export async function sesion(email) {
  const r = await fetch(`${URL_API}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: LLAVE_ANON, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: CONTRASENA_DEMO }),
  });
  if (!r.ok) throw new Error(`login ${email}: ${r.status}`);
  return (await r.json()).access_token;
}

/** Petición a /rest/v1 como anónimo (token = null) o con la sesión indicada. */
export async function rest(token, ruta, { method = 'GET', body } = {}) {
  const r = await fetch(`${URL_API}/rest/v1/${ruta}`, {
    method,
    headers: {
      apikey: LLAVE_ANON,
      Authorization: `Bearer ${token ?? LLAVE_ANON}`,
      'content-type': 'application/json',
      Prefer: 'return=representation',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const texto = await r.text();
  return { status: r.status, datos: texto ? JSON.parse(texto) : null };
}

export const rpc = (token, funcion, params = {}) => rest(token, `rpc/${funcion}`, { method: 'POST', body: params });

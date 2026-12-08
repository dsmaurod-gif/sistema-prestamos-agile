// Configuración compartida del entorno local (backend de pruebas) y de las pruebas E2E.
import { createHmac } from 'node:crypto';

// 5442x: no chocan con un Supabase local de Docker (5432x por defecto; el de este proyecto usa 5532x)
export const PUERTOS = { postgres: 54429, postgrest: 54422, api: 54421, web: 4200 };
export const URL_API = `http://127.0.0.1:${PUERTOS.api}`;
export const URL_WEB = `http://localhost:${PUERTOS.web}`;

// Secreto SOLO para el entorno local desechable (no es ninguna llave de Supabase real).
export const JWT_SECRET = 'entorno-local-de-pruebas-no-usar-en-produccion-0123456789';
export const CONTRASENA_DEMO = 'Demo1234!';

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

/** Firma un JWT HS256 (mismo formato que Supabase Auth). */
export function firmarJwt(payload) {
  const cabecera = b64({ alg: 'HS256', typ: 'JWT' });
  const cuerpo = b64(payload);
  const firma = createHmac('sha256', JWT_SECRET).update(`${cabecera}.${cuerpo}`).digest('base64url');
  return `${cabecera}.${cuerpo}.${firma}`;
}

export function verificarJwt(token) {
  const [cabecera, cuerpo, firma] = String(token).split('.');
  if (!firma) return null;
  const esperada = createHmac('sha256', JWT_SECRET).update(`${cabecera}.${cuerpo}`).digest('base64url');
  if (esperada !== firma) return null;
  const payload = JSON.parse(Buffer.from(cuerpo, 'base64url').toString('utf8'));
  return payload.exp && payload.exp * 1000 < Date.now() ? null : payload;
}

/** Llave pública (rol anon) del entorno local. */
export const LLAVE_ANON = firmarJwt({ role: 'anon', iss: 'entorno-local', iat: 1767225600, exp: 2524608000 });

// Pegamento HTTP de las Edge Functions (Deno): CORS, JSON y lectura de variables de entorno.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { ErrorCobro, type Dependencias, ErrorMercadoPago, type Rpc } from './cobros.ts';
import { ErrorIdentidad } from './identidad.ts';
import { ErrorLectura } from './lectura-voucher.ts';

export const CABECERAS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};

export const json = (cuerpo: unknown, estado = 200) => new Response(JSON.stringify(cuerpo), { status: estado, headers: CABECERAS });

const variable = (nombre: string): string => {
  const valor = Deno.env.get(nombre);
  if (!valor) throw new Error(`Falta la variable ${nombre} en la Edge Function.`);
  return valor;
};

/** Dependencias reales. Con `autorizacion` la base de datos corre con la sesión del trabajador. */
export function dependencias(autorizacion?: string | null): Dependencias {
  const url = variable('SUPABASE_URL');
  const llave = Deno.env.get('SUPABASE_ANON_KEY') ?? variable('SUPABASE_PUBLISHABLE_KEY');
  const db = createClient(url, llave, {
    auth: { persistSession: false },
    global: autorizacion ? { headers: { Authorization: autorizacion } } : {},
  });
  const rpc: Rpc = async (funcion, args) => {
    const { data, error } = await db.rpc(funcion, args);
    if (error) throw new ErrorCobro(error.message, 400);
    return data;
  };
  return {
    rpc,
    fetch,
    accessToken: variable('MP_ACCESS_TOKEN'),
    publicKey: variable('MP_PUBLIC_KEY'),
    secreto: variable('COBRO_SECRET'),
  };
}

/** Responde con CORS, convierte los errores conocidos en mensajes en español y nunca filtra detalles internos. */
export async function atender(req: Request, accion: (cuerpo: Record<string, unknown>) => Promise<unknown>): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CABECERAS });
  if (req.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  try {
    const cuerpo = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return json(await accion(cuerpo));
  } catch (e) {
    if (e instanceof ErrorCobro || e instanceof ErrorMercadoPago || e instanceof ErrorLectura || e instanceof ErrorIdentidad) return json({ error: e.message }, e.estadoHttp);
    console.error('Error inesperado en la Edge Function:', e instanceof Error ? e.name : 'desconocido');
    return json({ error: 'No se pudo completar la operación. Intente nuevamente.' }, 500);
  }
}

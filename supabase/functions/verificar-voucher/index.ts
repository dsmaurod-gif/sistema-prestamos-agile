// Verifica con IA (Gemini) el voucher de una transferencia ANTES de registrarla. Requiere la sesión del trabajador.
// Secretos: GEMINI_API_KEY (obligatorio). Opcional: GEMINI_MODEL (por defecto gemini-3.5-flash-lite).
// SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY los inyecta Supabase.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { atender } from '../_compartido/http.ts';
import { ErrorLectura, type Rpc, verificarVoucher } from '../_compartido/lectura-voucher.ts';

const variable = (nombre: string): string => {
  const valor = Deno.env.get(nombre);
  if (!valor) throw new Error(`Falta la variable ${nombre} en la Edge Function.`);
  return valor;
};

const cliente = (llave: string, autorizacion?: string): Rpc => {
  const db = createClient(variable('SUPABASE_URL'), llave, {
    auth: { persistSession: false },
    global: autorizacion ? { headers: { Authorization: autorizacion } } : {},
  });
  return async (funcion, args) => {
    const { data, error } = await db.rpc(funcion, args);
    if (error) throw new ErrorLectura(error.message, 400);
    return data;
  };
};

Deno.serve((req) =>
  atender(req, (cuerpo) => {
    const autorizacion = req.headers.get('Authorization');
    if (!autorizacion) throw new ErrorLectura('Inicie sesión para continuar.', 401);
    const llaveAnon = Deno.env.get('SUPABASE_ANON_KEY') ?? variable('SUPABASE_PUBLISHABLE_KEY');
    return verificarVoucher(cuerpo, {
      rpcUsuario: cliente(llaveAnon, autorizacion),
      rpcServicio: cliente(variable('SUPABASE_SERVICE_ROLE_KEY')),
      fetch,
      apiKey: variable('GEMINI_API_KEY'),
      modelo: Deno.env.get('GEMINI_MODEL') ?? 'gemini-3.5-flash-lite',
    });
  }),
);

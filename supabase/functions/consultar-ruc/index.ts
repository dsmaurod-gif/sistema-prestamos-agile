// Consulta de RUC (SUNAT). Entrada: POST { "ruc": "20601030013" } · Salida: { existe, ruc, razon_social, estado, condicion } | { existe: false } | { error }
// Secret: PERU_API_TOKEN (proveedor decolecta).
import { atender } from '../_compartido/http.ts';
import { consultarRuc } from '../_compartido/identidad.ts';

Deno.serve((req) => atender(req, (cuerpo) => consultarRuc(cuerpo, { fetch, token: Deno.env.get('PERU_API_TOKEN') })));

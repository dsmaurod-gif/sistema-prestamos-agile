// Consulta de DNI (RENIEC). Entrada: POST { "dni": "12345678" } · Salida: { existe, nombres, apellidos } | { existe: false } | { error }
// Secret: PERU_API_TOKEN (proveedor decolecta).
import { atender } from '../_compartido/http.ts';
import { consultarDni } from '../_compartido/identidad.ts';

Deno.serve((req) => atender(req, (cuerpo) => consultarDni(cuerpo, { fetch, token: Deno.env.get('PERU_API_TOKEN') })));

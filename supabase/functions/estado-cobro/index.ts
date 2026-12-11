// Pantalla del trabajador: confirma con Mercado Pago el pago de su cobro y lo registra.
// La sesión del trabajador viaja en Authorization; sin ella la base de datos rechaza la consulta.
import { estadoCobro } from '../_compartido/cobros.ts';
import { atender, dependencias } from '../_compartido/http.ts';

Deno.serve((req) => atender(req, (cuerpo) => estadoCobro(cuerpo, dependencias(req.headers.get('Authorization')))));

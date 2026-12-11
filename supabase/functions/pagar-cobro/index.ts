// Página pública del cliente: paga un cobro con QR usando su celular y el código de la app Yape.
// Sin sesión (el cliente no es usuario): el token del cobro es lo que autoriza.
import { pagarCobro } from '../_compartido/cobros.ts';
import { atender, dependencias } from '../_compartido/http.ts';

Deno.serve((req) => atender(req, (cuerpo) => pagarCobro(cuerpo, dependencias())));

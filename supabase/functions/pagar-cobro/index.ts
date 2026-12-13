// Página pública del cliente: paga un cobro con QR: con Yape (celular y código) o con tarjeta (formulario seguro de Mercado Pago).
// Sin sesión (el cliente no es usuario): el token del cobro es lo que autoriza.
import { procesarPago } from '../_compartido/cobros.ts';
import { atender, dependencias } from '../_compartido/http.ts';

Deno.serve((req) => atender(req, (cuerpo) => procesarPago(cuerpo, dependencias())));

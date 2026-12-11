// Lógica de los cobros con QR de Yape. Pura: recibe la base de datos (`rpc`), Mercado Pago y el secreto,
// así se prueba sin Deno. La Edge Function solo las conecta (ver pagar-cobro/index.ts y estado-cobro/index.ts).
import {
  centimos,
  crearPagoYape,
  crearTokenYape,
  ErrorMercadoPago,
  type Fetch,
  mensajeRechazo,
  obtenerPago,
} from './mercadopago.ts';

export type Rpc = (funcion: string, args: Record<string, unknown>) => Promise<unknown>;

export interface Dependencias {
  rpc: Rpc;
  fetch: Fetch;
  accessToken: string;
  publicKey: string;
  secreto: string;
}

/** Error con un código HTTP y un mensaje que se muestra tal cual al usuario. */
export class ErrorCobro extends Error {
  constructor(
    mensaje: string,
    readonly estadoHttp = 400,
  ) {
    super(mensaje);
  }
}

const fila = <T>(datos: unknown): T | undefined => (Array.isArray(datos) ? (datos[0] as T | undefined) : (datos as T));

interface CobroPublico {
  id: string;
  numero: number | string;
  monto: number | string;
  estado: string;
  mp_payment_id: string | null;
}

const MENSAJE_ESTADO: Record<string, string> = {
  EXPIRADO: 'El cobro venció. Pida al trabajador que genere uno nuevo.',
  REGISTRADO: 'Este cobro ya fue pagado.',
  CANCELADO: 'Este cobro fue cancelado.',
};

const CELULAR = /^9\d{8}$/;
const OTP = /^\d{6}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TOKEN = /^[0-9a-f]{64}$/;

export interface ResultadoPago {
  estado: 'APROBADO' | 'RECHAZADO' | 'EN_PROCESO';
  mensaje: string;
}

/** Lo que hace la página del cliente: paga el cobro con su celular y el código de la app Yape. */
export async function pagarCobro(
  entrada: { token?: unknown; celular?: unknown; otp?: unknown; email?: unknown },
  d: Dependencias,
): Promise<ResultadoPago> {
  const { token, celular, otp, email } = entrada;
  if (typeof token !== 'string' || !TOKEN.test(token)) throw new ErrorCobro('El enlace de pago no es válido.', 404);
  if (typeof celular !== 'string' || !CELULAR.test(celular)) throw new ErrorCobro('Ingrese su celular de Yape (9 dígitos).');
  if (typeof otp !== 'string' || !OTP.test(otp)) throw new ErrorCobro('Ingrese el código de 6 dígitos de la app Yape.');
  if (typeof email !== 'string' || !EMAIL.test(email)) throw new ErrorCobro('Ingrese un correo electrónico válido.');

  const cobro = fila<CobroPublico>(await d.rpc('fn_cobro_publico', { p_token: token }));
  if (!cobro) throw new ErrorCobro('El enlace de pago no es válido.', 404);
  if (cobro.estado !== 'PENDIENTE') throw new ErrorCobro(MENSAJE_ESTADO[cobro.estado] ?? 'El cobro no está disponible.', 409);

  // Un cobro con un pago aprobado o en proceso no se cobra otra vez; uno rechazado sí se puede reintentar.
  if (cobro.mp_payment_id) {
    const previo = await obtenerPago(d.fetch, d.accessToken, cobro.mp_payment_id);
    if (previo.status === 'approved') throw new ErrorCobro('Este cobro ya fue pagado.', 409);
    if (previo.status === 'in_process' || previo.status === 'pending') {
      throw new ErrorCobro('Su pago anterior sigue en proceso. Espere unos segundos.', 409);
    }
  }

  const tokenYape = await crearTokenYape(d.fetch, d.publicKey, celular, otp);
  const pago = await crearPagoYape(d.fetch, d.accessToken, {
    token: tokenYape,
    monto: Number(cobro.monto), // sale de la base de datos: el cliente no puede cambiarlo
    referencia: cobro.id,
    descripcion: `Pago de préstamo - cobro N.° ${cobro.numero}`,
    email,
  });
  await d.rpc('fn_cobro_asociar_pago', { p_token: token, p_secreto: d.secreto, p_mp_payment_id: String(pago.id) });

  if (pago.status === 'approved') return { estado: 'APROBADO', mensaje: 'Pago realizado. Ya puede cerrar esta página.' };
  if (pago.status === 'in_process' || pago.status === 'pending') {
    return { estado: 'EN_PROCESO', mensaje: 'Su pago está en proceso. El trabajador lo confirmará en unos segundos.' };
  }
  return { estado: 'RECHAZADO', mensaje: mensajeRechazo(pago.status_detail) };
}

interface CobroTrabajador {
  id: string;
  monto: number | string;
  estado: string;
  vence_en: string;
  pago_id: string | null;
  mp_payment_id: string | null;
}

export interface ResultadoEstado {
  estado: 'PENDIENTE' | 'REGISTRADO' | 'CANCELADO' | 'EXPIRADO';
  pago_id?: string;
  intento?: 'RECHAZADO' | 'EN_PROCESO';
  mensaje?: string;
}

/**
 * Lo que consulta la pantalla del trabajador: confirma con Mercado Pago (no con el navegador) que el pago del
 * cobro fue aprobado, por el monto exacto y para ESTE cobro, y recién entonces registra el pago.
 * `rpc` corre con la sesión del trabajador.
 */
export async function estadoCobro(entrada: { cobro?: unknown }, d: Dependencias): Promise<ResultadoEstado> {
  if (typeof entrada.cobro !== 'string' || !/^[0-9a-f-]{36}$/.test(entrada.cobro)) throw new ErrorCobro('Cobro no válido.');
  const cobro = fila<CobroTrabajador>(await d.rpc('fn_cobro_obtener', { p_cobro: entrada.cobro }));
  if (!cobro) throw new ErrorCobro('Cobro no encontrado.', 404);

  if (cobro.estado === 'REGISTRADO') return { estado: 'REGISTRADO', pago_id: cobro.pago_id ?? undefined };
  if (cobro.estado === 'CANCELADO') return { estado: 'CANCELADO' };

  if (cobro.mp_payment_id) {
    const pago = await obtenerPago(d.fetch, d.accessToken, cobro.mp_payment_id);
    if (pago.status === 'approved') {
      const coincide =
        pago.external_reference === cobro.id &&
        pago.payment_method_id === 'yape' &&
        centimos(pago.transaction_amount ?? 0) === centimos(cobro.monto);
      if (!coincide) throw new ErrorCobro('El pago aprobado no coincide con el cobro. No se registró.', 409);
      const pagoId = (await d.rpc('fn_cobro_registrar', {
        p_cobro: cobro.id,
        p_secreto: d.secreto,
        p_mp_payment_id: String(pago.id),
        p_mp_monto: Number(pago.transaction_amount),
      })) as string;
      return { estado: 'REGISTRADO', pago_id: pagoId };
    }
    if (pago.status === 'in_process' || pago.status === 'pending') return { estado: 'PENDIENTE', intento: 'EN_PROCESO' };
    if (cobro.estado === 'PENDIENTE') {
      return { estado: 'PENDIENTE', intento: 'RECHAZADO', mensaje: mensajeRechazo(pago.status_detail) };
    }
  }
  return { estado: cobro.estado === 'EXPIRADO' ? 'EXPIRADO' : 'PENDIENTE' };
}

export { ErrorMercadoPago };

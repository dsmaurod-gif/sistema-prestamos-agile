// Lógica de los cobros con QR de Yape. Pura: recibe la base de datos (`rpc`), Mercado Pago y el secreto,
// así se prueba sin Deno. La Edge Function solo las conecta (ver pagar-cobro/index.ts y estado-cobro/index.ts).
import {
  centimos,
  crearPagoTarjeta,
  crearPagoYape,
  crearTokenYape,
  type DatosTarjeta,
  ErrorMercadoPago,
  type Fetch,
  mensajeRechazo,
  obtenerPago,
  type PagoMP,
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
  /** Falta en bases anteriores al script 14: ahí todos los cobros son de Yape. */
  medio?: Medio;
}

export type Medio = 'YAPE' | 'TRANSFERENCIA';

/** ¿El pago aprobado de Mercado Pago es de ESTE cobro, por el monto exacto y del medio correcto? */
function pagoCoincide(cobro: { id: string; monto: number | string; medio?: Medio }, pago: PagoMP): boolean {
  const medioOk =
    (cobro.medio ?? 'YAPE') === 'YAPE'
      ? pago.payment_method_id === 'yape'
      : pago.payment_type_id === 'credit_card' || pago.payment_type_id === 'debit_card';
  return pago.external_reference === cobro.id && medioOk && centimos(pago.transaction_amount ?? 0) === centimos(cobro.monto);
}

const MENSAJE_ESTADO: Record<string, string> = {
  EXPIRADO: 'El cobro venció. Pida al trabajador que genere uno nuevo.',
  REGISTRADO: 'Este cobro ya fue pagado.',
  CANCELADO: 'Este cobro fue cancelado.',
};

const CELULAR = /^\d{9}$/;
const OTP = /^\d{6}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TOKEN = /^[0-9a-f]{64}$/;

export interface ResultadoPago {
  estado: 'APROBADO' | 'RECHAZADO' | 'EN_PROCESO';
  mensaje: string;
}

/**
 * Un cobro se puede pagar si existe, sigue pendiente, es del medio que se intenta y no tiene un pago aprobado o en
 * proceso (uno rechazado sí se puede reintentar).
 */
async function cobroPagable(token: string, medio: Medio, d: Dependencias): Promise<CobroPublico> {
  const cobro = fila<CobroPublico>(await d.rpc('fn_cobro_publico', { p_token: token }));
  if (!cobro) throw new ErrorCobro('El enlace de pago no es válido.', 404);
  if (cobro.estado !== 'PENDIENTE') throw new ErrorCobro(MENSAJE_ESTADO[cobro.estado] ?? 'El cobro no está disponible.', 409);
  if ((cobro.medio ?? 'YAPE') !== medio) {
    throw new ErrorCobro(medio === 'YAPE' ? 'Este cobro se paga con tarjeta.' : 'Este cobro se paga con Yape.', 409);
  }
  if (cobro.mp_payment_id) {
    const previo = await obtenerPago(d.fetch, d.accessToken, cobro.mp_payment_id);
    if (previo.status === 'approved') throw new ErrorCobro('Este cobro ya fue pagado.', 409);
    if (previo.status === 'in_process' || previo.status === 'pending') {
      throw new ErrorCobro('Su pago anterior sigue en proceso. Espere unos segundos.', 409);
    }
  }
  return cobro;
}

/** Resultado que ve el cliente según el estado que devolvió Mercado Pago. */
function resultadoDelPago(pago: { status: string; status_detail?: string }, medio: Medio): ResultadoPago {
  if (pago.status === 'approved') return { estado: 'APROBADO', mensaje: 'Pago realizado. Ya puede cerrar esta página.' };
  if (pago.status === 'in_process' || pago.status === 'pending') {
    return { estado: 'EN_PROCESO', mensaje: 'Su pago está en proceso. El trabajador lo confirmará en unos segundos.' };
  }
  return { estado: 'RECHAZADO', mensaje: mensajeRechazo(pago.status_detail, medio) };
}

/**
 * Un pago de Yape aprobado se registra aquí mismo, sin esperar a la pantalla del asesor (puede haberla cerrado). Se confirma
 * con Mercado Pago, no con lo que dice el navegador. Si algo falla, el cliente ya pagó: no se le dice que falló; el cobro
 * queda pendiente y la pantalla del asesor (estado-cobro) lo registra con las mismas comprobaciones.
 */
async function registrarAprobado(token: string, cobro: CobroPublico, mpId: string, d: Dependencias): Promise<void> {
  try {
    const pago = await obtenerPago(d.fetch, d.accessToken, mpId);
    if (pago.status !== 'approved' || !pagoCoincide(cobro, pago)) return;
    await d.rpc('fn_cobro_registrar_servidor', {
      p_token: token,
      p_secreto: d.secreto,
      p_mp_payment_id: mpId,
      p_mp_monto: Number(pago.transaction_amount),
    });
  } catch (e) {
    console.error('No se pudo registrar el cobro aprobado desde pagar-cobro:', e instanceof Error ? e.message : String(e));
  }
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

  const cobro = await cobroPagable(token, 'YAPE', d);

  const tokenYape = await crearTokenYape(d.fetch, d.publicKey, celular, otp);
  const pago = await crearPagoYape(d.fetch, d.accessToken, {
    token: tokenYape,
    monto: Number(cobro.monto), // sale de la base de datos: el cliente no puede cambiarlo
    referencia: cobro.id,
    descripcion: `Pago de préstamo - cobro N.° ${cobro.numero}`,
    email,
  });
  await d.rpc('fn_cobro_asociar_pago', { p_token: token, p_secreto: d.secreto, p_mp_payment_id: String(pago.id) });
  if (pago.status === 'approved') await registrarAprobado(token, cobro, String(pago.id), d);
  return resultadoDelPago(pago, 'YAPE');
}

const ID_MEDIO = /^[a-z0-9_]{2,30}$/;
const TOKEN_TARJETA = /^[A-Za-z0-9]{8,64}$/;
const EMISOR = /^\d{1,10}$/;
const DOC_TIPO = /^[A-Za-z]{2,10}$/;
const DOC_NUMERO = /^[A-Za-z0-9]{5,20}$/;

/** Valida lo que manda el formulario seguro de Mercado Pago. El número de la tarjeta nunca llega aquí, solo su token. */
function leerTarjeta(entrada: unknown): DatosTarjeta {
  const t = (entrada ?? {}) as Record<string, unknown>;
  if (typeof t.token !== 'string' || !TOKEN_TARJETA.test(t.token)) throw new ErrorCobro('No se pudo leer los datos de la tarjeta. Intente de nuevo.');
  if (typeof t.payment_method_id !== 'string' || !ID_MEDIO.test(t.payment_method_id)) throw new ErrorCobro('No se reconoció la tarjeta. Intente de nuevo.');
  let issuerId: string | undefined;
  if (t.issuer_id !== undefined && t.issuer_id !== null && t.issuer_id !== '') {
    if (!EMISOR.test(String(t.issuer_id))) throw new ErrorCobro('No se reconoció el banco emisor de la tarjeta.');
    issuerId = String(t.issuer_id);
  }
  let identificacion: DatosTarjeta['identificacion'];
  if (t.identificacion_numero) {
    if (
      typeof t.identificacion_tipo !== 'string' || !DOC_TIPO.test(t.identificacion_tipo) ||
      typeof t.identificacion_numero !== 'string' || !DOC_NUMERO.test(t.identificacion_numero)
    ) {
      throw new ErrorCobro('El documento de identidad no es válido.');
    }
    identificacion = { tipo: t.identificacion_tipo, numero: t.identificacion_numero };
  }
  return { token: t.token, paymentMethodId: t.payment_method_id, issuerId, identificacion };
}

/** Lo que hace la página del cliente con un cobro de tarjeta: paga con el token que generó el formulario de Mercado Pago. */
export async function pagarCobroTarjeta(
  entrada: { token?: unknown; tarjeta?: unknown; email?: unknown },
  d: Dependencias,
): Promise<ResultadoPago> {
  const { token, tarjeta, email } = entrada;
  if (typeof token !== 'string' || !TOKEN.test(token)) throw new ErrorCobro('El enlace de pago no es válido.', 404);
  if (typeof email !== 'string' || !EMAIL.test(email)) throw new ErrorCobro('Ingrese un correo electrónico válido.');
  const datos = leerTarjeta(tarjeta);

  const cobro = await cobroPagable(token, 'TRANSFERENCIA', d);
  const pago = await crearPagoTarjeta(d.fetch, d.accessToken, {
    tarjeta: datos,
    monto: Number(cobro.monto), // sale de la base de datos: el cliente no puede cambiarlo
    referencia: cobro.id,
    descripcion: `Pago de préstamo - cobro N.° ${cobro.numero}`,
    email,
  });
  await d.rpc('fn_cobro_asociar_pago', { p_token: token, p_secreto: d.secreto, p_mp_payment_id: String(pago.id) });
  return resultadoDelPago(pago, 'TRANSFERENCIA');
}

/**
 * Para armar el formulario de tarjeta el navegador necesita la llave pública de Mercado Pago (es pública por diseño,
 * nunca la privada). Solo se entrega para un cobro de tarjeta que sigue pendiente.
 */
export async function configuracionPago(
  entrada: { token?: unknown },
  d: Dependencias,
): Promise<{ publicKey: string; monto: number }> {
  if (typeof entrada.token !== 'string' || !TOKEN.test(entrada.token)) throw new ErrorCobro('El enlace de pago no es válido.', 404);
  const cobro = await cobroPagable(entrada.token, 'TRANSFERENCIA', d);
  return { publicKey: d.publicKey, monto: Number(cobro.monto) };
}

/** Punto de entrada de pagar-cobro: según el cuerpo, entrega la configuración, paga con tarjeta o paga con Yape. */
export function procesarPago(cuerpo: Record<string, unknown>, d: Dependencias): Promise<unknown> {
  if (cuerpo.accion === 'configuracion') return configuracionPago(cuerpo, d);
  if (cuerpo.tarjeta !== undefined) return pagarCobroTarjeta(cuerpo, d);
  return pagarCobro(cuerpo, d);
}

interface CobroTrabajador {
  id: string;
  monto: number | string;
  estado: string;
  vence_en: string;
  pago_id: string | null;
  mp_payment_id: string | null;
  medio?: Medio;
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
      if (!pagoCoincide(cobro, pago)) throw new ErrorCobro('El pago aprobado no coincide con el cobro. No se registró.', 409);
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
      return { estado: 'PENDIENTE', intento: 'RECHAZADO', mensaje: mensajeRechazo(pago.status_detail, cobro.medio ?? 'YAPE') };
    }
  }
  return { estado: cobro.estado === 'EXPIRADO' ? 'EXPIRADO' : 'PENDIENTE' };
}

export { ErrorMercadoPago };

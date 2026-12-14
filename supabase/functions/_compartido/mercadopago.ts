// Cliente mínimo de Mercado Pago (Perú) para cobrar con Yape. Sin dependencias de Deno: recibe `fetch`,
// así se prueba con vitest. Documentación: https://www.mercadopago.com.pe/developers/en/docs/checkout-api/integration-configuration/yape
export type Fetch = typeof fetch;

export interface PagoMP {
  id: number | string;
  status: string;
  status_detail?: string;
  transaction_amount?: number;
  external_reference?: string;
  payment_method_id?: string;
  payment_type_id?: string;
}

const API = 'https://api.mercadopago.com';

export class ErrorMercadoPago extends Error {
  constructor(
    mensaje: string,
    readonly estadoHttp = 502,
  ) {
    super(mensaje);
  }
}

async function leer(respuesta: Response): Promise<Record<string, unknown>> {
  try {
    return (await respuesta.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Traduce los errores del token de Yape (celular o código de la app incorrectos). */
function mensajeToken(texto: string): string {
  const t = texto.toLowerCase();
  if (t.includes('otp')) return 'El código de Yape no es válido o ya venció. Genere uno nuevo en la app Yape.';
  if (t.includes('phone')) return 'El número de celular no está registrado en Yape.';
  return 'No se pudo validar los datos de Yape. Revise el celular y el código.';
}

/** Paso 1: token de un solo uso con el celular y el código de 6 dígitos de la app Yape. */
export async function crearTokenYape(
  f: Fetch,
  publicKey: string,
  celular: string,
  otp: string,
): Promise<string> {
  const r = await f(`${API}/platforms/pci/yape/v1/payment?public_key=${encodeURIComponent(publicKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: celular, otp, requestId: crypto.randomUUID() }),
  });
  const j = await leer(r);
  if (!r.ok || typeof j.id !== 'string') {
    throw new ErrorMercadoPago(mensajeToken(String(j.message ?? j.error ?? '')), r.status >= 500 ? 502 : 400);
  }
  return j.id;
}

/** Paso 2: el pago, con el monto que fijó el servidor (nunca el del navegador). */
export async function crearPagoYape(
  f: Fetch,
  accessToken: string,
  datos: { token: string; monto: number; referencia: string; descripcion: string; email: string },
): Promise<PagoMP> {
  const r = await f(`${API}/v1/payments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'X-Idempotency-Key': datos.token,
    },
    body: JSON.stringify({
      transaction_amount: datos.monto,
      installments: 1,
      payment_method_id: 'yape',
      token: datos.token,
      description: datos.descripcion,
      external_reference: datos.referencia,
      payer: { email: datos.email },
    }),
  });
  const j = await leer(r);
  if (!r.ok || j.id === undefined) {
    // Diagnóstico para los registros de la función (sin tokens ni datos del cliente).
    console.error('MP /v1/payments falló', r.status, JSON.stringify({ message: j.message, error: j.error, cause: j.cause }));
    throw new ErrorMercadoPago('Mercado Pago no pudo procesar el pago. Intente nuevamente.', r.status >= 500 ? 502 : 400);
  }
  return j as unknown as PagoMP;
}

export interface DatosTarjeta {
  /** Token de un solo uso que generó el formulario seguro de Mercado Pago (nunca el número de la tarjeta). */
  token: string;
  paymentMethodId: string;
  issuerId?: string;
  identificacion?: { tipo: string; numero: string };
}

/** Pago con tarjeta: el token lo generó el navegador; el monto lo fijó el servidor (nunca el del navegador). */
export async function crearPagoTarjeta(
  f: Fetch,
  accessToken: string,
  datos: { tarjeta: DatosTarjeta; monto: number; referencia: string; descripcion: string; email: string },
): Promise<PagoMP> {
  const { tarjeta } = datos;
  const r = await f(`${API}/v1/payments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'X-Idempotency-Key': tarjeta.token,
    },
    body: JSON.stringify({
      transaction_amount: datos.monto,
      installments: 1,
      token: tarjeta.token,
      payment_method_id: tarjeta.paymentMethodId,
      ...(tarjeta.issuerId ? { issuer_id: Number(tarjeta.issuerId) } : {}),
      description: datos.descripcion,
      external_reference: datos.referencia,
      payer: {
        email: datos.email,
        ...(tarjeta.identificacion ? { identification: { type: tarjeta.identificacion.tipo, number: tarjeta.identificacion.numero } } : {}),
      },
    }),
  });
  const j = await leer(r);
  if (!r.ok || j.id === undefined) {
    console.error('MP /v1/payments (tarjeta) falló', r.status, JSON.stringify({ message: j.message, error: j.error, cause: j.cause }));
    throw new ErrorMercadoPago('Mercado Pago no pudo procesar el pago. Revise los datos de la tarjeta e intente nuevamente.', r.status >= 500 ? 502 : 400);
  }
  return j as unknown as PagoMP;
}

/** Estado actual de un pago, para confirmar con Mercado Pago y no con el navegador. */
export async function obtenerPago(f: Fetch, accessToken: string, id: string): Promise<PagoMP> {
  const r = await f(`${API}/v1/payments/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const j = await leer(r);
  if (!r.ok || j.id === undefined) throw new ErrorMercadoPago('No se pudo consultar el pago en Mercado Pago.');
  return j as unknown as PagoMP;
}

/** Texto en español para un pago rechazado (Yape por defecto; con tarjeta, los motivos del banco emisor). */
export function mensajeRechazo(detalle?: string, medio: 'YAPE' | 'TRANSFERENCIA' = 'YAPE'): string {
  if (medio === 'TRANSFERENCIA') {
    switch (detalle) {
      case 'cc_rejected_insufficient_amount':
        return 'La tarjeta no tiene fondos suficientes.';
      case 'cc_rejected_call_for_authorize':
        return 'Su banco no autorizó el pago. Llámelo para autorizarlo o use otra tarjeta.';
      case 'cc_rejected_bad_filled_card_number':
      case 'cc_rejected_bad_filled_date':
      case 'cc_rejected_bad_filled_security_code':
      case 'cc_rejected_bad_filled_other':
        return 'Revise los datos de la tarjeta e intente de nuevo.';
      case 'cc_rejected_card_disabled':
        return 'La tarjeta está inactiva. Llame a su banco para activarla o use otra.';
      case 'cc_rejected_duplicated_payment':
        return 'Ya se realizó un pago igual hace poco. Espere unos minutos.';
      case 'cc_rejected_high_risk':
        return 'El pago fue rechazado por seguridad. Use otra tarjeta u otro medio de pago.';
      case 'cc_rejected_max_attempts':
        return 'Se superó el número de intentos. Espere unos minutos o use otra tarjeta.';
      default:
        return 'El pago fue rechazado. Verifique los datos o use otra tarjeta.';
    }
  }
  switch (detalle) {
    case 'cc_rejected_call_for_authorize':
      return 'Yape no autorizó el pago. Revise el límite de su app Yape o su saldo.';
    case 'cc_amount_rate_limit_exceeded':
      return 'El monto supera el límite configurado en su app Yape.';
    case 'cc_rejected_max_attempts':
      return 'Se superó el número de intentos. Espere unos minutos.';
    default:
      return 'El pago fue rechazado. Verifique sus datos e intente de nuevo.';
  }
}

/** Equivalencia exacta en céntimos, sin comparar decimales de coma flotante. */
export const centimos = (monto: number | string): number => Math.round(Number(monto) * 100);

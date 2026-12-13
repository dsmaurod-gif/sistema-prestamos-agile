import { inject, Injectable } from '@angular/core';
import { funcion, resultado, rpc, SUPABASE } from '../core/supabase';
import {
  CobroCreado,
  Comprobante,
  CobroPublico,
  EstadoCobro,
  ConfiguracionPagoTarjeta,
  MedioCobro,
  PagarCobroParams,
  PagarTarjetaParams,
  Parametro,
  ResultadoPagoCobro,
  Uuid,
} from '../core/contrato';

/** Cobro con QR (Yape o tarjeta): el trabajador lo crea y lo consulta; el cliente lo paga desde su celular. */
@Injectable({ providedIn: 'root' })
export class CobrosService {
  private readonly db = inject(SUPABASE);

  /**
   * `disponible` = la base de datos ya tiene el script 13 (existe el parámetro).
   * `obligatorio` = yape_requiere_cobro = SI: Yape solo se registra con el QR.
   * `tarjeta` = ya se ejecutó el script 14 y cobro_tarjeta no es NO: se puede cobrar con tarjeta desde el QR.
   */
  async configuracion(): Promise<{ disponible: boolean; obligatorio: boolean; tarjeta: boolean }> {
    const filas = resultado<Pick<Parametro, 'clave' | 'valor'>[]>(
      await this.db.from('parametros').select('clave, valor').in('clave', ['yape_requiere_cobro', 'cobro_tarjeta']),
    );
    const valor = (clave: string) => filas.find((f) => f.clave === clave)?.valor;
    return {
      disponible: valor('yape_requiere_cobro') !== undefined,
      obligatorio: valor('yape_requiere_cobro') === 'SI',
      tarjeta: valor('cobro_tarjeta') !== undefined && valor('cobro_tarjeta') !== 'NO',
    };
  }

  /** fn_crear_cobro: el monto se valida y se fija en la base de datos. */
  async crear(prestamo: Uuid, monto: number, medio: MedioCobro = 'YAPE'): Promise<CobroCreado> {
    // Con Yape se mantiene la llamada de 2 parámetros: funciona también si la base aún no tiene el script 14.
    const filas = await rpc(
      this.db,
      'fn_crear_cobro',
      medio === 'YAPE' ? { p_prestamo: prestamo, p_monto: monto } : { p_prestamo: prestamo, p_monto: monto, p_medio: medio },
    );
    return filas[0];
  }

  async cancelar(cobro: Uuid): Promise<void> {
    await rpc(this.db, 'fn_cobro_cancelar', { p_cobro: cobro });
  }

  /** Edge Function estado-cobro: confirma con Mercado Pago y, si fue aprobado, registra el pago. */
  async estado(cobro: Uuid): Promise<EstadoCobro> {
    return funcion<EstadoCobro>(this.db, 'estado-cobro', { cobro });
  }

  /** fn_cobro_publico: lo que ve el cliente por el token del QR. */
  async publico(token: string): Promise<CobroPublico | null> {
    const filas = await rpc(this.db, 'fn_cobro_publico', { p_token: token });
    return filas[0] ?? null;
  }

  /** Edge Function pagar-cobro: el cliente paga con su celular y el código de la app Yape. */
  async pagar(datos: PagarCobroParams): Promise<ResultadoPagoCobro> {
    return funcion<ResultadoPagoCobro>(this.db, 'pagar-cobro', datos);
  }

  /** fn_cobro_boleta: la boleta del cliente; null mientras el pago no esté registrado. */
  async boleta(token: string): Promise<Comprobante | null> {
    return rpc(this.db, 'fn_cobro_boleta', { p_token: token });
  }

  /** Edge Function pagar-cobro (accion: configuracion): la llave pública y el monto para armar el formulario de tarjeta. */
  async configuracionTarjeta(token: string): Promise<ConfiguracionPagoTarjeta> {
    return funcion<ConfiguracionPagoTarjeta>(this.db, 'pagar-cobro', { token, accion: 'configuracion' });
  }

  /** Edge Function pagar-cobro: el cliente paga con el token que generó el formulario seguro de Mercado Pago. */
  async pagarConTarjeta(datos: PagarTarjetaParams): Promise<ResultadoPagoCobro> {
    return funcion<ResultadoPagoCobro>(this.db, 'pagar-cobro', datos);
  }
}

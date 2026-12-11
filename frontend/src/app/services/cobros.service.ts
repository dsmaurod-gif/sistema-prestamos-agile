import { inject, Injectable } from '@angular/core';
import { funcion, resultado, rpc, SUPABASE } from '../core/supabase';
import {
  CobroCreado,
  CobroPublico,
  EstadoCobro,
  PagarCobroParams,
  Parametro,
  ResultadoPagoCobro,
  Uuid,
} from '../core/contrato';

/** Cobro con QR de Yape: el trabajador lo crea y lo consulta; el cliente lo paga desde su celular. */
@Injectable({ providedIn: 'root' })
export class CobrosService {
  private readonly db = inject(SUPABASE);

  /**
   * `disponible` = la base de datos ya tiene el script 13 (existe el parámetro).
   * `obligatorio` = yape_requiere_cobro = SI: Yape solo se registra con el QR.
   */
  async configuracion(): Promise<{ disponible: boolean; obligatorio: boolean }> {
    const fila = resultado<Pick<Parametro, 'valor'> | null>(
      await this.db.from('parametros').select('valor').eq('clave', 'yape_requiere_cobro').maybeSingle(),
    );
    return { disponible: fila !== null, obligatorio: fila?.valor === 'SI' };
  }

  /** fn_crear_cobro: el monto se valida y se fija en la base de datos. */
  async crear(prestamo: Uuid, monto: number): Promise<CobroCreado> {
    const filas = await rpc(this.db, 'fn_crear_cobro', { p_prestamo: prestamo, p_monto: monto });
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
}

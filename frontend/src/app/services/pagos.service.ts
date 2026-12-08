import { inject, Injectable } from '@angular/core';
import { rpc, SUPABASE } from '../core/supabase';
import { Comprobante, CuotaCalculada, RegistrarPagoParams, Uuid } from '../core/contrato';

@Injectable({ providedIn: 'root' })
export class PagosService {
  private readonly db = inject(SUPABASE);

  /** Cuotas con mora y total pendiente a la fecha del sistema. */
  async cuotas(prestamo: Uuid): Promise<CuotaCalculada[]> {
    return rpc(this.db, 'fn_cuotas_prestamo', { p_prestamo: prestamo });
  }

  /** fn_registrar_pago → id del pago. El trabajador y la sede salen de la sesión. */
  async registrar(params: RegistrarPagoParams): Promise<Uuid> {
    return rpc(this.db, 'fn_registrar_pago', params);
  }

  async comprobante(pago: Uuid): Promise<Comprobante> {
    return rpc(this.db, 'fn_comprobante', { p_pago: pago });
  }
}

/** Suma en céntimos para no arrastrar errores de coma flotante. */
export function sumarMontos(valores: (number | string)[]): number {
  return valores.reduce<number>((suma, v) => suma + Math.round(Number(v) * 100), 0) / 100;
}

/**
 * Lo exigible hoy, con la misma regla que fn_registrar_pago: todo lo vencido (con su mora) o,
 * si no hay nada vencido, la próxima cuota pendiente.
 */
export function montoExigible(cuotas: CuotaCalculada[]): number {
  const pendientes = cuotas.filter((c) => c.estado !== 'PAGADA');
  const vencidas = pendientes.filter((c) => c.estado === 'VENCIDA');
  if (vencidas.length > 0) return sumarMontos(vencidas.map((c) => c.total_pendiente));
  const proxima = [...pendientes].sort((a, b) => a.numero - b.numero)[0];
  return proxima ? sumarMontos([proxima.total_pendiente]) : 0;
}

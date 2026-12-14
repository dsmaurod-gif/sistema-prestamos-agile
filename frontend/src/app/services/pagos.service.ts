import { inject, Injectable } from '@angular/core';
import { resultado, rpc, SUPABASE } from '../core/supabase';
import { Comprobante, CuotaCalculada, DetallePago, PagoHistorial, RegistrarPagoParams, Uuid } from '../core/contrato';

@Injectable({ providedIn: 'root' })
export class PagosService {
  private readonly db = inject(SUPABASE);

  /** Cuotas con mora y total pendiente a la fecha del sistema. */
  async cuotas(prestamo: Uuid): Promise<CuotaCalculada[]> {
    return rpc(this.db, 'fn_cuotas_prestamo', { p_prestamo: prestamo });
  }

  /** fn_detalle_pago: de qué se compondría un pago de ese monto hoy (mora, interés y capital). Solo lectura. */
  async detalle(prestamo: Uuid, monto: number): Promise<DetallePago | null> {
    return rpc(this.db, 'fn_detalle_pago', { p_prestamo: prestamo, p_monto: monto });
  }

  /** fn_registrar_pago → id del pago. El trabajador y la sede salen de la sesión. */
  async registrar(params: RegistrarPagoParams): Promise<Uuid> {
    return rpc(this.db, 'fn_registrar_pago', params);
  }

  /** fn_boleta; si la base aún no tiene sql/15_boleta.sql (PGRST202 = no existe), el comprobante simple. */
  async comprobante(pago: Uuid): Promise<Comprobante> {
    const boleta = await this.db.rpc('fn_boleta', { p_pago: pago });
    if (boleta.error?.code === 'PGRST202') return rpc(this.db, 'fn_comprobante', { p_pago: pago });
    return resultado<Comprobante>(boleta);
  }

  /** Pagos registrados de un préstamo, del más reciente al más antiguo. */
  async historial(prestamo: Uuid): Promise<PagoHistorial[]> {
    return resultado<PagoHistorial[]>(
      await this.db
        .from('pagos')
        .select('id, numero, fecha, tipo, medio, monto')
        .eq('prestamo_id', prestamo)
        .order('numero', { ascending: false }),
    );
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

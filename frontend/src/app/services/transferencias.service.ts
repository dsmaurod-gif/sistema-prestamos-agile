import { inject, Injectable } from '@angular/core';
import { funcion, resultado, SUPABASE } from '../core/supabase';
import { CanalTransferencia, EstadoTransferencia, FechaISO, ResultadoLecturaVoucher, Transferencia, Uuid } from '../core/contrato';

export interface NuevaTransferencia {
  prestamo: Uuid;
  monto: number;
  fecha: FechaISO;
  referencia: string;
  canal: CanalTransferencia;
  /** Contenido del voucher en base64, sin el prefijo `data:`. */
  voucherBase64: string;
}

export interface ArchivoVoucher {
  mime: string;
  base64: string;
}

/** Transferencias y depósitos en agente: se registran con su voucher y esperan confirmación. */
@Injectable({ providedIn: 'root' })
export class TransferenciasService {
  private readonly db = inject(SUPABASE);

  /** Queda PENDIENTE; todavía no es un pago. */
  async registrar(n: NuevaTransferencia): Promise<Uuid> {
    return resultado<Uuid>(
      await this.db.rpc('fn_registrar_transferencia', {
        p_prestamo: n.prestamo,
        p_monto: n.monto,
        p_fecha_operacion: n.fecha,
        p_referencia: n.referencia,
        p_canal: n.canal,
        p_voucher_base64: n.voucherBase64,
      }),
    );
  }

  /**
   * Lee el voucher con IA y, si todo coincide y la confirmación automática está activa, la confirma sola.
   * Nunca lanza error: si la IA falla, la transferencia sigue PENDIENTE y la confirma una persona.
   */
  async leerVoucher(id: Uuid): Promise<ResultadoLecturaVoucher | null> {
    try {
      return await funcion<ResultadoLecturaVoucher>(this.db, 'leer-voucher', { transferencia_id: id });
    } catch {
      return null;
    }
  }

  async listar(estado: EstadoTransferencia | null, sede: number | null): Promise<Transferencia[]> {
    return resultado<Transferencia[]>(await this.db.rpc('fn_listar_transferencias', { p_estado: estado, p_sede: sede }));
  }

  async voucher(id: Uuid): Promise<ArchivoVoucher> {
    return resultado<ArchivoVoucher>(await this.db.rpc('fn_voucher_transferencia', { p_id: id }));
  }

  /** Asesor o administrador: registra el pago con la fecha del voucher y devuelve el id del pago. */
  async confirmar(id: Uuid): Promise<Uuid> {
    return resultado<Uuid>(await this.db.rpc('fn_confirmar_transferencia', { p_id: id }));
  }

  async rechazar(id: Uuid, motivo: string): Promise<void> {
    resultado(await this.db.rpc('fn_rechazar_transferencia', { p_id: id, p_motivo: motivo }));
  }
}

import { inject, Injectable } from '@angular/core';
import { funcion, resultado, SUPABASE } from '../core/supabase';
import { CanalTransferencia, ConfigLecturaIA, FechaISO, ResultadoVerificacion, Uuid } from '../core/contrato';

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

/** Transferencias y depósitos en agente: se registran como pago al instante, con su voucher. */
@Injectable({ providedIn: 'root' })
export class TransferenciasService {
  private readonly db = inject(SUPABASE);

  /** Registra el pago de inmediato (con la fecha del voucher) y devuelve el id del pago. Con la IA activa exige la verificación previa. */
  async registrarPago(n: NuevaTransferencia): Promise<Uuid> {
    return resultado<Uuid>(
      await this.db.rpc('fn_registrar_pago_transferencia', {
        p_prestamo: n.prestamo,
        p_monto: n.monto,
        p_fecha_operacion: n.fecha,
        p_referencia: n.referencia,
        p_canal: n.canal,
        p_voucher_base64: n.voucherBase64,
      }),
    );
  }

  /** Si la IA está activa, el voucher se verifica ANTES de registrar y el registro lo exige. Sin respuesta = apagada. */
  async configLectura(): Promise<ConfigLecturaIA> {
    try {
      return resultado<ConfigLecturaIA>(await this.db.rpc('fn_config_lectura_ia'));
    } catch {
      return { activa: false };
    }
  }

  /**
   * La IA lee el voucher y la base compara lo leído con lo ingresado. Solo con VERIFICADO se podrá registrar.
   * Lanza el motivo si los datos o el archivo no son válidos (por ejemplo, un N.° de operación repetido).
   */
  async verificarVoucher(n: NuevaTransferencia): Promise<ResultadoVerificacion> {
    return funcion<ResultadoVerificacion>(this.db, 'verificar-voucher', {
      prestamo_id: n.prestamo,
      monto: n.monto,
      fecha_operacion: n.fecha,
      referencia: n.referencia,
      voucher_base64: n.voucherBase64,
    });
  }

  async voucher(id: Uuid): Promise<ArchivoVoucher> {
    return resultado<ArchivoVoucher>(await this.db.rpc('fn_voucher_transferencia', { p_id: id }));
  }
}

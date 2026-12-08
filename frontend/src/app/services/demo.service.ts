import { inject, Injectable, signal } from '@angular/core';
import { ErrorBaseDatos, resultado, rpc, SUPABASE } from '../core/supabase';
import { FechaISO, Parametro, Uuid } from '../core/contrato';

/** Modo demostración (solo ADMIN): fecha simulada del sistema. */
@Injectable({ providedIn: 'root' })
export class DemoService {
  private readonly db = inject(SUPABASE);
  private readonly fecha = signal<FechaISO>('');

  /** Fecha simulada actual; vacía = fecha real. */
  readonly fechaReferencia = this.fecha.asReadonly();

  async cargarFechaReferencia(): Promise<void> {
    const parametro = resultado<Pick<Parametro, 'valor'>>(
      await this.db.from('parametros').select('valor').eq('clave', 'fecha_referencia').single(),
    );
    this.fecha.set(parametro.valor);
  }

  /**
   * Fija la fecha simulada ('AAAA-MM-DD'); con '' se vuelve a la fecha real.
   * Comprueba que la base modificó el registro y deja en la señal el valor realmente guardado.
   */
  async fijarFechaReferencia(fecha: FechaISO): Promise<void> {
    const filas = resultado<Pick<Parametro, 'valor'>[]>(
      await this.db
        .from('parametros')
        .update({ valor: fecha })
        .eq('clave', 'fecha_referencia')
        .select('valor'),
    );
    if (filas.length !== 1) {
      throw new ErrorBaseDatos(
        'No se pudo actualizar la fecha de referencia: la base no modificó ningún registro.',
      );
    }
    await this.cargarFechaReferencia();
  }

  async volverAFechaReal(): Promise<void> {
    await this.fijarFechaReferencia('');
  }

  /** fn_actualizar_estados → recalcula vencidas, Moroso y Extrajudicial; sin cliente = todos. */
  async actualizarEstados(clienteId: Uuid | null = null): Promise<void> {
    await rpc(this.db, 'fn_actualizar_estados', { p_cliente: clienteId });
  }
}

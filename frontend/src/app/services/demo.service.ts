import { inject, Injectable, signal } from '@angular/core';
import { resultado, rpc, SUPABASE } from '../core/supabase';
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

  /** fn_fijar_fecha_referencia (solo ADMIN) → fecha simulada 'AAAA-MM-DD'; con '' se vuelve a la real. */
  async fijarFechaReferencia(fecha: FechaISO): Promise<void> {
    this.fecha.set(await rpc(this.db, 'fn_fijar_fecha_referencia', { p_fecha: fecha }));
  }

  async volverAFechaReal(): Promise<void> {
    await this.fijarFechaReferencia('');
  }

  /** fn_actualizar_estados → recalcula vencidas, Moroso y Extrajudicial; sin cliente = todos. */
  async actualizarEstados(clienteId: Uuid | null = null): Promise<void> {
    await rpc(this.db, 'fn_actualizar_estados', { p_cliente: clienteId });
  }
}

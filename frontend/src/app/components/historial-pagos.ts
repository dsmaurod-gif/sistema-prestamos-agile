import { Component, effect, inject, input, signal } from '@angular/core';
import { TEXTO_MEDIO_PAGO, TEXTO_TIPO_PAGO } from '../core/boleta';
import { PagoHistorial, PrestamoDetalle, Uuid } from '../core/contrato';
import { FechaPipe, MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { PagosService } from '../services/pagos.service';
import { Aviso } from './aviso';
import { ComprobantePago } from './comprobante-pago';

/**
 * Pagos ya registrados de un préstamo, con su boleta para volver a verla, imprimirla o descargarla.
 *   <app-historial-pagos [prestamo]="prestamo" />   se recarga cuando cambia el objeto del préstamo
 */
@Component({
  selector: 'app-historial-pagos',
  imports: [Aviso, MontoPipe, FechaPipe, ComprobantePago],
  template: `
    <app-aviso [mensaje]="error()" />
    @if (pagos().length > 0) {
      <section class="space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm" aria-label="Pagos registrados">
        <h3 class="text-lg font-semibold text-slate-900">Pagos registrados</h3>
        <ul class="divide-y divide-slate-100 text-sm">
          @for (p of pagos(); track p.id) {
            <li class="space-y-3 py-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span>{{ p.fecha | fecha }} · {{ tipos[p.tipo] }} · {{ medios[p.medio] }} · <strong>{{ p.monto | monto }}</strong></span>
                <button type="button" (click)="alternar(p.id)" class="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-vino-50">
                  {{ abierto() === p.id ? 'Ocultar boleta' : 'Ver boleta' }}
                </button>
              </div>
              @if (abierto() === p.id) {
                <app-comprobante-pago [pagoId]="p.id" />
              }
            </li>
          }
        </ul>
      </section>
    }
  `,
})
export class HistorialPagos {
  private readonly servicio = inject(PagosService);

  readonly prestamo = input.required<PrestamoDetalle>();

  protected readonly pagos = signal<PagoHistorial[]>([]);
  protected readonly abierto = signal<Uuid | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly tipos = TEXTO_TIPO_PAGO;
  protected readonly medios = TEXTO_MEDIO_PAGO;

  constructor() {
    effect(() => void this.cargar(this.prestamo().id));
  }

  protected alternar(id: Uuid): void {
    this.abierto.update((actual) => (actual === id ? null : id));
  }

  private async cargar(id: Uuid): Promise<void> {
    this.error.set(null);
    try {
      this.pagos.set(await this.servicio.historial(id));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
  }
}

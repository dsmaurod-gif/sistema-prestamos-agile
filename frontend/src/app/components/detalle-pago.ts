import { Component, computed, input } from '@angular/core';
import { DetallePago } from '../core/contrato';
import { textoCuotasCubiertas } from '../core/detalle-pago';
import { MontoPipe } from '../core/formato';

/**
 * De qué se compone un pago: mora, interés y capital, y qué cuotas cubre. Lo usan la pantalla del asesor, la ventana del
 * QR y la página del cliente.
 *   <app-detalle-pago [detalle]="detalle" />
 */
@Component({
  selector: 'app-detalle-pago',
  imports: [MontoPipe],
  template: `
    @if (detalle(); as d) {
      <div class="w-full rounded-xl border border-slate-200 bg-white p-3 text-left text-sm" aria-label="Detalle del pago">
        <p class="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Este pago cubre</p>
        <dl class="space-y-0.5">
          <div class="flex justify-between"><dt class="text-slate-600">Mora</dt><dd id="detalle-mora" class="font-medium text-slate-900">{{ d.mora | monto }}</dd></div>
          <div class="flex justify-between"><dt class="text-slate-600">Interés</dt><dd id="detalle-interes" class="font-medium text-slate-900">{{ d.interes | monto }}</dd></div>
          <div class="flex justify-between"><dt class="text-slate-600">Capital</dt><dd id="detalle-capital" class="font-medium text-slate-900">{{ d.capital | monto }}</dd></div>
        </dl>
        @if (cubre(); as texto) {
          <p id="detalle-cuotas" class="mt-1 border-t border-slate-100 pt-1 text-xs text-slate-600">{{ texto }}</p>
        }
      </div>
    }
  `,
})
export class DetallePagoVista {
  readonly detalle = input<DetallePago | null | undefined>(null);
  protected readonly cubre = computed(() => textoCuotasCubiertas(this.detalle()?.cuotas ?? []));
}

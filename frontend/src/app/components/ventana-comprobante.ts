import { Component, ElementRef, afterNextRender, input, output, viewChild } from '@angular/core';
import { Uuid } from '../core/contrato';
import { ComprobantePago } from './comprobante-pago';

/**
 * Ventana con el comprobante (boleta) de un pago, con las opciones de descargar el PDF e imprimir.
 * Se abre desde «Ver comprobante» de la confirmación del pago, sea cual sea el medio.
 *   <app-ventana-comprobante [pagoId]="id" (cerrar)="..." />
 */
@Component({
  selector: 'app-ventana-comprobante',
  imports: [ComprobantePago],
  host: { '(document:keydown.escape)': 'cerrar.emit()' },
  template: `
    <div
      class="animar-aparece no-imprimir fixed inset-0 z-[60] flex items-center justify-center bg-vino-950/60 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="titulo-ventana-comprobante"
    >
      <button type="button" tabindex="-1" aria-label="Cerrar comprobante" (click)="cerrar.emit()" class="absolute inset-0 h-full w-full cursor-default"></button>
      <div class="relative flex max-h-full w-full max-w-2xl flex-col rounded-2xl bg-white shadow-2xl">
        <header class="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <p class="text-xs font-semibold uppercase tracking-widest text-vino-700">Pago registrado</p>
            <h2 id="titulo-ventana-comprobante" class="text-lg font-bold text-slate-900">Comprobante de pago</h2>
          </div>
          <button #cerrarBtn type="button" id="btn-cerrar-comprobante" (click)="cerrar.emit()" aria-label="Cerrar"
            class="rounded-lg px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100">
            Cerrar
          </button>
        </header>
        <div class="overflow-y-auto px-5 py-4">
          <app-comprobante-pago [pagoId]="pagoId()" />
        </div>
      </div>
    </div>
  `,
})
export class VentanaComprobante {
  readonly pagoId = input.required<Uuid>();
  readonly cerrar = output<void>();

  private readonly cerrarBtn = viewChild.required<ElementRef<HTMLButtonElement>>('cerrarBtn');

  constructor() {
    afterNextRender(() => this.cerrarBtn().nativeElement.focus());
  }
}

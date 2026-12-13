import { Component, ElementRef, afterNextRender, input, output, viewChild } from '@angular/core';
import { MedioPago } from '../core/contrato';
import { MontoPipe } from '../core/formato';
import { TEXTO_MEDIO_PAGO } from '../core/boleta';
import { Icono } from './icono';

/**
 * Ventana de confirmación que se muestra cuando un pago quedó registrado, sea cual sea el medio
 * (efectivo, Yape o transferencia/tarjeta, manual o con cobro por QR).
 *   <app-confirmacion-pago [monto]="150" medio="YAPE" (cerrar)="..." />
 */
@Component({
  selector: 'app-confirmacion-pago',
  imports: [Icono, MontoPipe],
  host: { '(document:keydown.escape)': 'cerrar.emit()' },
  template: `
    <div
      class="animar-aparece fixed inset-0 z-50 flex items-center justify-center bg-vino-950/60 p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="titulo-confirmacion"
      aria-describedby="detalle-confirmacion"
    >
      <button type="button" tabindex="-1" aria-label="Cerrar confirmación" (click)="cerrar.emit()" class="absolute inset-0 h-full w-full cursor-default"></button>
      <div class="relative w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 text-center shadow-2xl">
        <div class="mx-auto grid h-14 w-14 place-items-center rounded-full bg-vino-50 text-vino-700">
          <app-icono nombre="ok" class="h-8 w-8" />
        </div>
        <div class="space-y-1">
          <p class="text-xs font-semibold uppercase tracking-widest text-vino-700">Confirmación</p>
          <h2 id="titulo-confirmacion" class="text-xl font-bold text-slate-900">Pago registrado</h2>
        </div>
        <div id="detalle-confirmacion" class="rounded-xl bg-slate-50 p-4">
          <p class="text-3xl font-semibold text-slate-900">{{ monto() | monto }}</p>
          <p class="mt-1 text-sm text-slate-500">Medio de pago: {{ textoMedio() }}</p>
          @if (detalle(); as d) {
            <p class="mt-1 text-xs font-medium text-vino-700">{{ d }}</p>
          }
        </div>
        <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-center">
          <button type="button" (click)="verComprobante.emit()"
            class="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Ver comprobante
          </button>
          <button #aceptar type="button" id="btn-aceptar-pago" (click)="cerrar.emit()"
            class="rounded-xl bg-vino-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-vino-800">
            Aceptar
          </button>
        </div>
      </div>
    </div>
  `,
})
export class ConfirmacionPago {
  readonly monto = input.required<number>();
  readonly medio = input.required<MedioPago>();
  /** Línea adicional, p. ej. el voucher con el que se registró el pago. */
  readonly detalle = input<string | null>(null);
  readonly cerrar = output<void>();
  readonly verComprobante = output<void>();

  private readonly aceptar = viewChild.required<ElementRef<HTMLButtonElement>>('aceptar');

  constructor() {
    // El foco va al botón principal: Enter confirma y el lector de pantalla anuncia la ventana.
    afterNextRender(() => this.aceptar().nativeElement.focus());
  }

  protected textoMedio(): string {
    return TEXTO_MEDIO_PAGO[this.medio()];
  }
}

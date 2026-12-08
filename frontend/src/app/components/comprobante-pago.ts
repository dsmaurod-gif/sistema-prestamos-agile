import { Component, computed, effect, inject, input, signal, ViewEncapsulation } from '@angular/core';
import { Comprobante, MedioPago, TipoPago, Uuid } from '../core/contrato';
import { FechaPipe, MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { PagosService } from '../services/pagos.service';
import { Aviso } from './aviso';

export const TEXTO_TIPO_PAGO: Record<TipoPago, string> = {
  PAGO_TOTAL: 'Pago total',
  AMORTIZACION: 'Amortización',
};
export const TEXTO_MEDIO_PAGO: Record<MedioPago, string> = {
  EFECTIVO: 'Efectivo',
  YAPE: 'Yape',
  TRANSFERENCIA: 'Transferencia',
};

const fechaHora = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/**
 * Requisito 4.2: comprobante de pago listo para imprimir (como el contrato).
 *   <app-comprobante-pago [pagoId]="id" />
 */
@Component({
  selector: 'app-comprobante-pago',
  imports: [Aviso, MontoPipe, FechaPipe],
  // Sin encapsulación: las reglas @media print deben alcanzar al body de la página
  encapsulation: ViewEncapsulation.None,
  styles: `
    @media print {
      @page {
        size: A5;
        margin: 10mm;
      }
      body[data-imprimir='comprobante'] * {
        visibility: hidden;
      }
      body[data-imprimir='comprobante'] .comprobante-impresion,
      body[data-imprimir='comprobante'] .comprobante-impresion * {
        visibility: visible;
      }
      body[data-imprimir='comprobante'] .comprobante-impresion {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        border: none !important;
      }
      body[data-imprimir='comprobante'] .contrato-impresion,
      body[data-imprimir='contrato'] .comprobante-impresion {
        display: none !important;
      }
    }
  `,
  template: `
    <app-aviso [mensaje]="error()" />
    @if (comprobante(); as c) {
      <article class="comprobante-impresion rounded-md border border-slate-300 bg-white p-6 text-sm text-slate-900">
        <header class="border-b border-slate-300 pb-3 text-center">
          <h2 class="text-lg font-bold uppercase">Comprobante de pago</h2>
          <p class="mt-1 font-mono text-xs">N.° {{ numero() }}</p>
        </header>
        <dl class="mt-4 grid grid-cols-2 gap-x-6 gap-y-1">
          <dt class="text-slate-600">Fecha y hora</dt>
          <dd>{{ c.fecha | fecha }} {{ hora() }}</dd>
          <dt class="text-slate-600">Sede</dt>
          <dd>{{ c.sede }}</dd>
          <dt class="text-slate-600">Atendido por</dt>
          <dd>{{ c.trabajador }}</dd>
          <dt class="text-slate-600">Cliente</dt>
          <dd class="font-semibold">{{ c.cliente.nombres }} {{ c.cliente.apellidos }}</dd>
          <dt class="text-slate-600">DNI</dt>
          <dd>{{ c.cliente.dni }}</dd>
          <dt class="text-slate-600">Préstamo</dt>
          <dd>N.° {{ referencia() }} · {{ c.prestamo.monto | monto }} del {{ c.prestamo.fecha_desembolso | fecha }}</dd>
          <dt class="text-slate-600">Cuota(s)</dt>
          <dd>{{ cuotas() }}</dd>
          <dt class="text-slate-600">Operación</dt>
          <dd>{{ tipo() }}</dd>
          <dt class="text-slate-600">Medio de pago</dt>
          <dd>{{ medio() }}</dd>
        </dl>
        <table class="mt-4 w-full border-t border-slate-300 text-sm">
          <tbody>
            <tr><td class="py-1 text-slate-600">Capital</td><td class="py-1 text-right">{{ c.capital | monto }}</td></tr>
            <tr><td class="py-1 text-slate-600">Interés</td><td class="py-1 text-right">{{ c.interes | monto }}</td></tr>
            <tr><td class="py-1 text-slate-600">Mora</td><td class="py-1 text-right">{{ c.mora | monto }}</td></tr>
            <tr class="border-t border-slate-400 font-semibold"><td class="py-1">Total recibido</td><td class="py-1 text-right">{{ c.monto | monto }}</td></tr>
            <tr class="font-semibold">
              <td class="py-1">Saldo pendiente</td>
              <td class="py-1 text-right">{{ c.cancelado ? 'Préstamo cancelado' : (c.saldo_pendiente | monto) }}</td>
            </tr>
          </tbody>
        </table>
      </article>
      <div class="mt-3 flex justify-end">
        <button type="button" (click)="imprimir()" class="rounded-xl bg-vino-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-vino-800">
          Imprimir comprobante
        </button>
      </div>
    }
  `,
})
export class ComprobantePago {
  private readonly pagos = inject(PagosService);

  readonly pagoId = input.required<Uuid>();

  protected readonly comprobante = signal<Comprobante | null>(null);
  protected readonly error = signal<string | null>(null);

  protected readonly numero = computed(() => String(this.comprobante()?.numero ?? '').padStart(8, '0'));
  protected readonly referencia = computed(() => (this.comprobante()?.prestamo.id ?? '').slice(0, 8).toUpperCase());
  protected readonly hora = computed(() => {
    const c = this.comprobante();
    return c ? fechaHora.format(new Date(c.registrado_en)) : '';
  });
  protected readonly cuotas = computed(() => (this.comprobante()?.cuotas ?? []).map((c) => c.numero).join(', '));
  protected readonly tipo = computed(() => {
    const c = this.comprobante();
    return c ? TEXTO_TIPO_PAGO[c.tipo] : '';
  });
  protected readonly medio = computed(() => {
    const c = this.comprobante();
    return c ? TEXTO_MEDIO_PAGO[c.medio] : '';
  });

  constructor() {
    effect(() => void this.cargar(this.pagoId()));
  }

  protected imprimir(): void {
    document.body.dataset['imprimir'] = 'comprobante';
    window.print();
    delete document.body.dataset['imprimir'];
  }

  private async cargar(id: Uuid): Promise<void> {
    this.error.set(null);
    try {
      this.comprobante.set(await this.pagos.comprobante(id));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
  }
}

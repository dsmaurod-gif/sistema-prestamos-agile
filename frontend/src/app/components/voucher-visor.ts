import { Component, effect, inject, input, signal } from '@angular/core';
import { Uuid } from '../core/contrato';
import { mensajeDeError } from '../core/supabase';
import { ArchivoVoucher, TransferenciasService } from '../services/transferencias.service';

/** Muestra el voucher de una transferencia: la imagen, o un botón para abrir el PDF. */
@Component({
  selector: 'app-voucher-visor',
  template: `
    @if (error(); as e) {
      <p class="text-sm text-red-700" role="alert">{{ e }}</p>
    } @else if (archivo(); as a) {
      @if (a.mime === 'application/pdf') {
        <div class="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
          <span>Voucher en PDF</span>
          <button type="button" (click)="abrirPdf(a)" class="rounded-lg bg-vino-700 px-3 py-1.5 font-medium text-white hover:bg-vino-800">Abrir PDF</button>
        </div>
      } @else {
        <img [src]="'data:' + a.mime + ';base64,' + a.base64" alt="Voucher de la transferencia" class="max-h-[60vh] w-auto max-w-full rounded-lg border border-slate-200" />
      }
    } @else {
      <p class="text-sm text-slate-400">Cargando voucher…</p>
    }
  `,
})
export class VoucherVisor {
  private readonly servicio = inject(TransferenciasService);
  readonly transferenciaId = input.required<Uuid>();
  protected readonly archivo = signal<ArchivoVoucher | null>(null);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => void this.cargar(this.transferenciaId()));
  }

  protected abrirPdf(a: ArchivoVoucher): void {
    const bytes = Uint8Array.from(atob(a.base64), (c) => c.charCodeAt(0));
    window.open(URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })), '_blank');
  }

  private async cargar(id: Uuid): Promise<void> {
    this.archivo.set(null);
    this.error.set(null);
    try {
      this.archivo.set(await this.servicio.voucher(id));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
  }
}

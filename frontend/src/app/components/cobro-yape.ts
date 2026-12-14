import { Component, DestroyRef, inject, input, OnInit, output, signal } from '@angular/core';
import QRCode from 'qrcode';
import { CobroCreado, MedioCobro, Uuid } from '../core/contrato';
import { MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { CobrosService } from '../services/cobros.service';
import { Aviso } from './aviso';
import { DetallePagoVista } from './detalle-pago';

const INTERVALO_MS = 3000;

/**
 * Cobro con QR (Yape o tarjeta): crea el cobro con el monto fijo, muestra el QR y consulta su estado.
 * Cuando el cliente paga, la Edge Function registra el pago y este componente emite `registrado`.
 *   <app-cobro-yape [prestamoId]="id" [monto]="150" medio="TRANSFERENCIA" (registrado)="..." (cerrado)="..." />
 */
@Component({
  selector: 'app-cobro-yape',
  imports: [Aviso, MontoPipe, DetallePagoVista],
  template: `
    <section class="space-y-3 rounded-xl border border-vino-200 bg-vino-50/40 p-4" [attr.aria-label]="medio() === 'YAPE' ? 'Cobro con QR de Yape' : 'Cobro con tarjeta'">
      <app-aviso [mensaje]="error()" />
      @if (cobro(); as c) {
        <div class="flex flex-col items-center gap-2 text-center">
          <p class="text-sm text-slate-600">Cobro N° {{ c.numero }} · monto fijo</p>
          <p class="text-2xl font-semibold text-slate-900">{{ c.monto | monto }}</p>
          <app-detalle-pago [detalle]="c.detalle" />
          @if (qr(); as imagen) {
            <img [src]="imagen" [alt]="medio() === 'YAPE' ? 'Código QR para pagar con Yape' : 'Código QR para pagar con tarjeta'" class="h-52 w-52 rounded-lg border border-slate-200 bg-white p-2" />
          }
          <p class="text-sm text-slate-600">
            @if (medio() === 'YAPE') {
              El cliente escanea el QR con la cámara de su celular, ingresa su número de Yape y el código de la app Yape.
            } @else {
              El cliente escanea el QR con la cámara de su celular y paga con su tarjeta en el formulario seguro de Mercado Pago.
            }
          </p>
          <p class="text-sm font-medium" [class]="restante() <= 60 ? 'text-amber-700' : 'text-slate-700'">
            Vence en {{ tiempo() }}
          </p>
          @if (intento(); as texto) {
            <app-aviso tipo="advertencia" [mensaje]="texto" />
          }
          <p class="text-sm text-slate-500">Esperando el pago del cliente…</p>
          <div class="flex flex-wrap justify-center gap-2">
            <button type="button" (click)="copiar()" class="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50">
              {{ copiado() ? 'Enlace copiado' : 'Copiar enlace' }}
            </button>
            <button type="button" (click)="cancelar()" class="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-red-700 hover:bg-red-50">
              Cancelar cobro
            </button>
          </div>
        </div>
      } @else if (!error()) {
        <p class="text-sm text-slate-500">Generando el cobro…</p>
      } @else {
        <button type="button" (click)="cerrado.emit()" class="text-sm text-vino-700 underline hover:no-underline">Volver</button>
      }
    </section>
  `,
})
export class CobroYape implements OnInit {
  private readonly cobros = inject(CobrosService);
  private readonly destroyRef = inject(DestroyRef);

  readonly prestamoId = input.required<Uuid>();
  readonly monto = input.required<number>();
  readonly medio = input<MedioCobro>('YAPE');
  readonly registrado = output<Uuid>();
  readonly cerrado = output<void>();

  protected readonly cobro = signal<CobroCreado | null>(null);
  protected readonly qr = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly intento = signal<string | null>(null);
  protected readonly restante = signal(0);
  protected readonly copiado = signal(false);

  private temporizador: ReturnType<typeof setInterval> | null = null;
  private consultando = false;
  private activo = true;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.activo = false;
      this.detener();
    });
  }

  protected tiempo(): string {
    const s = Math.max(0, this.restante());
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  async ngOnInit(): Promise<void> {
    try {
      const creado = await this.cobros.crear(this.prestamoId(), this.monto(), this.medio());
      const imagen = await QRCode.toDataURL(this.enlace(creado), { width: 320, margin: 1 });
      if (!this.activo) {
        await this.cobros.cancelar(creado.id).catch(() => undefined);
        return;
      }
      this.cobro.set(creado);
      this.qr.set(imagen);
      this.actualizarRestante(creado);
      this.temporizador = setInterval(() => void this.tic(), INTERVALO_MS / 3);
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
  }

  protected async copiar(): Promise<void> {
    const c = this.cobro();
    if (!c) return;
    await navigator.clipboard.writeText(this.enlace(c));
    this.copiado.set(true);
  }

  protected async cancelar(): Promise<void> {
    const c = this.cobro();
    this.detener();
    try {
      if (c) await this.cobros.cancelar(c.id);
      this.cerrado.emit();
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
  }

  private enlace(c: CobroCreado): string {
    return `${location.origin}/pagar/${c.token}`;
  }

  private actualizarRestante(c: CobroCreado): void {
    this.restante.set(Math.max(0, Math.round((new Date(c.vence_en).getTime() - Date.now()) / 1000)));
  }

  private ticks = 0;

  private async tic(): Promise<void> {
    const c = this.cobro();
    if (!c) return;
    this.actualizarRestante(c);
    this.ticks++;
    if (this.ticks % 3 !== 0 || this.consultando) return;
    this.consultando = true;
    try {
      const r = await this.cobros.estado(c.id);
      if (!this.activo) return;
      if (r.estado === 'REGISTRADO' && r.pago_id) {
        this.detener();
        this.registrado.emit(r.pago_id);
      } else if (r.estado === 'EXPIRADO' || r.estado === 'CANCELADO') {
        this.detener();
        this.error.set(r.estado === 'EXPIRADO' ? 'El cobro venció sin pago. Genere uno nuevo.' : 'El cobro fue cancelado.');
        this.cobro.set(null);
      } else {
        this.intento.set(r.intento === 'RECHAZADO' || r.intento === 'EN_PROCESO' ? (r.mensaje ?? null) : null);
      }
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.consultando = false;
    }
  }

  private detener(): void {
    if (this.temporizador) clearInterval(this.temporizador);
    this.temporizador = null;
  }
}

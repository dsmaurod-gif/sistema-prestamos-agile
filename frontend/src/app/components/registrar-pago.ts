import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { CuotaCalculada, MedioPago, Uuid } from '../core/contrato';
import { FechaPipe, MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { TEXTO_MEDIO_PAGO } from '../core/boleta';
import { montoExigible, PagosService, sumarMontos } from '../services/pagos.service';
import { CobrosService } from '../services/cobros.service';
import { Aviso } from './aviso';
import { CobroYape } from './cobro-yape';
import { ComprobantePago } from './comprobante-pago';
import { ConfirmacionPago } from './confirmacion-pago';

type Modalidad = 'EXIGIBLE' | 'CANCELAR' | 'AMORTIZACION';

export interface PagoRegistrado {
  prestamoId: Uuid;
  pagoId: Uuid;
}

/**
 * Requisito 4.1: registra un pago total o una amortización con su medio de pago y muestra el comprobante.
 * La BD aplica el abono a la deuda más antigua (mora → interés → capital) y congela la mora si es parcial.
 *   <app-registrar-pago [prestamoId]="id" (pagado)="..." />
 */
@Component({
  selector: 'app-registrar-pago',
  imports: [Aviso, MontoPipe, FechaPipe, ComprobantePago, CobroYape, ConfirmacionPago],
  template: `
    <section class="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm" aria-label="Registrar pago">
      <h3 class="text-lg font-semibold text-slate-900">Registrar pago</h3>
      <app-aviso [mensaje]="error()" />

      @if (cargando()) {
        <p class="text-sm text-slate-500">Cargando deuda…</p>
      } @else {
        @if (pagoId(); as id) {
          <app-aviso tipo="info" mensaje="Pago registrado." />
          <div id="comprobante-registrado"><app-comprobante-pago [pagoId]="id" /></div>
        }
        @if (totalPendiente() === 0) {
          <p class="text-sm text-slate-600">El préstamo no tiene deuda pendiente.</p>
        } @else {
        <div class="overflow-x-auto rounded-md border border-slate-200">
          <table class="min-w-full text-sm">
            <thead class="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr><th class="px-3 py-2">N°</th><th class="px-3 py-2">Vencimiento</th><th class="px-3 py-2">Estado</th><th class="px-3 py-2 text-right">Saldo de cuota</th><th class="px-3 py-2 text-right">Mora</th><th class="px-3 py-2 text-right">Total</th></tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              @for (c of pendientes(); track c.id) {
                <tr [class]="c.estado === 'VENCIDA' ? 'bg-red-50' : ''">
                  <td class="px-3 py-2">{{ c.numero }}</td>
                  <td class="px-3 py-2">{{ c.fecha_vencimiento | fecha }}</td>
                  <td class="px-3 py-2">
                    {{ c.estado === 'VENCIDA' ? 'Vencida (' + c.dias_atraso + ' días)' : 'Pendiente' }}
                    @if (c.mora_congelada_hasta && c.estado === 'VENCIDA') {
                      <span class="block text-xs text-slate-500">Mora congelada hasta {{ c.mora_congelada_hasta | fecha }}</span>
                    }
                  </td>
                  <td class="px-3 py-2 text-right">{{ c.saldo_cuota | monto }}</td>
                  <td class="px-3 py-2 text-right">{{ c.mora_pendiente | monto }}</td>
                  <td class="px-3 py-2 text-right font-medium">{{ c.total_pendiente | monto }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>

          @if (vencidas().length > 0) {
            <app-aviso [mensaje]="avisoDeudas()" />
          }

          @if (pagoId()) {
            <button type="button" (click)="nuevoPago()" class="text-sm text-vino-700 underline hover:no-underline">Registrar otro pago</button>
          } @else {
        <fieldset class="space-y-2">
          <legend class="text-sm font-medium text-slate-700">Tipo de operación</legend>
          <label class="flex items-center gap-2 text-sm">
            <input type="radio" name="modalidad" [checked]="modalidad() === 'EXIGIBLE'" (change)="elegir('EXIGIBLE')" />
            Pago total de lo exigible hoy ({{ exigible() | monto }})
          </label>
          @if (totalPendiente() > exigible()) {
            <label class="flex items-center gap-2 text-sm">
              <input type="radio" name="modalidad" [checked]="modalidad() === 'CANCELAR'" (change)="elegir('CANCELAR')" />
              Pago total para cancelar el préstamo ({{ totalPendiente() | monto }})
            </label>
          }
          <label class="flex items-center gap-2 text-sm">
            <input type="radio" name="modalidad" [checked]="modalidad() === 'AMORTIZACION'" (change)="elegir('AMORTIZACION')" />
            Amortización parcial (menos de {{ exigible() | monto }})
          </label>
        </fieldset>

        <div class="grid gap-4 sm:grid-cols-2">
          <label class="block">
            <span class="text-sm font-medium text-slate-700">Monto (S/)</span>
            <input id="inp-monto-pago" type="number" min="0.01" step="0.01" inputmode="decimal"
              [value]="monto()" [readOnly]="modalidad() !== 'AMORTIZACION'" (input)="cambiarMonto($event)"
              class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm read-only:bg-slate-50" />
          </label>
          <label class="block">
            <span class="text-sm font-medium text-slate-700">Medio de pago</span>
            <select id="sel-medio-pago" [value]="medio()" (change)="cambiarMedio($event)" class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm">
              <option value="">Seleccione…</option>
              @for (m of medios; track m.valor) {
                <option [value]="m.valor">{{ m.texto }}</option>
              }
            </select>
          </label>
        </div>
        @if (motivoInvalido(); as motivo) {
          <p class="text-sm text-amber-700">{{ motivo }}</p>
        }
        @if (cobrandoQr()) {
          <app-cobro-yape [prestamoId]="prestamoId()" [monto]="montoNumero()" [medio]="medioQr()" (registrado)="cobroRegistrado($event)" (cerrado)="cobrandoQr.set(false)" />
        } @else {
          @if (conQr()) {
            <button type="button" id="btn-cobrar-qr" (click)="cobrandoQr.set(true)" [disabled]="!!motivoInvalido()"
              class="rounded-md bg-vino-700 px-4 py-2 text-sm font-medium text-white hover:bg-vino-800 disabled:cursor-not-allowed disabled:opacity-50">
              {{ medio() === 'YAPE' ? 'Cobrar con QR de Yape' : 'Cobrar con tarjeta (QR)' }}
            </button>
          }
          @if (medio() !== 'YAPE' || !qrObligatorio()) {
            <button type="button" (click)="registrar()" [disabled]="!!motivoInvalido() || guardando()"
              class="rounded-md bg-vino-700 px-4 py-2 text-sm font-medium text-white hover:bg-vino-800 disabled:cursor-not-allowed disabled:opacity-50"
              [class]="conQr() ? 'ml-2 !bg-white !text-slate-700 border border-slate-300 hover:!bg-slate-50' : ''">
              {{ guardando() ? 'Registrando…' : conQr() ? 'Registrar sin QR (manual)' : 'Registrar pago' }}
            </button>
          }
        }
          }
        }
      }
      @if (confirmacion(); as c) {
        <app-confirmacion-pago [monto]="c.monto" [medio]="c.medio" (cerrar)="confirmacion.set(null)" (verComprobante)="verComprobante()" />
      }
    </section>
  `,
})
export class RegistrarPago {
  private readonly pagos = inject(PagosService);
  private readonly cobros = inject(CobrosService);

  readonly prestamoId = input.required<Uuid>();
  readonly pagado = output<PagoRegistrado>();

  protected readonly medios = (Object.keys(TEXTO_MEDIO_PAGO) as MedioPago[]).map((valor) => ({
    valor,
    texto: TEXTO_MEDIO_PAGO[valor],
  }));
  protected readonly cuotas = signal<CuotaCalculada[]>([]);
  protected readonly modalidad = signal<Modalidad>('EXIGIBLE');
  protected readonly montoAmortizacion = signal('');
  protected readonly medio = signal<MedioPago | ''>('');
  protected readonly cargando = signal(false);
  protected readonly guardando = signal(false);
  protected readonly pagoId = signal<Uuid | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly cobrandoQr = signal(false);
  /** Ventana de confirmación del último pago registrado (el mismo aviso para todos los medios). */
  protected readonly confirmacion = signal<{ monto: number; medio: MedioPago } | null>(null);
  protected readonly qrDisponible = signal(false);
  protected readonly qrObligatorio = signal(false);
  protected readonly tarjetaDisponible = signal(false);
  /** Medio del cobro con QR: Yape, o tarjeta cuando el medio elegido es Transferencia. */
  protected readonly medioQr = computed<'YAPE' | 'TRANSFERENCIA'>(() => (this.medio() === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : 'YAPE'));
  /** Hay cobro con QR para el medio elegido: Yape (script 13) o tarjeta (script 14). */
  protected readonly conQr = computed(() =>
    this.medio() === 'YAPE' ? this.qrDisponible() : this.medio() === 'TRANSFERENCIA' && this.tarjetaDisponible(),
  );
  protected readonly montoNumero = computed(() => Number(this.monto()));

  protected readonly pendientes = computed(() =>
    this.cuotas()
      .filter((c) => c.estado !== 'PAGADA')
      .sort((a, b) => a.numero - b.numero),
  );
  protected readonly exigible = computed(() => montoExigible(this.cuotas()));
  protected readonly vencidas = computed(() => this.pendientes().filter((c) => c.estado === 'VENCIDA'));
  /** Regla del profesor: con deuda anterior no se pagan cuotas posteriores; hay que cancelar las vencidas primero. */
  protected readonly avisoDeudas = computed(() => {
    const n = this.vencidas().length;
    if (n === 0) return null;
    const deuda = sumarMontos(this.vencidas().map((c) => c.total_pendiente)).toFixed(2);
    const cuotas = n === 1 ? 'tiene 1 cuota vencida' : `tiene ${n} cuotas vencidas`;
    return `Debes cancelar tus deudas: este préstamo ${cuotas} por S/ ${deuda} (con mora)`;
  });
  protected readonly totalPendiente = computed(() => sumarMontos(this.pendientes().map((c) => c.total_pendiente)));
  protected readonly monto = computed(() => {
    switch (this.modalidad()) {
      case 'EXIGIBLE':
        return this.exigible().toFixed(2);
      case 'CANCELAR':
        return this.totalPendiente().toFixed(2);
      default:
        return this.montoAmortizacion();
    }
  });
  protected readonly motivoInvalido = computed(() => {
    const monto = Number(this.monto());
    if (!this.monto() || !(monto > 0)) return 'Ingrese un monto mayor a 0.';
    // Se valida el texto, no `monto * 100`: en coma flotante 566.31 * 100 da 56630.99999999999 y rechazaba montos válidos.
    if (!/^\d+(\.\d{1,2})?$/.test(this.monto().trim())) return 'El monto admite como máximo 2 decimales.';
    if (this.modalidad() === 'AMORTIZACION' && monto >= this.exigible())
      return 'Una amortización debe ser menor que lo exigible; para cubrirlo elija pago total.';
    if (!this.medio()) return 'Seleccione el medio de pago.';
    return null;
  });

  constructor() {
    effect(() => void this.cargar(this.prestamoId()));
    void this.cobros
      .configuracion()
      .then((c) => {
        this.qrDisponible.set(c.disponible);
        this.qrObligatorio.set(c.obligatorio);
        this.tarjetaDisponible.set(c.tarjeta);
      })
      .catch(() => undefined);
  }

  protected async cobroRegistrado(pagoId: Uuid): Promise<void> {
    const medio = this.medio();
    if (medio) this.confirmacion.set({ monto: this.montoNumero(), medio });
    this.cobrandoQr.set(false);
    this.pagoId.set(pagoId);
    try {
      this.cuotas.set(await this.pagos.cuotas(this.prestamoId()));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
    this.pagado.emit({ prestamoId: this.prestamoId(), pagoId });
  }

  protected elegir(modalidad: Modalidad): void {
    this.modalidad.set(modalidad);
  }

  protected cambiarMonto(evento: Event): void {
    this.montoAmortizacion.set((evento.target as HTMLInputElement).value);
  }

  protected cambiarMedio(evento: Event): void {
    this.medio.set((evento.target as HTMLSelectElement).value as MedioPago | '');
  }

  protected async registrar(): Promise<void> {
    const medio = this.medio();
    if (this.motivoInvalido() || !medio || this.guardando()) return;
    this.guardando.set(true);
    this.error.set(null);
    try {
      const pagoId = await this.pagos.registrar({
        p_prestamo: this.prestamoId(),
        p_monto: Number(this.monto()),
        p_medio: medio,
      });
      this.confirmacion.set({ monto: Number(this.monto()), medio });
      this.pagoId.set(pagoId);
      this.cuotas.set(await this.pagos.cuotas(this.prestamoId()));
      this.pagado.emit({ prestamoId: this.prestamoId(), pagoId });
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.guardando.set(false);
    }
  }

  protected verComprobante(): void {
    this.confirmacion.set(null);
    document.getElementById('comprobante-registrado')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  protected nuevoPago(): void {
    this.confirmacion.set(null);
    this.cobrandoQr.set(false);
    this.pagoId.set(null);
    this.modalidad.set('EXIGIBLE');
    this.montoAmortizacion.set('');
    this.medio.set('');
  }

  private async cargar(id: Uuid): Promise<void> {
    this.cargando.set(true);
    this.error.set(null);
    this.pagoId.set(null);
    try {
      this.cuotas.set(await this.pagos.cuotas(id));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.cargando.set(false);
    }
  }
}

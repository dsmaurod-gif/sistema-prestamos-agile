import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { CuotaCalculada, DetallePago, MedioPago, Uuid } from '../core/contrato';
import { FechaPipe, MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { TEXTO_MEDIO_PAGO } from '../core/boleta';
import { montoExigible, PagosService, sumarMontos } from '../services/pagos.service';
import { CobrosService } from '../services/cobros.service';
import { RegistrarTransferencia, TransferenciaRegistrada } from './registrar-transferencia';
import { limpiarCampo, limpiarMonto } from '../core/validaciones';
import { Aviso } from './aviso';
import { CobroYape } from './cobro-yape';
import { DetallePagoVista } from './detalle-pago';
import { VentanaComprobante } from './ventana-comprobante';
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
  imports: [Aviso, MontoPipe, FechaPipe, VentanaComprobante, CobroYape, ConfirmacionPago, RegistrarTransferencia, DetallePagoVista],
  template: `
    <section class="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm" aria-label="Registrar pago">
      <h3 class="text-lg font-semibold text-slate-900">Registrar pago</h3>
      <app-aviso [mensaje]="error()" />

      @if (cargando()) {
        <p class="text-sm text-slate-500">Cargando deuda…</p>
      } @else {
        @if (pagoId(); as id) {
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-vino-200 bg-vino-50/40 px-3 py-2 text-sm">
            <span class="font-medium text-slate-800">Pago registrado.</span>
            <button type="button" id="btn-ver-comprobante" (click)="comprobanteAbierto.set(true)"
              class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
              Ver comprobante
            </button>
          </div>
          @if (comprobanteAbierto()) {
            <app-ventana-comprobante [pagoId]="id" (cerrar)="comprobanteAbierto.set(false)" />
          }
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
                    {{ c.estado === 'VENCIDA' ? 'Vencida (' + c.dias_atraso + (c.dias_atraso === 1 ? ' día)' : ' días)') : 'Pendiente' }}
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
          @if (!modoTransferencia()) {
          <label class="block">
            <span class="text-sm font-medium text-slate-700">Monto (S/)</span>
            <input id="inp-monto-pago" type="text" maxlength="9" inputmode="decimal" autocomplete="off"
              [value]="monto()" [readOnly]="modalidad() !== 'AMORTIZACION'" (input)="cambiarMonto($event)"
              class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm read-only:bg-slate-50" />
          </label>
          }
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
        @if (modoTransferencia()) {
          <app-registrar-transferencia [prestamoId]="prestamoId()" [montoSugerido]="exigible()" (registrado)="transferenciaRegistrada($event)" />
        } @else {
        @if (motivoInvalido(); as motivo) {
          <p class="text-sm text-amber-700">{{ motivo }}</p>
        }
        @if (cobrandoQr()) {
          <app-cobro-yape [prestamoId]="prestamoId()" [monto]="montoNumero()" (registrado)="cobroRegistrado($event)" (cerrado)="cobrandoQr.set(false)" />
        } @else {
          @if (medio() === 'YAPE') {
            @if (desglose(); as d) {
              <app-detalle-pago [detalle]="d" />
            }
            @if (qrDisponible()) {
              <button type="button" id="btn-cobrar-qr" (click)="cobrandoQr.set(true)" [disabled]="!!motivoInvalido()"
                class="rounded-md bg-vino-700 px-4 py-2 text-sm font-medium text-white hover:bg-vino-800 disabled:cursor-not-allowed disabled:opacity-50">
                Cobrar con QR de Yape
              </button>
            } @else {
              <p class="text-sm text-amber-700">El cobro con QR de Yape no está disponible: falta ejecutar sql/13_cobros_yape.sql en la base de datos.</p>
            }
          } @else {
            <button type="button" (click)="registrar()" [disabled]="!!motivoInvalido() || guardando()"
              class="rounded-md bg-vino-700 px-4 py-2 text-sm font-medium text-white hover:bg-vino-800 disabled:cursor-not-allowed disabled:opacity-50">
              {{ guardando() ? 'Registrando…' : 'Registrar pago' }}
            </button>
          }
        }
        }
          }
        }
      }
      @if (confirmacion(); as c) {
        <app-confirmacion-pago [monto]="c.monto" [medio]="c.medio" [detalle]="c.detalle" (cerrar)="confirmacion.set(null)" (verComprobante)="verComprobante()" />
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
  /** Ventana con el comprobante del último pago registrado. */
  protected readonly comprobanteAbierto = signal(false);
  protected readonly pagoId = signal<Uuid | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly cobrandoQr = signal(false);
  /** Ventana de confirmación del último pago registrado (el mismo aviso para todos los medios). */
  protected readonly confirmacion = signal<{ monto: number; medio: MedioPago; detalle: string | null } | null>(null);
  protected readonly qrDisponible = signal(false);
  /** Transferencia: ya la hizo el cliente por su cuenta; se registra con su voucher y el pago queda hecho de inmediato. */
  protected readonly modoTransferencia = computed(() => this.medio() === 'TRANSFERENCIA');
  /** De qué se compone el pago con Yape (mora, interés y capital), calculado por la base de datos con la regla de fn_registrar_pago. */
  protected readonly desglose = signal<DetallePago | null>(null);
  private versionDesglose = 0;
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
    effect(() => void this.cargarDesglose(this.prestamoId(), this.medio(), this.motivoInvalido() ? null : Number(this.monto())));
    void this.cobros
      .configuracion()
      .then((c) => this.qrDisponible.set(c.disponible))
      .catch(() => undefined);
  }

  protected async cobroRegistrado(pagoId: Uuid): Promise<void> {
    const medio = this.medio();
    if (medio) this.confirmacion.set({ monto: this.montoNumero(), medio, detalle: null });
    this.cobrandoQr.set(false);
    this.pagoId.set(pagoId);
    try {
      this.cuotas.set(await this.pagos.cuotas(this.prestamoId()));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
    this.pagado.emit({ prestamoId: this.prestamoId(), pagoId });
  }

  /** La transferencia ya quedó registrada como pago: misma confirmación y comprobante que los demás medios. */
  protected async transferenciaRegistrada(t: TransferenciaRegistrada): Promise<void> {
    this.confirmacion.set({ monto: t.monto, medio: 'TRANSFERENCIA', detalle: t.detalle });
    this.pagoId.set(t.pagoId);
    try {
      this.cuotas.set(await this.pagos.cuotas(this.prestamoId()));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
    this.pagado.emit({ prestamoId: this.prestamoId(), pagoId: t.pagoId });
  }

  protected elegir(modalidad: Modalidad): void {
    this.modalidad.set(modalidad);
  }

  protected cambiarMonto(evento: Event): void {
    this.montoAmortizacion.set(limpiarCampo(evento, limpiarMonto));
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
      this.confirmacion.set({ monto: Number(this.monto()), medio, detalle: null });
      this.pagoId.set(pagoId);
      this.cuotas.set(await this.pagos.cuotas(this.prestamoId()));
      this.pagado.emit({ prestamoId: this.prestamoId(), pagoId });
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.guardando.set(false);
    }
  }

  /** Cierra el aviso y abre el comprobante del pago en su propia ventana (imprimir / descargar PDF). */
  protected verComprobante(): void {
    this.confirmacion.set(null);
    this.comprobanteAbierto.set(true);
  }

  protected nuevoPago(): void {
    this.comprobanteAbierto.set(false);
    this.confirmacion.set(null);
    this.cobrandoQr.set(false);
    this.pagoId.set(null);
    this.modalidad.set('EXIGIBLE');
    this.montoAmortizacion.set('');
    this.medio.set('');
  }

  /** Desglose del pago con Yape; descarta respuestas viejas si el monto o el medio cambiaron mientras llegaban. */
  private async cargarDesglose(prestamo: Uuid, medio: MedioPago | '', monto: number | null): Promise<void> {
    const version = ++this.versionDesglose;
    if (medio !== 'YAPE' || monto === null) {
      this.desglose.set(null);
      return;
    }
    try {
      const detalle = await this.pagos.detalle(prestamo, monto);
      if (version === this.versionDesglose) this.desglose.set(detalle);
    } catch {
      if (version === this.versionDesglose) this.desglose.set(null);
    }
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

import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { CuotaCalculada, MedioPago, Uuid } from '../core/contrato';
import { FechaPipe, MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { TEXTO_MEDIO_PAGO } from '../core/boleta';
import { montoExigible, PagosService, sumarMontos } from '../services/pagos.service';
import { CobrosService } from '../services/cobros.service';
import { PrestamosService } from '../services/prestamos.service';
import { RegistrarTransferencia, TransferenciaRegistrada } from './registrar-transferencia';
import { Aviso } from './aviso';
import { CobroYape } from './cobro-yape';
import { ComprobantePago } from './comprobante-pago';
import { ConfirmacionPago } from './confirmacion-pago';

type Modalidad = 'EXIGIBLE' | 'CANCELAR' | 'AMORTIZACION';

/** Días hacia atrás que admite el voucher (parámetro dias_max_voucher, 7 por defecto). */
const DIAS_MAX_VOUCHER = 7;

/** 'AAAA-MM-DD' ± n días, sin depender de la zona horaria del navegador. */
function sumarDias(fecha: string, dias: number): string {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}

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
  imports: [Aviso, MontoPipe, FechaPipe, ComprobantePago, CobroYape, ConfirmacionPago, RegistrarTransferencia],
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
            <input id="inp-monto-pago" type="number" min="0.01" step="0.01" inputmode="decimal"
              [value]="monto()" [readOnly]="modalidad() !== 'AMORTIZACION' && !conVoucher()" (input)="cambiarMonto($event)"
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
        @if (medio() === 'YAPE') {
          <div class="space-y-3 rounded-xl border border-vino-200 bg-vino-50/40 p-4">
            <label class="flex items-start gap-2 text-sm font-medium text-slate-800">
              <input id="chk-voucher" type="checkbox" class="mt-0.5" [checked]="conVoucher()" (change)="alternarVoucher($event)" />
              <span>
                El cliente pagó antes y presenta su voucher
                <span class="block text-xs font-normal text-slate-600">
                  Por ejemplo, la cuota vencía un domingo y transfirió ese día. La mora se calcula hasta la fecha del voucher.
                </span>
              </span>
            </label>
            @if (conVoucher()) {
              <div class="grid gap-4 sm:grid-cols-2">
                <label class="block">
                  <span class="text-sm font-medium text-slate-700">Fecha del voucher</span>
                  <input id="inp-fecha-voucher" type="date" [value]="fechaVoucher()" [min]="fechaMinimaVoucher()" [max]="hoy()"
                    (input)="fechaVoucher.set($any($event.target).value)"
                    class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
                </label>
                <label class="block">
                  <span class="text-sm font-medium text-slate-700">N.° de operación del voucher</span>
                  <input id="inp-ref-voucher" type="text" maxlength="40" placeholder="Ej. 00123456" [value]="referencia()"
                    (input)="referencia.set($any($event.target).value)"
                    class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
                </label>
              </div>
              @if (sugerenciaVoucher(); as texto) {
                <p class="text-xs text-slate-600">{{ texto }}</p>
              }
            }
          </div>
        }
        @if (medio() === 'TRANSFERENCIA' && tarjetaDisponible()) {
          <div class="flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label="Forma de la transferencia">
            <label class="flex items-center gap-2"><input type="radio" name="forma-transf" [checked]="formaTransferencia() === 'VOUCHER'" (change)="formaTransferencia.set('VOUCHER')" /> Ya transfirió o depositó (registrar voucher)</label>
            <label class="flex items-center gap-2"><input type="radio" name="forma-transf" [checked]="formaTransferencia() === 'TARJETA'" (change)="formaTransferencia.set('TARJETA')" /> Cobrar con tarjeta ahora (QR)</label>
          </div>
        }
        @if (modoTransferencia()) {
          <app-registrar-transferencia [prestamoId]="prestamoId()" [montoSugerido]="exigible()" (registrado)="transferenciaRegistrada($event)" />
        } @else {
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
          @if ((medio() !== 'YAPE' && medio() !== 'TRANSFERENCIA') || (medio() === 'YAPE' && !qrObligatorio())) {
            <button type="button" (click)="registrar()" [disabled]="!!motivoInvalido() || guardando()"
              class="rounded-md bg-vino-700 px-4 py-2 text-sm font-medium text-white hover:bg-vino-800 disabled:cursor-not-allowed disabled:opacity-50"
              [class]="conQr() ? 'ml-2 !bg-white !text-slate-700 border border-slate-300 hover:!bg-slate-50' : ''">
              {{ guardando() ? 'Registrando…' : conVoucher() ? 'Registrar pago con voucher' : conQr() ? 'Registrar sin QR (manual)' : 'Registrar pago' }}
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
  private readonly prestamos = inject(PrestamosService);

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
  protected readonly confirmacion = signal<{ monto: number; medio: MedioPago; detalle: string | null } | null>(null);
  /** Pago hecho antes (Yape o transferencia) que el cliente demuestra con su voucher. */
  protected readonly conVoucher = signal(false);
  protected readonly fechaVoucher = signal('');
  protected readonly referencia = signal('');
  protected readonly hoy = signal('');
  protected readonly fechaMinimaVoucher = computed(() => (this.hoy() ? sumarDias(this.hoy(), -DIAS_MAX_VOUCHER) : ''));
  protected readonly sugerenciaVoucher = computed(() => {
    const vencida = this.vencidas()[0];
    const base = vencida ?? this.pendientes()[0];
    if (!base) return null;
    return `Cuota N.° ${base.numero} sin mora: ${base.saldo_cuota.toFixed(2)} (vence el ${base.fecha_vencimiento.split('-').reverse().join('/')}). Ingrese el monto que figura en el voucher.`;
  });
  protected readonly qrDisponible = signal(false);
  protected readonly qrObligatorio = signal(false);
  protected readonly tarjetaDisponible = signal(false);
  /** Medio del cobro con QR: Yape, o tarjeta cuando el medio elegido es Transferencia. */
  protected readonly medioQr = computed<'YAPE' | 'TRANSFERENCIA'>(() => (this.medio() === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : 'YAPE'));
  /** Hay cobro con QR para el medio elegido: Yape (script 13) o tarjeta (script 14). */
  protected readonly conQr = computed(() =>
    !this.conVoucher() && this.medio() === 'YAPE' ? this.qrDisponible() : this.medio() === 'TRANSFERENCIA' && this.tarjetaDisponible() && this.formaTransferencia() === 'TARJETA',
  );
  /** Transferencia: ya la hizo el cliente por su cuenta; se registra con su voucher y el pago queda hecho de inmediato. */
  protected readonly formaTransferencia = signal<'VOUCHER' | 'TARJETA'>('VOUCHER');
  protected readonly modoTransferencia = computed(() => this.medio() === 'TRANSFERENCIA' && this.formaTransferencia() === 'VOUCHER');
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
    if (this.conVoucher()) return this.montoAmortizacion();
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
    if (!this.conVoucher() && this.modalidad() === 'AMORTIZACION' && monto >= this.exigible())
      return 'Una amortización debe ser menor que lo exigible; para cubrirlo elija pago total.';
    if (!this.medio()) return 'Seleccione el medio de pago.';
    if (this.conVoucher()) {
      const f = this.fechaVoucher();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return 'Ingrese la fecha del voucher.';
      if (this.hoy() && f > this.hoy()) return 'La fecha del voucher no puede ser futura.';
      if (this.fechaMinimaVoucher() && f < this.fechaMinimaVoucher()) return `El voucher no puede tener más de ${DIAS_MAX_VOUCHER} días.`;
      if (this.referencia().trim().length < 4) return 'Ingrese el número de operación del voucher.';
    }
    return null;
  });

  constructor() {
    effect(() => void this.cargar(this.prestamoId()));
    void this.prestamos
      .fechaSistema()
      .then((f) => this.hoy.set(f))
      .catch(() => undefined);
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
        ...(this.conVoucher() ? { p_fecha_operacion: this.fechaVoucher(), p_referencia: this.referencia().trim() } : {}),
      });
      this.confirmacion.set({ monto: Number(this.monto()), medio, detalle: this.detalleVoucher() });
      this.pagoId.set(pagoId);
      this.cuotas.set(await this.pagos.cuotas(this.prestamoId()));
      this.pagado.emit({ prestamoId: this.prestamoId(), pagoId });
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.guardando.set(false);
    }
  }

  /** Cierra el aviso y lleva al comprobante; si aún se está cargando, espera (hasta 5 s) a que aparezca. */
  protected verComprobante(): void {
    this.confirmacion.set(null);
    let intentos = 0;
    const ir = (): void => {
      const caja = document.getElementById('comprobante-registrado');
      if (caja && caja.offsetHeight > 40) caja.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else if (++intentos < 50) setTimeout(ir, 100);
    };
    setTimeout(ir);
  }

  protected alternarVoucher(evento: Event): void {
    const activo = (evento.target as HTMLInputElement).checked;
    this.conVoucher.set(activo);
    if (activo && !this.fechaVoucher()) this.fechaVoucher.set(this.vencidas()[0]?.fecha_vencimiento ?? this.hoy());
  }

  private detalleVoucher(): string | null {
    if (!this.conVoucher()) return null;
    const [a, m, d] = this.fechaVoucher().split('-');
    return `Voucher del ${d}/${m}/${a} · Operación ${this.referencia().trim()}`;
  }

  protected nuevoPago(): void {
    this.conVoucher.set(false);
    this.fechaVoucher.set('');
    this.referencia.set('');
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

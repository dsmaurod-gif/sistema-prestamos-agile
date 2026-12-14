import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { Aviso } from '../components/aviso';
import { ComprobantePago } from '../components/comprobante-pago';
import { Icono } from '../components/icono';
import { TEXTO_CANAL } from '../components/registrar-transferencia';
import { VoucherVisor } from '../components/voucher-visor';
import { EstadoTransferencia, Sede, Transferencia, Uuid } from '../core/contrato';
import { FechaPipe, MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { AuthService } from '../services/auth.service';
import { PrestamosService } from '../services/prestamos.service';
import { TransferenciasService } from '../services/transferencias.service';

type Filtro = EstadoTransferencia | '';

const ETIQUETA: Record<EstadoTransferencia, string> = { PENDIENTE: 'Pendiente', REALIZADO: 'Realizado', RECHAZADO: 'Rechazado' };
const ESTILO: Record<EstadoTransferencia, string> = {
  PENDIENTE: 'bg-amber-100 text-amber-800',
  REALIZADO: 'bg-emerald-100 text-emerald-800',
  RECHAZADO: 'bg-red-100 text-red-800',
};

/**
 * Transferencias y depósitos en agente registrados con su voucher.
 * Quedan PENDIENTES; un asesor o administrador las confirma (REALIZADO, se registra el pago) o las rechaza con un motivo.
 */
@Component({
  selector: 'app-transferencias',
  imports: [Aviso, Icono, MontoPipe, FechaPipe, VoucherVisor, ComprobantePago],
  template: `
    <div class="space-y-5">
      <div>
        <p class="text-sm text-slate-500">Cobranza</p>
        <h1 class="text-2xl font-bold text-slate-900">Transferencias</h1>
        <p class="text-sm text-slate-500">Pagos por transferencia o agente registrados con su voucher. Aún no son pagos hasta que se confirman.</p>
      </div>
      <app-aviso tipo="error" [mensaje]="error()" />
      <app-aviso tipo="info" [mensaje]="mensaje()" />

      <div class="flex flex-wrap items-center gap-2">
        @for (f of filtros; track f.valor) {
          <button type="button" [id]="'filtro-' + (f.valor || 'todas')" (click)="filtrar(f.valor)"
            class="rounded-full border px-3.5 py-1.5 text-sm font-medium transition"
            [class]="filtro() === f.valor ? 'border-vino-700 bg-vino-700 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'">
            {{ f.texto }}
          </button>
        }
        @if (puedeVerSedes()) {
          <select id="sel-sede-transf" [value]="sede()" (change)="cambiarSede($any($event.target).value)" class="ml-auto rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">Todas las sedes</option>
            @for (s of sedes(); track s.id) {
              <option [value]="s.id">{{ s.nombre }}</option>
            }
          </select>
        }
      </div>

      <section class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        @if (cargando() && filas().length === 0) {
          <p class="px-6 py-14 text-center text-sm text-slate-400">Cargando…</p>
        } @else if (filas().length === 0) {
          <div class="px-6 py-14 text-center">
            <app-icono nombre="bandeja" class="mx-auto h-10 w-10 text-slate-300" />
            <p class="mt-3 font-medium text-slate-700">No hay transferencias {{ filtro() ? ETIQUETA[filtro() || 'PENDIENTE'].toLowerCase() + 's' : '' }}.</p>
            <p class="mt-1 text-sm text-slate-500">Se registran desde «Cobrar», eligiendo el medio Transferencia.</p>
          </div>
        } @else {
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead class="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th class="px-3 py-2.5">Cliente</th><th class="px-3 py-2.5">Sede</th><th class="px-3 py-2.5 text-right">Monto</th>
                  <th class="px-3 py-2.5">Fecha</th><th class="px-3 py-2.5">N.° operación</th><th class="px-3 py-2.5">Estado</th><th class="px-3 py-2.5"></th>
                </tr>
              </thead>
              <tbody>
                @for (t of filas(); track t.id) {
                  <tr class="border-t border-slate-100 align-top">
                    <td class="px-3 py-2.5"><p class="font-medium text-slate-900">{{ t.cliente }}</p><p class="text-xs text-slate-500">DNI {{ t.dni }}</p></td>
                    <td class="px-3 py-2.5 text-slate-700">{{ t.sede }}</td>
                    <td class="px-3 py-2.5 text-right font-medium">{{ t.monto | monto }}</td>
                    <td class="whitespace-nowrap px-3 py-2.5 text-slate-700">{{ t.fecha_operacion | fecha }}</td>
                    <td class="px-3 py-2.5">
                      <p class="font-mono">{{ t.referencia }}</p>
                      <p class="text-xs text-slate-500">{{ canal[t.canal] }}</p>
                      @if (t.canal !== t.canal_sugerido && t.canal_sugerido !== 'OTRO') {
                        <p class="text-xs text-amber-700">El número sugiere: {{ canal[t.canal_sugerido] }}</p>
                      }
                    </td>
                    <td class="px-3 py-2.5">
                      <span class="inline-block rounded-full px-2.5 py-1 text-xs font-semibold" [class]="estilo[t.estado]">{{ etiqueta[t.estado] }}</span>
                      @if (t.estado === 'RECHAZADO' && t.motivo_rechazo) {
                        <p class="mt-1 max-w-48 text-xs text-slate-500">{{ t.motivo_rechazo }}</p>
                      }
                      @if (t.resuelto_por) {
                        <p class="mt-1 text-xs text-slate-500">por {{ t.resuelto_por }}@if (t.confirmada_auto) { (confirmación automática) }</p>
                      }
                      @if (t.ia_veredicto === 'VERIFICADO') {
                        <p class="ia-verificado mt-1 text-xs font-medium text-emerald-700">IA: voucher verificado</p>
                        @if (t.ia_datos?.destinatario) {
                          <p class="text-xs text-slate-500">Leyó: S/ {{ t.ia_datos?.monto }} · {{ t.ia_datos?.destinatario }}</p>
                        }
                      } @else if (t.ia_veredicto === 'REVISAR') {
                        <div class="ia-revisar mt-1 max-w-56 text-xs text-amber-800">
                          <p class="font-semibold">IA: revisar</p>
                          <ul class="list-disc pl-4">
                            @for (m of t.ia_motivos; track m) { <li>{{ m }}</li> }
                          </ul>
                        </div>
                      } @else if (t.ia_veredicto === 'SIN_VERIFICAR') {
                        <p class="ia-sin mt-1 text-xs text-slate-500">IA: no se pudo leer</p>
                      }
                    </td>
                    <td class="px-3 py-2.5">
                      <div class="flex flex-wrap justify-end gap-1.5">
                        <button type="button" class="btn-ver-voucher rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50" (click)="verVoucher.set(t.id)">Ver voucher</button>
                        @if (t.estado === 'PENDIENTE' && puedeResolver()) {
                          <button type="button" class="btn-confirmar rounded-lg bg-vino-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-vino-800 disabled:opacity-50" [disabled]="resolviendo() === t.id" (click)="confirmar(t)">Confirmar</button>
                          <button type="button" class="btn-rechazar rounded-lg border border-red-300 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50" (click)="rechazando.set(t)">Rechazar</button>
                        }
                        @if (t.estado === 'REALIZADO' && t.pago_id) {
                          <button type="button" class="btn-comprobante rounded-lg bg-vino-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-vino-800" (click)="verComprobante.set(t.pago_id)">Comprobante</button>
                        }
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>
    </div>

    @if (verVoucher(); as id) {
      <div class="animar-aparece fixed inset-0 z-50 flex items-center justify-center bg-vino-950/60 p-4" role="dialog" aria-modal="true" aria-label="Voucher">
        <button type="button" tabindex="-1" aria-label="Cerrar" (click)="verVoucher.set(null)" class="absolute inset-0 h-full w-full cursor-default"></button>
        <div class="relative max-h-[90vh] w-full max-w-2xl space-y-3 overflow-auto rounded-2xl bg-white p-5 shadow-2xl">
          <div class="flex items-center justify-between"><h2 class="font-semibold text-slate-900">Voucher</h2>
            <button type="button" id="btn-cerrar-voucher" (click)="verVoucher.set(null)" class="rounded-lg p-1 text-slate-500 hover:bg-slate-100" aria-label="Cerrar"><app-icono nombre="cerrar" class="h-5 w-5" /></button></div>
          <app-voucher-visor [transferenciaId]="id" />
        </div>
      </div>
    }
    @if (rechazando(); as t) {
      <div class="animar-aparece fixed inset-0 z-50 flex items-center justify-center bg-vino-950/60 p-4" role="dialog" aria-modal="true" aria-label="Rechazar transferencia">
        <div class="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-2xl">
          <h2 class="font-semibold text-slate-900">Rechazar transferencia</h2>
          <p class="text-sm text-slate-600">{{ t.cliente }} · {{ t.monto | monto }} · operación {{ t.referencia }}</p>
          <label class="block text-sm font-medium text-slate-700">Motivo
            <textarea id="txt-motivo-rechazo" rows="3" maxlength="200" [value]="motivo()" (input)="motivo.set($any($event.target).value)"
              class="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" placeholder="Ej. El abono no figura en el estado de cuenta"></textarea>
          </label>
          <div class="flex justify-end gap-2">
            <button type="button" (click)="rechazando.set(null); motivo.set('')" class="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Cancelar</button>
            <button type="button" id="btn-confirmar-rechazo" (click)="rechazar(t)" [disabled]="motivo().trim().length < 5"
              class="rounded-xl bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50">Rechazar</button>
          </div>
        </div>
      </div>
    }
    @if (verComprobante(); as pago) {
      <div class="animar-aparece fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-vino-950/60 p-4" role="dialog" aria-modal="true" aria-label="Comprobante">
        <div class="relative w-full max-w-xl space-y-3 rounded-2xl bg-white p-5 shadow-2xl">
          <div class="flex items-center justify-between"><h2 class="font-semibold text-slate-900">Comprobante</h2>
            <button type="button" id="btn-cerrar-comprobante" (click)="verComprobante.set(null)" class="rounded-lg p-1 text-slate-500 hover:bg-slate-100" aria-label="Cerrar"><app-icono nombre="cerrar" class="h-5 w-5" /></button></div>
          <app-comprobante-pago [pagoId]="pago" />
        </div>
      </div>
    }
  `,
})
export class Transferencias implements OnInit {
  private readonly servicio = inject(TransferenciasService);
  private readonly prestamos = inject(PrestamosService);
  private readonly auth = inject(AuthService);

  protected readonly etiqueta = ETIQUETA;
  protected readonly estilo = ESTILO;
  protected readonly ETIQUETA = ETIQUETA;
  protected readonly canal = TEXTO_CANAL;
  protected readonly filtros: { valor: Filtro; texto: string }[] = [
    { valor: 'PENDIENTE', texto: 'Pendientes' },
    { valor: 'REALIZADO', texto: 'Realizadas' },
    { valor: 'RECHAZADO', texto: 'Rechazadas' },
    { valor: '', texto: 'Todas' },
  ];
  protected readonly filtro = signal<Filtro>('PENDIENTE');
  protected readonly sede = signal('');
  protected readonly sedes = signal<Sede[]>([]);
  protected readonly filas = signal<Transferencia[]>([]);
  protected readonly cargando = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly mensaje = signal<string | null>(null);
  protected readonly resolviendo = signal<Uuid | null>(null);
  protected readonly verVoucher = signal<Uuid | null>(null);
  protected readonly verComprobante = signal<Uuid | null>(null);
  protected readonly rechazando = signal<Transferencia | null>(null);
  protected readonly motivo = signal('');
  protected readonly puedeResolver = computed(() => this.auth.esAsesor() || this.auth.esAdmin());
  protected readonly puedeVerSedes = computed(() => this.puedeResolver());

  async ngOnInit(): Promise<void> {
    if (this.puedeVerSedes()) this.sedes.set(await this.prestamos.listarSedes().catch(() => []));
    await this.cargar();
  }

  protected filtrar(valor: Filtro): void {
    this.filtro.set(valor);
    void this.cargar();
  }

  protected cambiarSede(valor: string): void {
    this.sede.set(valor);
    void this.cargar();
  }

  protected async confirmar(t: Transferencia): Promise<void> {
    if (this.resolviendo()) return;
    this.resolviendo.set(t.id);
    this.error.set(null);
    this.mensaje.set(null);
    try {
      const pago = await this.servicio.confirmar(t.id);
      this.mensaje.set(`Transferencia confirmada: pago registrado a nombre de ${t.cliente}. Ya puede emitir el comprobante.`);
      await this.cargar();
      this.verComprobante.set(pago);
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.resolviendo.set(null);
    }
  }

  protected async rechazar(t: Transferencia): Promise<void> {
    this.error.set(null);
    this.mensaje.set(null);
    try {
      await this.servicio.rechazar(t.id, this.motivo().trim());
      this.mensaje.set(`Transferencia de ${t.cliente} rechazada.`);
      this.rechazando.set(null);
      this.motivo.set('');
      await this.cargar();
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
  }

  private async cargar(): Promise<void> {
    this.cargando.set(true);
    try {
      this.filas.set(await this.servicio.listar(this.filtro() || null, this.sede() ? Number(this.sede()) : null));
    } catch (e) {
      this.filas.set([]);
      this.error.set(mensajeDeError(e));
    } finally {
      this.cargando.set(false);
    }
  }
}

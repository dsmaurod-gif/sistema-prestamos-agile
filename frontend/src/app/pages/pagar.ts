import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Aviso } from '../components/aviso';
import { DetallePagoVista } from '../components/detalle-pago';
import { ComprobantePago } from '../components/comprobante-pago';
import { CobroPublico, Comprobante, ResultadoPagoCobro } from '../core/contrato';
import { FormularioTarjeta } from '../components/formulario-tarjeta';
import { MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { limpiarCampo, soloDigitos } from '../core/validaciones';
import { CobrosService } from '../services/cobros.service';

const INTERVALO_BOLETA_MS = 3000;
const INTENTOS_BOLETA = 40;

/** Página pública del QR: el cliente ve el monto fijo y paga con Yape (celular y código) o con su tarjeta. */
@Component({
  selector: 'app-pagina-pagar',
  imports: [FormsModule, Aviso, MontoPipe, FormularioTarjeta, ComprobantePago, DetallePagoVista],
  template: `
    <main class="grid min-h-screen place-items-center bg-linear-to-br from-vino-900 via-vino-800 to-vino-950 px-4 py-8">
      <section class="w-full max-w-md space-y-5 rounded-2xl bg-white p-6 shadow-xl" [attr.aria-label]="titulo()">
        <h1 class="text-xl font-semibold text-slate-900">{{ titulo() }}</h1>
        <app-aviso [mensaje]="error()" />

        @if (cargando()) {
          <p class="text-sm text-slate-500">Cargando cobro…</p>
        } @else if (cobro(); as c) {
          <div class="rounded-xl bg-slate-50 p-4 text-center">
            <p class="text-sm text-slate-500">Cobro N° {{ c.numero }}</p>
            <p id="monto-cobro" class="text-3xl font-semibold text-slate-900">{{ c.monto | monto }}</p>
            <p class="text-xs text-slate-500">Monto fijo: no se puede modificar.</p>
          </div>
          <app-detalle-pago [detalle]="c.detalle" />

          @if (resultado(); as r) {
            <app-aviso [tipo]="r.estado === 'APROBADO' ? 'info' : 'advertencia'" [mensaje]="r.mensaje" />
          }

          @if (resultado()?.estado === 'APROBADO' || c.estado === 'REGISTRADO') {
            <p class="text-center text-sm font-medium text-green-700">Pago recibido. Gracias.</p>
            @if (boleta(); as b) {
              <app-comprobante-pago [datos]="b" />
            } @else {
              <p class="text-center text-sm text-slate-600">{{ avisoBoleta() }}</p>
            }
          } @else if (c.estado === 'EXPIRADO' || c.estado === 'CANCELADO') {
            <app-aviso tipo="advertencia" [mensaje]="c.estado === 'EXPIRADO' ? 'Este cobro venció. Pida un QR nuevo.' : 'Este cobro fue cancelado.'" />
          } @else if (resultado()?.estado === 'EN_PROCESO') {
            <p class="text-center text-sm text-slate-600">Su pago está en proceso. No vuelva a pagar.</p>
          } @else if (c.medio === 'TRANSFERENCIA') {
            <app-formulario-tarjeta [token]="token" (resultado)="alPagarConTarjeta($event)" />
          } @else {
            <form class="space-y-3" (ngSubmit)="pagar()">
              <label class="block">
                <span class="text-sm font-medium text-slate-700">Celular de Yape</span>
                <input name="celular" [value]="celular()" (input)="celular.set(limpiarCampo($event, digitosCelular))" inputmode="numeric" maxlength="9" autocomplete="tel-national" placeholder="9XXXXXXXX"
                  class="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
              </label>
              <label class="block">
                <span class="text-sm font-medium text-slate-700">Código de aprobación (6 dígitos de la app Yape)</span>
                <input name="otp" [value]="otp()" (input)="otp.set(limpiarCampo($event, digitosOtp))" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="123456"
                  class="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
              </label>
              <label class="block">
                <span class="text-sm font-medium text-slate-700">Correo electrónico</span>
                <input name="email" type="email" [ngModel]="email()" (ngModelChange)="email.set($event)" autocomplete="email" placeholder="correo@ejemplo.com"
                  class="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
              </label>
              @if (motivo(); as m) {
                <p class="text-xs text-slate-500">{{ m }}</p>
              }
              <button type="submit" [disabled]="!!motivo() || enviando()"
                class="w-full rounded-xl bg-vino-700 px-4 py-3 text-sm font-medium text-white hover:bg-vino-800 disabled:cursor-not-allowed disabled:opacity-50">
                {{ enviando() ? 'Procesando…' : 'Pagar ' + (c.monto | monto) }}
              </button>
            </form>
          }
        }
      </section>
    </main>
  `,
})
export class Pagar implements OnInit {
  private readonly ruta = inject(ActivatedRoute);
  private readonly cobros = inject(CobrosService);

  protected readonly cobro = signal<CobroPublico | null>(null);
  protected readonly cargando = signal(true);
  protected readonly enviando = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly resultado = signal<ResultadoPagoCobro | null>(null);

  protected readonly boleta = signal<Comprobante | null>(null);
  protected readonly avisoBoleta = signal('Estamos generando su boleta…');
  private temporizador: ReturnType<typeof setTimeout> | null = null;
  private intentos = 0;
  private activo = true;

  protected readonly limpiarCampo = limpiarCampo;
  protected readonly digitosCelular = (v: string): string => soloDigitos(v, 9);
  protected readonly digitosOtp = (v: string): string => soloDigitos(v, 6);
  protected readonly celular = signal('');
  protected readonly otp = signal('');
  protected readonly email = signal('');
  protected readonly token = this.ruta.snapshot.paramMap.get('token') ?? '';
  protected readonly titulo = computed(() => (this.cobro()?.medio === 'TRANSFERENCIA' ? 'Pago con tarjeta' : 'Pago con Yape'));

  protected readonly motivo = computed(() => {
    if (!/^\d{9}$/.test(this.celular().trim())) return 'El celular de Yape tiene 9 dígitos.';
    if (!/^\d{6}$/.test(this.otp().trim())) return 'El código de la app Yape tiene 6 dígitos.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.email().trim())) return 'Ingrese un correo válido.';
    return null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.activo = false;
      if (this.temporizador) clearTimeout(this.temporizador);
    });
  }

  async ngOnInit(): Promise<void> {
    try {
      const c = await this.cobros.publico(this.token);
      this.cobro.set(c);
      if (!c) this.error.set('El enlace de cobro no es válido.');
      else if (c.estado === 'REGISTRADO') void this.esperarBoleta();
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.cargando.set(false);
    }
  }

  /** El formulario de tarjeta ya cobró: se muestra el resultado y se actualiza el estado del cobro. */
  protected async alPagarConTarjeta(r: ResultadoPagoCobro): Promise<void> {
    this.error.set(null);
    this.resultado.set(r);
    if (r.estado !== 'RECHAZADO') void this.esperarBoleta();
    try {
      this.cobro.set(await this.cobros.publico(this.token));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
  }

  protected async pagar(): Promise<void> {
    if (this.enviando() || this.motivo()) return;
    this.enviando.set(true);
    this.error.set(null);
    try {
      const r = await this.cobros.pagar({ token: this.token, celular: this.celular().trim(), otp: this.otp().trim(), email: this.email().trim() });
      this.resultado.set(r);
      if (r.estado !== 'RECHAZADO') void this.esperarBoleta();
      this.cobro.set(await this.cobros.publico(this.token));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.enviando.set(false);
    }
  }

  /** El pago lo registra la pantalla del trabajador al confirmarlo: se consulta hasta que aparezca la boleta. */
  private async esperarBoleta(): Promise<void> {
    if (!this.activo || this.boleta()) return;
    try {
      const b = await this.cobros.boleta(this.token);
      if (b) {
        this.boleta.set(b);
        this.cobro.set(await this.cobros.publico(this.token));
        return;
      }
    } catch {
      // La consulta se repite; si no llega, abajo se indica pedirla al trabajador.
    }
    if (++this.intentos >= INTENTOS_BOLETA) {
      this.avisoBoleta.set('Pida su boleta al trabajador que lo atendió.');
      return;
    }
    this.temporizador = setTimeout(() => void this.esperarBoleta(), INTERVALO_BOLETA_MS);
  }
}

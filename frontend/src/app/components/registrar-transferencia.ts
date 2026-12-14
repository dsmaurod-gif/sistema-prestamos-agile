import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ComprobantePago } from './comprobante-pago';
import { CanalTransferencia, ConfigLecturaIA, FechaISO, ResultadoVerificacion, Uuid } from '../core/contrato';
import { mensajeDeError } from '../core/supabase';
import { PrestamosService } from '../services/prestamos.service';
import { TransferenciasService } from '../services/transferencias.service';
import { Icono } from './icono';

const DIAS_MAX = 7;
const MAX_KB = 3072;
const MIN_LADO = 200;

export const TEXTO_CANAL: Record<CanalTransferencia, string> = {
  AGENTE: 'Agente (depósito)',
  APP_BANCO: 'App o banca por internet',
  OTRO: 'Otro',
};

/** Misma heurística que fn_detectar_canal: solo dígitos; 6-7 = agente, 8-12 = app del banco. */
export function sugerirCanal(referencia: string): CanalTransferencia {
  const r = referencia.trim();
  if (!/^\d+$/.test(r)) return 'OTRO';
  if (r.length >= 6 && r.length <= 7) return 'AGENTE';
  if (r.length >= 8 && r.length <= 12) return 'APP_BANCO';
  return 'OTRO';
}

/** Tipo real del archivo según sus primeros bytes (no según su extensión). */
async function tipoReal(archivo: File): Promise<'image/jpeg' | 'image/png' | 'application/pdf' | null> {
  const b = new Uint8Array(await archivo.slice(0, 8).arrayBuffer());
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf';
  return null;
}

function aBase64(archivo: File): Promise<string> {
  return new Promise((ok, fallo) => {
    const lector = new FileReader();
    lector.onload = () => ok(String(lector.result).split(',')[1] ?? '');
    lector.onerror = () => fallo(new Error('No se pudo leer el archivo.'));
    lector.readAsDataURL(archivo);
  });
}

function sumarDias(fecha: string, dias: number): string {
  const [a, m, d] = fecha.split('-').map(Number);
  const f = new Date(a, m - 1, d + dias);
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
}

/**
 * Registro de una transferencia o depósito en agente que el cliente hizo por su cuenta.
 * Pide N.° de operación, fecha, monto y el voucher (obligatorio). Queda PENDIENTE hasta que un asesor la confirme.
 */
@Component({
  selector: 'app-registrar-transferencia',
  imports: [RouterLink, Icono, ComprobantePago],
  template: `
    @if (registrada()) {
      <div id="transferencia-registrada" class="space-y-2 rounded-xl border p-4" role="status"
        [class]="confirmada() ? 'border-emerald-300 bg-emerald-50' : 'border-amber-300 bg-amber-50'">
        @if (confirmada()) {
          <p class="flex items-center gap-2 font-semibold text-emerald-900"><app-icono nombre="reloj" class="h-5 w-5" /> Pago registrado: el voucher fue verificado con IA</p>
          <p class="text-sm text-emerald-900">
            Monto, fecha, número de operación y destinatario coinciden. El pago ya figura en la cuenta del cliente
            (marcado como automático, un asesor puede revisarlo). Este es su comprobante:
          </p>
          @if (pagoAuto(); as pago) {
            <div class="rounded-xl bg-white p-3"><app-comprobante-pago [pagoId]="pago" /></div>
          }
        } @else {
          <p class="flex items-center gap-2 font-semibold text-amber-900"><app-icono nombre="reloj" class="h-5 w-5" /> Transferencia registrada: PENDIENTE de confirmación</p>
          <p class="text-sm text-amber-900">
            Aún no es un pago: la deuda del cliente no cambia hasta que un asesor o administrador la confirme.
            Al confirmarla se registra el pago con la fecha del voucher y se emite el comprobante.
          </p>
          @if (config().activa) {
            <p id="lectura-ia-verificado" class="text-sm font-medium text-emerald-800">Voucher verificado con IA: todo coincide. Un asesor solo debe confirmarla.</p>
          }
        }
        <div class="flex flex-wrap gap-2">
          <a routerLink="/transferencias" class="rounded-xl bg-vino-700 px-4 py-2 text-sm font-medium text-white hover:bg-vino-800">Ver transferencias</a>
          <button type="button" id="btn-otra-transferencia" (click)="registrada.set(false)"
            class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Registrar otra</button>
        </div>
      </div>
    } @else {
      <div class="space-y-4 rounded-xl border border-vino-200 bg-vino-50/40 p-4">
        <p class="text-sm text-slate-700">
          El cliente transfirió o depositó en un agente por su cuenta. Registre los datos de su voucher: el pago
          queda <strong>pendiente</strong> hasta que se confirme.
        </p>
        <div class="grid gap-4 sm:grid-cols-2">
          <label class="block">
            <span class="text-sm font-medium text-slate-700">Monto del voucher (S/)</span>
            <input id="inp-monto-transf" type="number" min="0.01" step="0.01" inputmode="decimal" [value]="monto()"
              (input)="monto.set($any($event.target).value)"
              class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
          </label>
          <label class="block">
            <span class="text-sm font-medium text-slate-700">Fecha del pago</span>
            <input id="inp-fecha-transf" type="date" [value]="fecha()" [min]="fechaMinima()" [max]="hoy()"
              (input)="fecha.set($any($event.target).value)"
              class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
          </label>
          <label class="block">
            <span class="text-sm font-medium text-slate-700">N.° de operación</span>
            <input id="inp-ref-transf" type="text" maxlength="40" placeholder="Ej. 48291736" [value]="referencia()"
              (input)="cambiarReferencia($any($event.target).value)"
              class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
          </label>
          <label class="block">
            <span class="text-sm font-medium text-slate-700">¿Cómo pagó?</span>
            <select id="sel-canal-transf" [value]="canal()" (change)="elegirCanal($any($event.target).value)"
              class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm">
              <option value="">Seleccione…</option>
              @for (c of canales; track c.valor) {
                <option [value]="c.valor">{{ c.texto }}</option>
              }
            </select>
          </label>
        </div>
        @if (avisoCanal(); as texto) {
          <p id="aviso-canal" class="text-xs text-slate-600">{{ texto }}</p>
        }
        <div>
          <span class="text-sm font-medium text-slate-700">Voucher (foto o PDF) — obligatorio</span>
          <input id="inp-voucher-transf" type="file" accept="image/jpeg,image/png,application/pdf" (change)="elegirArchivo($event)"
            class="mt-1 block w-full rounded-xl border border-dashed border-slate-300 bg-white px-3 py-2.5 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-vino-50 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-vino-800" />
          <p class="mt-1 text-xs text-slate-500">JPG, PNG o PDF de hasta 3 MB. Debe verse el N.° de operación, la fecha y el monto.</p>
          @if (vistaPrevia(); as url) {
            <img [src]="url" alt="Vista previa del voucher" class="mt-2 max-h-48 rounded-lg border border-slate-200" />
          } @else if (archivo()?.type === 'application/pdf') {
            <p class="mt-2 flex items-center gap-2 text-sm text-slate-700"><app-icono nombre="documento" class="h-5 w-5 text-vino-700" /> {{ archivo()?.name }}</p>
          }
          @if (errorArchivo(); as e) {
            <p id="error-voucher" class="mt-1 text-sm text-red-700">{{ e }}</p>
          }
        </div>
        @if (motivoInvalido(); as motivo) {
          <p class="text-sm text-amber-700">{{ motivo }}</p>
        }
        @if (error(); as e) {
          <p class="text-sm text-red-700" role="alert">{{ e }}</p>
        }
        @if (config().activa && !motivoInvalido()) {
          <div id="bloque-verificacion" class="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
            @if (verificadoVigente(); as v) {
              <p id="verificacion-ok" class="font-semibold text-emerald-800">Voucher verificado con IA: es un comprobante real y coincide con los datos.</p>
              @if (v.leido; as l) {
                <p class="text-xs text-slate-600">La IA leyó: S/ {{ l.monto }} · {{ l.fecha }} · operación {{ l.numero_operacion }} · {{ l.destinatario }}</p>
              }
            } @else {
              <p class="text-slate-700">Antes de registrar, la IA debe verificar que el voucher es real y que coincide con estos datos.</p>
              @if (verificacion(); as v) {
                @if (claveVerificada() === claveActual() && v.veredicto !== 'VERIFICADO') {
                  <div id="verificacion-fallida" class="rounded-lg bg-amber-50 p-2 text-amber-900">
                    <p class="font-semibold">{{ v.veredicto === 'REVISAR' ? 'La IA no pudo validar este voucher:' : 'No se pudo verificar el voucher:' }}</p>
                    <ul class="list-disc pl-5">
                      @for (m of v.motivos; track m) { <li>{{ m }}</li> }
                    </ul>
                    <p class="mt-1 text-xs">{{ v.veredicto === 'REVISAR' ? 'Corrija los datos o adjunte el voucher correcto y verifique de nuevo.' : 'Puede intentarlo otra vez.' }}</p>
                  </div>
                }
              }
              <button type="button" id="btn-verificar-voucher" (click)="verificar()" [disabled]="verificando()"
                class="rounded-md border border-vino-700 bg-white px-4 py-2 text-sm font-medium text-vino-800 hover:bg-vino-50 disabled:cursor-not-allowed disabled:opacity-50">
                {{ verificando() ? 'Verificando el voucher con IA…' : 'Verificar voucher con IA' }}
              </button>
            }
          </div>
        }
        <button type="button" id="btn-registrar-transferencia" (click)="registrar()" [disabled]="!!motivoInvalido() || guardando() || bloqueadoPorIA()"
          class="rounded-md bg-vino-700 px-4 py-2 text-sm font-medium text-white hover:bg-vino-800 disabled:cursor-not-allowed disabled:opacity-50">
          {{ guardando() ? 'Registrando…' : 'Registrar transferencia (queda pendiente)' }}
        </button>
        @if (bloqueadoPorIA() && !motivoInvalido()) {
          <p class="text-xs text-slate-500">El registro se habilita cuando la IA verifica el voucher.</p>
        }
      </div>
    }
  `,
})
export class RegistrarTransferencia {
  private readonly servicio = inject(TransferenciasService);
  private readonly prestamos = inject(PrestamosService);

  readonly prestamoId = input.required<Uuid>();
  /** Cuota que se sugiere cubrir (para rellenar el monto). */
  readonly montoSugerido = input<number | null>(null);
  readonly registradaTransferencia = output<Uuid>();

  protected readonly canales = (Object.keys(TEXTO_CANAL) as CanalTransferencia[]).map((valor) => ({ valor, texto: TEXTO_CANAL[valor] }));
  protected readonly hoy = signal('');
  protected readonly fechaMinima = computed(() => (this.hoy() ? sumarDias(this.hoy(), -DIAS_MAX) : ''));
  protected readonly monto = signal('');
  protected readonly fecha = signal('');
  protected readonly referencia = signal('');
  protected readonly canal = signal<CanalTransferencia | ''>('');
  protected readonly archivo = signal<File | null>(null);
  protected readonly vistaPrevia = signal<string | null>(null);
  protected readonly errorArchivo = signal<string | null>(null);
  protected readonly guardando = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly registrada = signal(false);
  protected readonly confirmada = signal(false);
  /** Pago registrado por la confirmación automática: se muestra su comprobante de inmediato. */
  protected readonly pagoAuto = signal<Uuid | null>(null);
  protected readonly config = signal<ConfigLecturaIA>({ activa: false, automatica: false, monto_max_auto: 0 });
  protected readonly verificando = signal(false);
  protected readonly verificacion = signal<ResultadoVerificacion | null>(null);
  /** Datos y archivo con los que se pidió la verificación: si algo cambia, ya no vale. */
  protected readonly claveVerificada = signal('');

  protected readonly claveActual = computed(() => {
    const f = this.archivo();
    return [this.prestamoId(), this.monto().trim(), this.fecha(), this.referencia().trim(), f ? `${f.name}|${f.size}|${f.lastModified}` : ''].join('#');
  });
  /** La verificación solo vale para exactamente los datos y el archivo con los que se pidió. */
  protected readonly verificadoVigente = computed(() => {
    const v = this.verificacion();
    return v && v.veredicto === 'VERIFICADO' && this.claveVerificada() === this.claveActual() ? v : null;
  });
  /** Con la IA activa, no se puede registrar sin una verificación vigente (la base de datos también lo exige). */
  protected readonly bloqueadoPorIA = computed(() => this.config().activa && !this.verificadoVigente());
  private canalTocado = false;

  protected readonly avisoCanal = computed(() => {
    const ref = this.referencia().trim();
    if (ref.length < 4) return null;
    const sugerido = sugerirCanal(ref);
    if (sugerido === 'OTRO') return 'Con letras o guiones no se puede saber el canal por el número: elíjalo manualmente.';
    const texto = sugerido === 'AGENTE' ? 'un agente' : 'la app del banco';
    const discrepa = this.canal() && this.canal() !== sugerido ? ' No coincide con lo elegido: revise el voucher.' : '';
    return `Por la cantidad de dígitos parece un pago hecho en ${texto} (es solo una sugerencia).${discrepa}`;
  });

  protected readonly motivoInvalido = computed(() => {
    const m = this.monto().trim();
    if (!/^\d+(\.\d{1,2})?$/.test(m) || !(Number(m) > 0)) return 'Ingrese el monto del voucher (máximo 2 decimales).';
    const f = this.fecha();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return 'Ingrese la fecha del pago.';
    if (this.hoy() && f > this.hoy()) return 'La fecha del pago no puede ser futura.';
    if (this.fechaMinima() && f < this.fechaMinima()) return `El voucher no puede tener más de ${DIAS_MAX} días.`;
    const r = this.referencia().trim();
    if (r.length < 4) return 'Ingrese el número de operación.';
    if (!/^[A-Za-z0-9-]+$/.test(r)) return 'El número de operación solo puede tener letras, números y guiones.';
    if (!this.canal()) return 'Indique si pagó por agente o por la app del banco.';
    if (this.errorArchivo()) return 'Corrija el voucher.';
    if (!this.archivo()) return 'Adjunte el voucher: es obligatorio.';
    return null;
  });

  constructor() {
    effect(() => {
      this.prestamoId();
      untracked(() => this.reiniciar());
    });
    effect(() => {
      const sugerido = this.montoSugerido();
      if (sugerido && !untracked(() => this.monto())) this.monto.set(sugerido.toFixed(2));
    });
    void this.servicio.configLectura().then((c) => this.config.set(c));
    void this.prestamos
      .fechaSistema()
      .then((f) => {
        this.hoy.set(f);
        if (!this.fecha()) this.fecha.set(f);
      })
      .catch(() => undefined);
  }

  protected elegirCanal(valor: CanalTransferencia | ''): void {
    this.canal.set(valor);
    this.canalTocado = true;
  }

  protected cambiarReferencia(valor: string): void {
    this.referencia.set(valor);
    // Mientras el trabajador no elija un canal, se adelanta el que sugiere el número
    if (!this.canalTocado && valor.trim().length >= 4) {
      const s = sugerirCanal(valor);
      this.canal.set(s === 'OTRO' ? '' : s);
    }
  }

  protected async elegirArchivo(evento: Event): Promise<void> {
    const entrada = evento.target as HTMLInputElement;
    const f = entrada.files?.[0] ?? null;
    this.liberarVista();
    this.archivo.set(null);
    this.errorArchivo.set(null);
    if (!f) return;
    if (f.size > MAX_KB * 1024) return this.rechazarArchivo(entrada, `El archivo pesa más de ${MAX_KB / 1024} MB.`);
    if (f.size < 1024) return this.rechazarArchivo(entrada, 'El archivo es demasiado pequeño para ser un voucher.');
    const tipo = await tipoReal(f);
    if (!tipo) return this.rechazarArchivo(entrada, 'El voucher debe ser una imagen JPG o PNG, o un PDF.');
    if (tipo !== 'application/pdf') {
      const url = URL.createObjectURL(f);
      try {
        const bmp = await createImageBitmap(f);
        const ok = bmp.width >= MIN_LADO && bmp.height >= MIN_LADO;
        bmp.close();
        if (!ok) {
          URL.revokeObjectURL(url);
          return this.rechazarArchivo(entrada, `La imagen es muy pequeña (mínimo ${MIN_LADO} × ${MIN_LADO} px): no se leería el voucher.`);
        }
        this.vistaPrevia.set(url);
      } catch {
        URL.revokeObjectURL(url);
        return this.rechazarArchivo(entrada, 'La imagen está dañada o no se puede abrir.');
      }
    }
    this.archivo.set(f);
  }

  protected async registrar(): Promise<void> {
    const f = this.archivo();
    const canal = this.canal();
    if (this.motivoInvalido() || !f || !canal || this.guardando() || this.bloqueadoPorIA()) return;
    this.guardando.set(true);
    this.error.set(null);
    try {
      const id = await this.servicio.registrar({
        prestamo: this.prestamoId(),
        monto: Number(this.monto()),
        fecha: this.fecha() as FechaISO,
        referencia: this.referencia().trim(),
        canal,
        voucherBase64: await aBase64(f),
      });
      // Ya verificada por la IA: si está activa la confirmación automática (y no pasa el tope), el pago se registra sola
      const pago = this.config().activa && this.config().automatica ? await this.servicio.confirmarAutomatica(id) : null;
      this.confirmada.set(pago !== null);
      this.pagoAuto.set(pago);
      this.registrada.set(true);
      this.reiniciar(false);
      this.registradaTransferencia.emit(id);
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.guardando.set(false);
    }
  }

  /** La IA lee el voucher y la base compara lo leído con lo ingresado. Solo con VERIFICADO se habilita el registro. */
  protected async verificar(): Promise<void> {
    const f = this.archivo();
    if (this.motivoInvalido() || !f || this.verificando()) return;
    this.verificando.set(true);
    this.error.set(null);
    const clave = this.claveActual();
    try {
      const r = await this.servicio.verificarVoucher({
        prestamo: this.prestamoId(),
        monto: Number(this.monto()),
        fecha: this.fecha() as FechaISO,
        referencia: this.referencia().trim(),
        canal: (this.canal() || 'OTRO') as CanalTransferencia,
        voucherBase64: await aBase64(f),
      });
      this.claveVerificada.set(clave);
      this.verificacion.set(r);
    } catch (e) {
      this.verificacion.set(null);
      this.error.set(mensajeDeError(e));
    } finally {
      this.verificando.set(false);
    }
  }

  private rechazarArchivo(entrada: HTMLInputElement, mensaje: string): void {
    entrada.value = '';
    this.errorArchivo.set(mensaje);
  }

  private liberarVista(): void {
    const url = this.vistaPrevia();
    if (url) URL.revokeObjectURL(url);
    this.vistaPrevia.set(null);
  }

  private reiniciar(quitarAviso = true): void {
    this.liberarVista();
    this.monto.set('');
    this.fecha.set(this.hoy());
    this.referencia.set('');
    this.canal.set('');
    this.canalTocado = false;
    this.archivo.set(null);
    this.errorArchivo.set(null);
    this.error.set(null);
    this.verificacion.set(null);
    this.claveVerificada.set('');
    if (quitarAviso) {
      this.registrada.set(false);
      this.confirmada.set(false);
      this.pagoAuto.set(null);
    }
  }
}

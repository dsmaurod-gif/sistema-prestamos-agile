import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, HostListener, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Aviso } from '../components/aviso';
import { Icono } from '../components/icono';
import { RegistrarPago } from '../components/registrar-pago';
import {
  ColorCartera,
  EstadoCartera,
  FilaCartera,
  PrestamoHistorial,
  Sede,
  Uuid,
} from '../core/contrato';
import { formatearFecha, formatearMonto } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { AuthService } from '../services/auth.service';
import { PrestamosService } from '../services/prestamos.service';

/** Fila de la tabla: el préstamo y, si está en la cartera operativa, su color de vencimiento. */
type FilaTabla = PrestamoHistorial & { color: ColorCartera | null };

type FiltroEstado = '' | EstadoCartera;

const LIMITE_LISTADO = 200;

/** Color del estado: rojo = moroso, amarillo = vence hoy, verde = vence esta semana (requisito 2). */
const CLASE_COLOR: Record<ColorCartera, string> = {
  ROJO: 'bg-red-600 text-white',
  AMARILLO: 'bg-amber-300 text-amber-950',
  VERDE: 'bg-emerald-500 text-white',
  NEUTRO: 'bg-slate-100 text-slate-700',
};
const AYUDA_COLOR: Record<ColorCartera, string> = {
  ROJO: 'Moroso: tiene cuotas vencidas',
  AMARILLO: 'Vence hoy',
  VERDE: 'Vence esta semana',
  NEUTRO: 'Vence este mes',
};
/** Los más urgentes arriba. */
const ORDEN_COLOR: Record<ColorCartera, number> = { ROJO: 0, AMARILLO: 1, VERDE: 2, NEUTRO: 3 };

const TEXTO_ESTADO: Record<EstadoCartera, string> = {
  VIGENTE: 'Vigente', MOROSO: 'Moroso', PAGADO: 'Pagado', JUDICIAL: 'Judicial',
};
/** Estado sin color de vencimiento (se ve al buscar pagados, judiciales o préstamos fuera del mes). */
const CLASE_ESTADO: Record<EstadoCartera, string> = {
  VIGENTE: 'bg-slate-100 text-slate-700', MOROSO: 'bg-red-600 text-white',
  PAGADO: 'bg-slate-900 text-white', JUDICIAL: 'bg-violet-100 text-violet-800',
};

/** Primer y último día del mes de una fecha 'AAAA-MM-DD' (si no hay fecha, el mes actual). */
function rangoDelMes(fecha: string): { desde: string; hasta: string } {
  const [a, m] = /^\d{4}-\d{2}/.test(fecha)
    ? fecha.split('-').map(Number)
    : [new Date().getFullYear(), new Date().getMonth() + 1];
  const ultimo = new Date(a, m, 0).getDate();
  const mes = `${a}-${String(m).padStart(2, '0')}`;
  return { desde: `${mes}-01`, hasta: `${mes}-${String(ultimo).padStart(2, '0')}` };
}

/** Primer día del mes que está `delta` meses después (o antes) del mes de una fecha 'AAAA-MM-DD'. */
function mesDesplazado(fecha: string, delta: number): string {
  const [a, m] = fecha.split('-').map(Number);
  const d = new Date(a, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

/** 'Diciembre de 2026' a partir de una fecha 'AAAA-MM-DD'. */
function nombreDelMes(fecha: string): string {
  if (!/^\d{4}-\d{2}/.test(fecha)) return '';
  const [a, m] = fecha.split('-').map(Number);
  const texto = new Intl.DateTimeFormat('es-PE', { month: 'long', year: 'numeric' }).format(new Date(a, m - 1, 1));
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/**
 * Pantalla principal: una sola tabla de préstamos con filtros.
 *
 * Se navega por mes con Anterior y Siguiente (por defecto el actual). Cada mes muestra la cuota que vence ese mes:
 * sin pagar sale en la lista de cobro; pagada (aunque fuera por adelantado) sale en Pagados. Los morosos de hoy
 * salen en todos los meses y el estado y el color se calculan con la fecha de hoy.
 * Judiciales (pasó a judicial este mes) se limita al mes actual.
 *
 * Sin filtros muestra solo la cartera operativa de la sede del usuario: vigentes con una cuota por cobrar
 * en el mes elegido y morosos (requisito 1). Los pagados, los judiciales y los préstamos de otras sedes
 * aparecen solo al buscarlos con los filtros. El estado se pinta según el vencimiento (requisito 2):
 * rojo moroso, amarillo vence hoy, verde vence esta semana. Al pagarse sale de la lista y solo se ve,
 * con el estado en negro, al buscar los Pagados.
 */
@Component({
  selector: 'app-pagina-inicio',
  host: { class: 'block' },
  imports: [Aviso, RouterLink, Icono, RegistrarPago],
  template: `
    <div
      class="flex flex-col gap-6"
      [style.height.px]="alto()"
      [style.margin-bottom.px]="alto() ? -24 : null"
    >
      <!-- ══ Cabecera ══ -->
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p class="text-xs font-semibold uppercase tracking-widest text-vino-700">Inicio</p>
          <h1 class="mt-1 text-3xl font-bold tracking-tight text-slate-900">Préstamos</h1>
          <p class="mt-1 text-slate-500">{{ nombreSede() }} al {{ hoyTexto() }}.</p>
        </div>
        <a
          routerLink="/prestamos/nuevo"
          class="flex items-center gap-2 rounded-xl bg-vino-700 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-vino-700/25 transition hover:bg-vino-800"
        >
          <app-icono nombre="mas" class="h-5 w-5" /> Nuevo préstamo
        </a>
      </div>

      <app-aviso [mensaje]="error()" />

      @if (cobrando(); as id) {
        <div class="space-y-2">
          <div class="flex justify-end">
            <button type="button" (click)="cobrando.set(null)" class="text-sm font-semibold text-vino-700 hover:text-vino-900">Cerrar cobro</button>
          </div>
          <app-registrar-pago [prestamoId]="id" (pagado)="alPagar()" />
        </div>
      }

      <!-- ══ Filtros + Tabla de préstamos ══ -->
      <div class="grid min-h-[28rem] flex-1 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(16rem,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        <!-- Filtros (derecha) -->
        <aside class="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:sticky lg:top-20 lg:col-start-2 lg:row-start-1" aria-label="Filtros">
          <div class="flex items-center justify-between">
            <h2 class="flex items-center gap-2 font-semibold text-slate-900">
              <app-icono nombre="demo" class="h-5 w-5 text-vino-700" /> Filtros
            </h2>
            <button type="button" (click)="limpiarFiltros()" class="text-sm font-medium text-vino-700 hover:text-vino-900">Limpiar</button>
          </div>

          <div>
            <span class="block text-sm font-medium text-slate-700">Estado</span>
            <div class="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1" role="group" aria-label="Estado del préstamo">
              @for (e of estados; track e.valor) {
                <button
                  type="button"
                  (click)="fijarEstado(e.valor)"
                  [attr.aria-pressed]="estadoFiltro() === e.valor"
                  class="rounded-lg px-2 py-1.5 text-xs font-semibold transition"
                  [class]="estadoFiltro() === e.valor ? 'bg-vino-700 text-white shadow' : 'text-slate-600 hover:bg-white'"
                >
                  {{ e.texto }}
                </button>
              }
            </div>
          </div>

          <div>
            <label class="block text-sm font-medium text-slate-700" for="sel-filtro-sede">Sede</label>
            <select
              id="sel-filtro-sede"
              [value]="sedeFiltro()"
              (change)="cambiarSedeFiltro($event)"
              class="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-vino-500 focus:ring-4 focus:ring-vino-100"
            >
              <option value="" [selected]="sedeFiltro() === ''">Todas las sedes</option>
              @for (sede of sedes(); track sede.id) {
                <option [value]="sede.id" [selected]="sedeFiltro() === '' + sede.id">{{ sede.nombre }}</option>
              }
            </select>
          </div>

          <div>
            <span class="block text-sm font-medium text-slate-700">Mes</span>
            <p id="txt-mes" class="mt-1.5 rounded-xl bg-slate-50 py-2 text-center text-sm font-semibold text-slate-900" aria-live="polite">{{ mesTexto() }}</p>
            <div class="mt-2 grid grid-cols-2 gap-2" role="group" aria-label="Mes de la lista">
              <button type="button" id="btn-mes-anterior" (click)="cambiarMes(-1)" [disabled]="!puedeAnterior()" aria-label="Mes anterior" class="disabled:cursor-not-allowed disabled:opacity-40 rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 transition hover:border-vino-300 hover:bg-vino-50 hover:text-vino-800">‹ Anterior</button>
              <button type="button" id="btn-mes-siguiente" (click)="cambiarMes(1)" [disabled]="!puedeSiguiente()" aria-label="Mes siguiente" class="disabled:cursor-not-allowed disabled:opacity-40 rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 transition hover:border-vino-300 hover:bg-vino-50 hover:text-vino-800">Siguiente ›</button>
            </div>
            @if (!esMesActual()) {
              <button type="button" (click)="irAlMesActual()" class="mt-2 text-sm font-medium text-vino-700 hover:text-vino-900">Ir al mes actual</button>
            }
          </div>
        </aside>

        <!-- Tabla (izquierda) -->
        <section class="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-start-1 lg:row-start-1 lg:h-full">
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
            <h2 class="flex items-center gap-2 font-semibold text-slate-900">
              <app-icono nombre="prestamos" class="h-5 w-5 text-vino-700" /> Préstamos
            </h2>
            @if (!cargando()) {
              <p class="text-sm text-slate-500">
                {{ filasTabla().length }} resultado(s)
                @if (prestamosLista().length >= limite) {
                  · se muestran los {{ limite }} más recientes
                }
              </p>
            } @else {
              <p class="text-sm text-slate-400">Actualizando…</p>
            }
          </div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-100 px-5 py-2 text-xs text-slate-500" aria-label="Significado de los colores del estado">
            @if (esMesActual()) {
              <span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-full bg-amber-300"></span>Vence hoy</span>
              <span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-full bg-emerald-500"></span>Vence esta semana</span>
            }
            <span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-full bg-red-600"></span>Moroso</span>
            <span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-full bg-slate-900"></span>Pagado</span>
          </div>

          @if (cargando() && filasTabla().length === 0) {
            <p class="px-6 py-16 text-center text-sm text-slate-400">Cargando préstamos…</p>
          } @else if (filasTabla().length === 0) {
            <div class="px-6 py-16 text-center">
              <app-icono nombre="buscar" class="mx-auto h-10 w-10 text-slate-300" />
              @if (modoCartera()) {
                <p class="mt-3 font-medium text-slate-700">No hay cuotas por cobrar en {{ mesTexto() }} ni morosos.</p>
                <p class="mt-1 text-sm text-slate-500">Los pagados y judiciales se ven al buscarlos con los filtros.</p>
              } @else {
                <p class="mt-3 font-medium text-slate-700">No hay préstamos que coincidan con los filtros.</p>
                <p class="mt-1 text-sm text-slate-500">Cambia o limpia los filtros para ver más resultados.</p>
              }
            </div>
          } @else {
            <div class="min-h-64 max-h-[calc(100vh-15rem)] overflow-auto scroll-fino lg:max-h-none lg:min-h-0 lg:flex-1" [class.opacity-60]="cargando()" [style.flex]="cobrando() ? '0 1 auto' : null" [style.max-height]="cobrando() ? '32rem' : null">
              <table class="min-w-full text-sm">
                <thead class="sticky top-0 z-10 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_0_var(--color-slate-200)]">
                  <tr>
                    <th scope="col" class="px-5 py-3 font-medium">Cliente</th>
                    @if (!sedeFiltro()) {
                      <th scope="col" class="px-3 py-3 font-medium">Sede</th>
                    }
                    <th scope="col" class="px-3 py-3 text-right font-medium">Monto</th>
                    <th scope="col" class="px-3 py-3 font-medium">Plazo</th>
                    <th scope="col" class="px-3 py-3 font-medium">Fecha</th>
                    <th scope="col" class="px-3 py-3 font-medium">Estado</th>
                    <th scope="col" class="px-5 py-3"></th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  @for (prestamo of filasTabla(); track prestamo.id) {
                    <tr class="transition hover:bg-vino-50/40">
                      <td class="px-5 py-2.5">
                        <p class="font-medium text-slate-900">{{ prestamo.nombres }} {{ prestamo.apellidos }}</p>
                        <p class="text-xs text-slate-500">DNI {{ prestamo.dni }}</p>
                      </td>
                      @if (!sedeFiltro()) {
                        <td class="whitespace-nowrap px-3 py-2.5 text-slate-700">{{ prestamo.sede }}</td>
                      }
                      <td class="whitespace-nowrap px-3 py-2.5 text-right font-medium text-slate-900">{{ fmtMonto(prestamo.monto) }}</td>
                      <td class="whitespace-nowrap px-3 py-2.5 text-slate-700">{{ prestamo.plazo_meses }} {{ prestamo.plazo_meses === 1 ? 'mes' : 'meses' }}</td>
                      <td class="whitespace-nowrap px-3 py-2.5 text-slate-700">{{ fmtFecha(prestamo.fecha_desembolso) }}</td>
                      <td class="whitespace-nowrap px-3 py-2.5"><span class="rounded-full px-2.5 py-1 text-xs font-semibold" [class]="claseBadge(prestamo)" [attr.title]="ayudaBadge(prestamo)">{{ textoBadge(prestamo) }}</span></td>
                      <td class="whitespace-nowrap px-5 py-2.5 text-right">
                        <div class="flex items-center justify-end gap-2">
                          @if (puedeCobrar(prestamo)) {
                            <button type="button" (click)="cobrar(prestamo.id)" class="rounded-lg bg-vino-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-vino-800">Cobrar</button>
                          }
                          <a [routerLink]="['/prestamos']" [queryParams]="{ id: prestamo.id }" class="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-vino-300 hover:bg-vino-50 hover:text-vino-800">
                            <app-icono nombre="ojo" class="h-4 w-4" /> Ver
                          </a>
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
    </div>
  `,
})
export class Inicio implements OnInit {
  private readonly anfitrion = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly auth = inject(AuthService);
  private readonly prestamos = inject(PrestamosService);

  // ── Cartera operativa (vigentes del mes + morosos): define qué se ve sin filtros y el color ──
  /** Todos pueden cambiar de sede; el asesor general y el administrador parten de todas las sedes, el asesor de sede de la suya. */
  protected readonly puedeVerTodasLasSedes = this.auth.puedeVerTodasLasSedes;
  protected readonly sedes = signal<Sede[]>([]);
  protected readonly datosCartera = signal<FilaCartera[]>([]);
  protected readonly hoy = signal('');
  /** Mes que se consulta: primer día ('AAAA-MM-01'). Empieza en el mes de hoy. */
  protected readonly mes = signal('');
  protected readonly mesActual = computed(() => (this.hoy() ? rangoDelMes(this.hoy()).desde : ''));
  /** Límites de navegación: 12 meses atrás y hasta el plazo máximo (60 meses) hacia adelante. */
  protected readonly mesMinimo = computed(() => (this.mesActual() ? mesDesplazado(this.mesActual(), -12) : ''));
  protected readonly mesMaximo = computed(() => (this.mesActual() ? mesDesplazado(this.mesActual(), 60) : '9999-12-01'));
  protected readonly puedeAnterior = computed(() => !this.mesMinimo() || (this.mes() || this.mesActual()) > this.mesMinimo());
  protected readonly puedeSiguiente = computed(() => !this.mesMaximo() || (this.mes() || this.mesActual()) < this.mesMaximo());
  protected readonly esMesActual = computed(() => !this.mes() || this.mes() === this.mesActual());
  protected readonly mesTexto = computed(() => nombreDelMes(this.mes() || this.mesActual() || this.hoy()));
  protected readonly cargandoCartera = signal(true);
  protected readonly cobrando = signal<Uuid | null>(null);
  protected readonly error = signal<string | null>(null);

  protected readonly hoyTexto = computed(() => formatearFecha(this.hoy()));
  protected readonly nombreSede = computed(() => {
    const sede = this.sedeFiltro();
    if (!sede) return 'Todas las sedes';
    return this.sedes().find((s) => s.id === Number(sede))?.nombre ?? this.auth.trabajador()?.sedes?.nombre ?? 'la sede';
  });

  // ── Tabla de préstamos (filtros) ──
  protected readonly prestamosLista = signal<PrestamoHistorial[]>([]);
  protected readonly estadoFiltro = signal<FiltroEstado>('');
  /** Sede para la tabla y la cartera: '' = todas, '1' = sede 1, etc. Siempre string para el <select>. */
  private readonly sedeInicial = this.auth.puedeVerTodasLasSedes() ? '' : String(this.auth.trabajador()?.sede_id ?? '');
  protected readonly sedeFiltro = signal<string>(this.sedeInicial);
  protected readonly estados: { valor: FiltroEstado; texto: string }[] = [
    { valor: 'PAGADO', texto: 'Pagados' },
    { valor: 'JUDICIAL', texto: 'Judiciales' },
  ];
  protected readonly cargandoTabla = signal(false);
  protected readonly cargando = computed(() => this.cargandoTabla() || this.cargandoCartera());
  /** Hay una búsqueda en curso por estado (pagados/judiciales). Cambiar de sede no cambia el tipo de lista: sigue siendo la cartera de esa sede. */
  protected readonly filtroActivo = computed(() => !!this.estadoFiltro());
  /** Sin búsqueda: solo la cartera operativa (vigentes del mes + morosos). */
  protected readonly modoCartera = computed(() => !this.filtroActivo());
  private readonly colorPorPrestamo = computed(
    () => new Map<Uuid, ColorCartera>(this.datosCartera().map((f) => [f.prestamo_id, f.color])),
  );
  /** Filas de la tabla con su color de vencimiento. Sin búsqueda, solo las de la cartera operativa. */
  protected readonly filasTabla = computed<FilaTabla[]>(() => {
    const colores = this.colorPorPrestamo();
    const filas: FilaTabla[] = this.prestamosLista().map((p) => ({ ...p, color: colores.get(p.id) ?? null }));
    if (!this.modoCartera()) return filas;
    return filas
      .filter((f) => f.color !== null)
      .sort((a, b) => ORDEN_COLOR[a.color ?? 'NEUTRO'] - ORDEN_COLOR[b.color ?? 'NEUTRO']);
  });
  protected readonly limite = LIMITE_LISTADO;
  private consulta = 0;
  private consultaCartera = 0;
  /** Filtros con los que se cargó lo que hay en pantalla: si cambian, lo anterior se borra para no mostrar filas que no corresponden. */
  private claveLista = '';
  private claveCartera = '';

  // ── Alto de la pantalla: en escritorio la página ocupa justo el alto de la ventana y solo la tabla hace scroll ──
  /** Alto (px) del contenido en pantallas anchas; null = alto natural (celular y tableta). */
  protected readonly alto = signal<number | null>(null);

  constructor() {
    const destruccion = inject(DestroyRef);
    // Al abrir o cerrar el panel de cobro cambia el contenido de arriba: se recalcula el alto (con el panel abierto la página crece y hace scroll normal)
    effect(() => {
      this.cobrando();
      setTimeout(() => this.ajustarAlto());
    });
    afterNextRender(() => {
      this.ajustarAlto();
      // Avisos que aparecen o desaparecen arriba (fecha simulada, errores) mueven la tabla: se recalcula.
      const observador = new ResizeObserver(() => this.ajustarAlto());
      observador.observe(document.body);
      destruccion.onDestroy(() => observador.disconnect());
    });
  }

  @HostListener('window:resize')
  protected ajustarAlto(): void {
    if (this.cobrando() || !window.matchMedia('(min-width: 1024px)').matches) {
      this.alto.set(null);
      return;
    }
    const arriba = this.anfitrion.nativeElement.getBoundingClientRect().top + window.scrollY;
    // 24 px de aire abajo; nunca menos de 28 rem para que la tabla siga siendo usable en ventanas muy bajas
    this.alto.set(Math.max(448, Math.floor(window.innerHeight - arriba - 25)));
  }

  async ngOnInit(): Promise<void> {
    try {
      const [sedes, hoy] = await Promise.all([this.prestamos.listarSedes(), this.prestamos.fechaSistema()]);
      this.sedes.set(sedes);
      this.hoy.set(hoy);
      this.mes.set(rangoDelMes(hoy).desde);
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
    await Promise.all([this.cargarCartera(), this.cargarPrestamos()]);
  }

  // ── Cartera ──

  protected cobrar(id: Uuid): void {
    this.cobrando.set(id);
  }

  protected puedeCobrar(fila: FilaTabla): boolean {
    return this.estadoFiltro() !== 'PAGADO' && (fila.estado === 'VIGENTE' || fila.estado === 'MOROSO');
  }

  /** Tras un pago se recarga: si el préstamo ya no está al día de este mes ni es moroso, sale de la lista. */
  protected async alPagar(): Promise<void> {
    await Promise.all([this.cargarCartera(), this.cargarPrestamos()]);
  }

  private async cargarCartera(): Promise<void> {
    const numero = ++this.consultaCartera;
    this.cargandoCartera.set(true);
    this.error.set(null);
    try {
      const sede = this.sedeFiltro();
      const todas = !sede;
      const mes = this.mes() || null;
      const clave = `${sede}|${mes}`;
      if (clave !== this.claveCartera) this.datosCartera.set([]);
      const datos = await this.prestamos.cartera(
        { p_sede: todas ? null : Number(sede), p_todas: todas, p_mes: mes },
      );
      // Si mientras tanto se pidió otro mes, esta respuesta ya está vieja: se descarta.
      if (numero === this.consultaCartera) {
        this.datosCartera.set(datos);
        this.claveCartera = clave;
      }
    } catch (e) {
      if (numero !== this.consultaCartera) return;
      this.datosCartera.set([]);
      this.error.set(mensajeDeError(e));
    } finally {
      if (numero === this.consultaCartera) this.cargandoCartera.set(false);
    }
  }

  // ── Tabla de préstamos ──

  protected async cargarPrestamos(): Promise<void> {
    const numero = ++this.consulta;
    this.cargandoTabla.set(true);
    this.error.set(null);
    try {
      const sede = this.sedeFiltro();
      const estado = this.estadoFiltro();
      // Al cambiar de estado, sede o mes se vacía la lista: así no se ve un instante la lista anterior con la etiqueta nueva.
      const clave = `${estado}|${sede}|${estado === 'PAGADO' ? this.mes() || this.hoy() : ''}`;
      if (clave !== this.claveLista) this.prestamosLista.set([]);
      let filas = await this.prestamos.buscar({
        // Pagados no es el estado del préstamo sino "la cuota del mes está pagada": se filtra abajo.
        p_estado: estado === 'JUDICIAL' ? 'JUDICIAL' : null,
        p_sede: sede ? Number(sede) : null,
        p_limite: LIMITE_LISTADO,
      });
      if (estado === 'PAGADO') {
        // Pagados del mes elegido: la cuota que vence ese mes ya está pagada (sin importar cuándo se pagó).
        // Un préstamo moroso no cuenta como pagado: sigue en rojo hasta saldar toda su deuda vencida.
        const { desde, hasta } = rangoDelMes(this.mes() || this.hoy());
        const ids = await this.prestamos.idsConCuotaDelMesPagada(desde, hasta);
        filas = filas.filter((f) => ids.has(f.id) && f.estado !== 'MOROSO');
      }
      // Judiciales: todos los clientes en cobranza judicial, sin importar el mes (ya filtrados por p_estado).
      if (numero === this.consulta) {
        this.prestamosLista.set(filas);
        this.claveLista = clave;
      }
    } catch (error) {
      if (numero !== this.consulta) return;
      this.prestamosLista.set([]);
      this.error.set(mensajeDeError(error));
    } finally {
      if (numero === this.consulta) this.cargandoTabla.set(false);
    }
  }

  // ── Filtros ──

  /** Solo Pagados y Judiciales: pulsar de nuevo el botón activo quita el filtro. */
  protected fijarEstado(valor: FiltroEstado): void {
    this.estadoFiltro.set(this.estadoFiltro() === valor ? '' : valor);
    void this.cargarPrestamos();
  }

  /** Anterior / Siguiente: cambia el mes de la lista de cobro y de Pagados. */
  protected cambiarMes(delta: number): void {
    const nuevo = mesDesplazado(this.mes() || this.mesActual(), delta);
    if (nuevo < this.mesMinimo() || nuevo > this.mesMaximo()) return;
    this.mes.set(nuevo);
    void Promise.all([this.cargarCartera(), this.cargarPrestamos()]);
  }

  protected irAlMesActual(): void {
    this.mes.set(this.mesActual());
    void Promise.all([this.cargarCartera(), this.cargarPrestamos()]);
  }

  protected cambiarSedeFiltro(evento: Event): void {
    this.sedeFiltro.set((evento.target as HTMLSelectElement).value);
    void Promise.all([this.cargarPrestamos(), this.cargarCartera()]);
  }

  protected limpiarFiltros(): void {
    this.estadoFiltro.set('');
    // Vuelve al valor por defecto de la sede
    this.sedeFiltro.set(this.sedeInicial);
    this.mes.set(this.mesActual());
    void Promise.all([this.cargarCartera(), this.cargarPrestamos()]);
  }

  // ── Formato ──

  protected fmtMonto(valor: number): string {
    return formatearMonto(valor);
  }

  protected fmtFecha(valor: string): string {
    return formatearFecha(valor);
  }

  protected claseBadge(fila: FilaTabla): string {
    if (this.estadoFiltro() === 'PAGADO') return CLASE_ESTADO.PAGADO;
    if (fila.color && fila.estado !== 'PAGADO' && fila.estado !== 'JUDICIAL') return CLASE_COLOR[fila.color];
    return CLASE_ESTADO[fila.estado];
  }

  protected textoBadge(fila: FilaTabla): string {
    return this.estadoFiltro() === 'PAGADO' ? TEXTO_ESTADO.PAGADO : TEXTO_ESTADO[fila.estado];
  }

  protected ayudaBadge(fila: FilaTabla): string | null {
    if (this.estadoFiltro() === 'PAGADO') return `Cuota de ${this.mesTexto()} pagada`;
    if (fila.color === 'NEUTRO' && !this.esMesActual()) return `Vence en ${this.mesTexto()}`;
    return fila.color ? AYUDA_COLOR[fila.color] : null;
  }
}

import { Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Aviso } from '../components/aviso';
import { Icono } from '../components/icono';
import { PagoRegistrado, RegistrarPago } from '../components/registrar-pago';
import {
  Cliente,
  ColorCartera,
  EstadoCartera,
  FilaCartera,
  PrestamoHistorial,
  Sede,
  Uuid,
} from '../core/contrato';
import { FechaPipe, formatearFecha, formatearMonto, MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { limpiarCampo, limpiarNombre, soloDigitos } from '../core/validaciones';
import { AuthService } from '../services/auth.service';
import { ClientesService } from '../services/clientes.service';
import { PrestamosService } from '../services/prestamos.service';

/** Tiempo que una fila recién pagada se ve en negro antes de salir de la vista (requisito 2.2). */
export const PAGO_VISIBLE_MS = 5000;

type Bloque = FilaCartera['bloque'];
type ColorFila = ColorCartera | 'NEGRO';
type FilaVista = Omit<FilaCartera, 'color'> & { color: ColorFila };
interface FilaPagada { fila: FilaVista; posicion: number; }

type FiltroEstado = '' | EstadoCartera;
type TipoFecha = 'DESEMBOLSO' | 'VENCIMIENTO';

const LIMITE_LISTADO = 200;

const ESTILO: Record<ColorFila, { texto: string; fila: string; etiqueta: string }> = {
  NEGRO: { texto: 'Pago aplicado', fila: 'bg-slate-900 text-white', etiqueta: 'bg-white text-slate-900' },
  ROJO: { texto: 'Moroso', fila: 'border-l-4 border-l-red-600', etiqueta: 'bg-red-600 text-white' },
  AMARILLO: { texto: 'Vence hoy', fila: 'border-l-4 border-l-amber-400', etiqueta: 'bg-amber-300 text-amber-950' },
  VERDE: { texto: 'Esta semana', fila: 'border-l-4 border-l-emerald-500', etiqueta: 'bg-emerald-500 text-white' },
  NEUTRO: { texto: 'Este mes', fila: 'border-l-4 border-l-slate-200', etiqueta: 'bg-slate-100 text-slate-700' },
};

const TEXTO_ESTADO: Record<EstadoCartera, string> = {
  VIGENTE: 'Vigente', MOROSO: 'Moroso', PAGADO: 'Pagado', JUDICIAL: 'Judicial',
};
const CLASE_ESTADO: Record<EstadoCartera, string> = {
  VIGENTE: 'bg-emerald-100 text-emerald-800', MOROSO: 'bg-red-100 text-red-800',
  PAGADO: 'bg-slate-100 text-slate-700', JUDICIAL: 'bg-amber-100 text-amber-900',
};

const limpiarBusquedaCliente = (valor: string): string =>
  /^\s*\d/.test(valor) ? soloDigitos(valor, 8) : limpiarNombre(valor, 60);

/**
 * Pantalla principal unificada: arriba los filtros con la tabla de préstamos de la sede,
 * abajo la cartera operativa del mes (bloques MES y MOROSO) con color y cobro directo.
 *
 * Por defecto muestra solo la sede del usuario (vigentes + morosos). Los pagados y judiciales
 * aparecen al buscarlos con los filtros. ADMIN y ASESOR pueden cambiar la sede o ver todas.
 */
@Component({
  selector: 'app-pagina-inicio',
  imports: [Aviso, RouterLink, Icono, RegistrarPago, MontoPipe, FechaPipe],
  template: `
    <div class="space-y-6">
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

      <!-- ══ Filtros + Tabla de préstamos ══ -->
      <div class="grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(16rem,1fr)]">
        <!-- Filtros (derecha) -->
        <aside class="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:sticky lg:top-20 lg:col-start-2 lg:row-start-1" aria-label="Filtros">
          <div class="flex items-center justify-between">
            <h2 class="flex items-center gap-2 font-semibold text-slate-900">
              <app-icono nombre="demo" class="h-5 w-5 text-vino-700" /> Filtros
            </h2>
            <button type="button" (click)="limpiarFiltros()" class="text-sm font-medium text-vino-700 hover:text-vino-900">Limpiar</button>
          </div>

          <div>
            <label class="block text-sm font-medium text-slate-700" for="inp-filtro-cliente">Cliente</label>
            @if (clienteFiltro(); as cliente) {
              <div class="animar-aparece mt-1.5 flex items-center justify-between gap-2 rounded-xl border border-vino-200 bg-vino-50/60 px-3 py-2.5 text-sm">
                <span class="min-w-0">
                  <strong class="block truncate text-slate-900">{{ cliente.nombres }} {{ cliente.apellidos }}</strong>
                  <span class="text-xs text-slate-500">DNI {{ cliente.dni }}</span>
                </span>
                <button type="button" (click)="quitarCliente()" aria-label="Quitar cliente" class="text-slate-400 transition hover:text-vino-700">
                  <app-icono nombre="cerrar" class="h-5 w-5" />
                </button>
              </div>
            } @else {
              <div class="mt-1.5 flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 transition focus-within:border-vino-500 focus-within:ring-4 focus-within:ring-vino-100">
                <app-icono nombre="buscar" class="h-4 w-4 text-slate-400" />
                <input
                  id="inp-filtro-cliente"
                  type="search"
                  maxlength="60"
                  autocomplete="off"
                  [value]="busquedaCliente()"
                  (input)="cambiarBusquedaCliente($event)"
                  (keydown.enter)="buscarClientes()"
                  placeholder="DNI o nombre"
                  class="min-w-0 flex-1 bg-transparent py-2.5 text-sm outline-none placeholder:text-slate-400"
                />
                <button type="button" (click)="buscarClientes()" [disabled]="buscandoCliente() || !busquedaCliente().trim()" class="text-xs font-semibold text-vino-700 disabled:text-slate-300">
                  {{ buscandoCliente() ? '…' : 'Buscar' }}
                </button>
              </div>
              <p class="mt-1 text-xs text-slate-400">DNI: 8 dígitos. Nombre: solo letras.</p>
              @if (resultadosClientes().length > 0) {
                <ul class="animar-aparece mt-2 max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-sm scroll-fino">
                  @for (cliente of resultadosClientes(); track cliente.id) {
                    <li>
                      <button type="button" (click)="seleccionarCliente(cliente)" class="block w-full px-3 py-2 text-left text-sm transition hover:bg-vino-50/60">
                        <span class="block truncate font-medium text-slate-900">{{ cliente.nombres }} {{ cliente.apellidos }}</span>
                        <span class="text-xs text-slate-500">DNI {{ cliente.dni }}</span>
                      </button>
                    </li>
                  }
                </ul>
              }
              @if (clientesSinResultados()) {
                <p class="mt-2 text-sm text-slate-600">No se encontraron clientes con ese DNI o nombre.</p>
              }
            }
          </div>

          <div>
            <span class="block text-sm font-medium text-slate-700">Estado</span>
            <div class="mt-1.5 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1" role="group" aria-label="Estado del préstamo">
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

          @if (puedeVerTodasLasSedes()) {
            <div>
              <label class="block text-sm font-medium text-slate-700" for="sel-filtro-sede">Sede</label>
              <select
                id="sel-filtro-sede"
                [value]="sedeFiltro() ?? ''"
                (change)="cambiarSedeFiltro($event)"
                class="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-vino-500 focus:ring-4 focus:ring-vino-100"
              >
                <option value="">Todas las sedes</option>
                @for (sede of sedes(); track sede.id) {
                  <option [value]="sede.id">{{ sede.nombre }}</option>
                }
              </select>
            </div>
          }

          <div>
            <label class="block text-sm font-medium text-slate-700" for="sel-tipo-fecha">Rango de fechas</label>
            <select
              id="sel-tipo-fecha"
              [value]="tipoFecha()"
              (change)="cambiarTipoFecha($event)"
              class="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-vino-500 focus:ring-4 focus:ring-vino-100"
            >
              <option value="DESEMBOLSO">Por fecha de desembolso</option>
              <option value="VENCIMIENTO">Por vencimiento de cuota</option>
            </select>
            <div class="mt-2 grid grid-cols-2 gap-2">
              <label class="block text-xs text-slate-500">
                Desde
                <input id="inp-desde" type="date" [value]="desde()" (change)="cambiarFecha($event, 'desde')" class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-2 py-2 text-sm text-slate-900 outline-none focus:border-vino-500 focus:ring-4 focus:ring-vino-100" />
              </label>
              <label class="block text-xs text-slate-500">
                Hasta
                <input id="inp-hasta" type="date" [value]="hasta()" (change)="cambiarFecha($event, 'hasta')" class="mt-1 w-full rounded-xl border border-slate-300 bg-white px-2 py-2 text-sm text-slate-900 outline-none focus:border-vino-500 focus:ring-4 focus:ring-vino-100" />
              </label>
            </div>
          </div>
        </aside>

        <!-- Tabla (izquierda) -->
        <section class="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-start-1 lg:row-start-1">
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
            <h2 class="flex items-center gap-2 font-semibold text-slate-900">
              <app-icono nombre="prestamos" class="h-5 w-5 text-vino-700" /> Préstamos
            </h2>
            @if (!cargandoTabla()) {
              <p class="text-sm text-slate-500">
                {{ prestamosLista().length }} resultado(s)
                @if (prestamosLista().length >= limite) {
                  · se muestran los {{ limite }} más recientes
                }
              </p>
            } @else {
              <p class="text-sm text-slate-400">Actualizando…</p>
            }
          </div>

          @if (cargandoTabla() && prestamosLista().length === 0) {
            <p class="px-6 py-16 text-center text-sm text-slate-400">Cargando préstamos…</p>
          } @else if (prestamosLista().length === 0) {
            <div class="px-6 py-16 text-center">
              <app-icono nombre="buscar" class="mx-auto h-10 w-10 text-slate-300" />
              <p class="mt-3 font-medium text-slate-700">No hay préstamos que coincidan con los filtros.</p>
              <p class="mt-1 text-sm text-slate-500">Cambia o limpia los filtros para ver más resultados.</p>
            </div>
          } @else {
            <div class="max-h-[calc(100vh-15rem)] min-h-64 overflow-auto scroll-fino" [class.opacity-60]="cargandoTabla()">
              <table class="min-w-full text-sm">
                <thead class="sticky top-0 z-10 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_0_var(--color-slate-200)]">
                  <tr>
                    <th scope="col" class="px-5 py-3 font-medium">Cliente</th>
                    @if (puedeVerTodasLasSedes()) {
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
                  @for (prestamo of prestamosLista(); track prestamo.id) {
                    <tr class="transition hover:bg-vino-50/40">
                      <td class="px-5 py-2.5">
                        <p class="font-medium text-slate-900">{{ prestamo.nombres }} {{ prestamo.apellidos }}</p>
                        <p class="text-xs text-slate-500">DNI {{ prestamo.dni }}</p>
                      </td>
                      @if (puedeVerTodasLasSedes()) {
                        <td class="whitespace-nowrap px-3 py-2.5 text-slate-700">{{ prestamo.sede }}</td>
                      }
                      <td class="whitespace-nowrap px-3 py-2.5 text-right font-medium text-slate-900">{{ fmtMonto(prestamo.monto) }}</td>
                      <td class="whitespace-nowrap px-3 py-2.5 text-slate-700">{{ prestamo.plazo_meses }} {{ prestamo.plazo_meses === 1 ? 'mes' : 'meses' }}</td>
                      <td class="whitespace-nowrap px-3 py-2.5 text-slate-700">{{ fmtFecha(prestamo.fecha_desembolso) }}</td>
                      <td class="whitespace-nowrap px-3 py-2.5"><span class="rounded-full px-2.5 py-1 text-xs font-semibold" [class]="claseEstado(prestamo.estado)">{{ textoEstado(prestamo.estado) }}</span></td>
                      <td class="whitespace-nowrap px-5 py-2.5 text-right">
                        <a [routerLink]="['/prestamos']" [queryParams]="{ id: prestamo.id }" class="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-vino-300 hover:bg-vino-50 hover:text-vino-800">
                          <app-icono nombre="ojo" class="h-4 w-4" /> Ver
                        </a>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>
      </div>

      <!-- ══ Cartera operativa del mes (bloques MES + MOROSO) ══ -->
      @if (cobrando(); as id) {
        <div class="space-y-2">
          <div class="flex justify-end">
            <button type="button" (click)="cobrando.set(null)" class="text-sm font-semibold text-vino-700 hover:text-vino-900">Cerrar cobro</button>
          </div>
          <app-registrar-pago [prestamoId]="id" (pagado)="alPagarCartera($event)" />
        </div>
      }

      <div class="grid gap-6 lg:grid-cols-2">
        @for (b of bloques; track b.id) {
          <section class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" [attr.aria-label]="b.titulo">
            <header class="border-b border-slate-100 px-5 py-4">
              <h2 class="font-semibold text-slate-900">{{ b.titulo }}</h2>
              <p class="text-xs text-slate-500">{{ b.ayuda }}</p>
            </header>
            @if (cargandoCartera()) {
              <p class="p-4 text-sm text-slate-500">Cargando…</p>
            } @else if (filasCartera(b.id).length === 0) {
              <p class="p-4 text-sm text-slate-500">{{ b.vacio }}</p>
            } @else {
              <ul class="divide-y divide-slate-100">
                @for (f of filasCartera(b.id); track f.prestamo_id) {
                  <li class="flex flex-wrap items-center gap-3 px-4 py-3 text-sm" [class]="estilo(f.color).fila">
                    <div class="min-w-0 flex-1">
                      <p class="font-medium">{{ f.apellidos }}, {{ f.nombres }}</p>
                      <p class="text-xs opacity-75">DNI {{ f.dni }}@if (sedeFiltro() === null) { · {{ f.sede }} }</p>
                    </div>
                    <div class="text-right">
                      <p class="font-semibold">{{ f.monto_exigible | monto }}</p>
                      <p class="text-xs opacity-75">
                        @if (f.bloque === 'MOROSO') {
                          {{ f.dias_atraso }} días de atraso
                        } @else {
                          Vence {{ f.fecha_vencimiento | fecha }}
                        }
                      </p>
                    </div>
                    <span class="rounded-full px-2.5 py-1 text-xs font-semibold" [class]="estilo(f.color).etiqueta">{{ estilo(f.color).texto }}</span>
                    @if (f.color !== 'NEGRO') {
                      <div class="flex gap-2">
                        <button type="button" (click)="cobrar(f.prestamo_id)" class="rounded-lg bg-vino-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-vino-800">Cobrar</button>
                        <a [routerLink]="['/prestamos']" [queryParams]="{ id: f.prestamo_id }" class="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-vino-300 hover:bg-vino-50 hover:text-vino-800">Detalle</a>
                      </div>
                    }
                  </li>
                }
              </ul>
            }
          </section>
        }
      </div>
    </div>
  `,
})
export class Inicio implements OnInit, OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly prestamos = inject(PrestamosService);
  private readonly clientesService = inject(ClientesService);

  // ── Cartera (bloques MES / MOROSO) ──
  protected readonly bloques: { id: Bloque; titulo: string; ayuda: string; vacio: string }[] = [
    { id: 'MES', titulo: 'Préstamos vigentes del mes', ayuda: 'Próxima cuota vence este mes', vacio: 'No hay cuotas por vencer este mes.' },
    { id: 'MOROSO', titulo: 'Préstamos morosos', ayuda: 'Con cuotas vencidas, del atraso más antiguo al más reciente', vacio: 'No hay préstamos morosos.' },
  ];
  protected readonly esAsesor = this.auth.esAsesor;
  protected readonly esAdmin = this.auth.esAdmin;
  /** ASESOR o ADMIN pueden ver todas las sedes y cambiar el filtro. */
  protected readonly puedeVerTodasLasSedes = computed(() => this.esAsesor() || this.esAdmin());
  protected readonly sedes = signal<Sede[]>([]);
  protected readonly datosCartera = signal<FilaCartera[]>([]);
  private readonly pagadas = signal<FilaPagada[]>([]);
  protected readonly hoy = signal('');
  protected readonly cargandoCartera = signal(true);
  protected readonly cobrando = signal<Uuid | null>(null);
  protected readonly error = signal<string | null>(null);
  private readonly temporizadores = new Set<ReturnType<typeof setTimeout>>();

  protected readonly hoyTexto = computed(() => formatearFecha(this.hoy()));
  protected readonly nombreSede = computed(() => {
    const sede = this.sedeFiltro();
    if (sede === null) return 'Todas las sedes';
    const id = Number(sede);
    return this.sedes().find((s) => s.id === id)?.nombre ?? this.auth.trabajador()?.sedes?.nombre ?? 'la sede';
  });

  // ── Tabla de préstamos (filtros) ──
  protected readonly prestamosLista = signal<PrestamoHistorial[]>([]);
  protected readonly resultadosClientes = signal<Cliente[]>([]);
  protected readonly clienteFiltro = signal<Cliente | null>(null);
  protected readonly busquedaCliente = signal('');
  protected readonly estadoFiltro = signal<FiltroEstado>('');
  /** Sede para la tabla y la cartera: TRABAJADOR ve su sede; ADMIN/ASESOR ven todas por defecto. */
  protected readonly sedeFiltro = signal<number | null>(
    this.auth.esAsesor() || this.auth.esAdmin() ? null : (this.auth.trabajador()?.sede_id ?? null),
  );
  protected readonly tipoFecha = signal<TipoFecha>('DESEMBOLSO');
  protected readonly desde = signal('');
  protected readonly hasta = signal('');
  protected readonly estados: { valor: FiltroEstado; texto: string }[] = [
    { valor: '', texto: 'Todos' },
    { valor: 'VIGENTE', texto: 'Vigentes' },
    { valor: 'MOROSO', texto: 'Morosos' },
    { valor: 'PAGADO', texto: 'Pagados' },
    { valor: 'JUDICIAL', texto: 'Judiciales' },
  ];
  protected readonly cargandoTabla = signal(false);
  protected readonly buscandoCliente = signal(false);
  protected readonly clientesSinResultados = signal(false);
  protected readonly limite = LIMITE_LISTADO;
  private consulta = 0;

  async ngOnInit(): Promise<void> {
    try {
      const [sedes, hoy] = await Promise.all([this.prestamos.listarSedes(), this.prestamos.fechaSistema()]);
      this.sedes.set(sedes);
      this.hoy.set(hoy);
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
    await Promise.all([this.cargarCartera(), this.cargarPrestamos()]);
  }

  ngOnDestroy(): void {
    this.temporizadores.forEach(clearTimeout);
  }

  // ── Cartera ──

  protected filasCartera(bloque: Bloque): FilaVista[] {
    const filas: FilaVista[] = this.datosCartera().filter((f) => f.bloque === bloque);
    for (const p of this.pagadas().filter((p) => p.fila.bloque === bloque).sort((a, b) => a.posicion - b.posicion)) {
      filas.splice(Math.min(p.posicion, filas.length), 0, p.fila);
    }
    return filas;
  }

  protected estilo(color: ColorFila) {
    return ESTILO[color];
  }

  protected cobrar(id: Uuid): void {
    this.cobrando.set(id);
  }

  protected async alPagarCartera(pago: PagoRegistrado): Promise<void> {
    const antes = this.bloques.map((b) => ({ bloque: b.id, filas: this.filasCartera(b.id) }));
    await this.cargarCartera();
    await this.cargarPrestamos();
    const nuevas: FilaPagada[] = [];
    for (const { bloque, filas } of antes) {
      const posicion = filas.findIndex((f) => f.prestamo_id === pago.prestamoId && f.color !== 'NEGRO');
      const sigue = this.datosCartera().some((f) => f.bloque === bloque && f.prestamo_id === pago.prestamoId);
      if (posicion >= 0 && !sigue) nuevas.push({ fila: { ...filas[posicion], color: 'NEGRO' }, posicion });
    }
    if (nuevas.length === 0) return;
    this.pagadas.update((p) => [...p, ...nuevas]);
    const t = setTimeout(() => {
      this.temporizadores.delete(t);
      this.pagadas.update((p) => p.filter((x) => !nuevas.includes(x)));
    }, PAGO_VISIBLE_MS);
    this.temporizadores.add(t);
  }

  private async cargarCartera(): Promise<void> {
    this.error.set(null);
    try {
      const puedeOtrasSedes = this.puedeVerTodasLasSedes();
      const sede = this.sedeFiltro();
      const todas = sede === null;
      this.datosCartera.set(
        await this.prestamos.cartera(
          puedeOtrasSedes ? { p_sede: todas ? null : sede, p_todas: todas } : {},
        ),
      );
    } catch (e) {
      this.datosCartera.set([]);
      this.error.set(mensajeDeError(e));
    } finally {
      this.cargandoCartera.set(false);
    }
  }

  // ── Tabla de préstamos ──

  protected async cargarPrestamos(): Promise<void> {
    const numero = ++this.consulta;
    this.cargandoTabla.set(true);
    this.error.set(null);
    try {
      const filas = await this.prestamos.buscar({
        p_cliente: this.clienteFiltro()?.id ?? null,
        p_estado: this.estadoFiltro() || null,
        p_sede: this.sedeFiltro(),
        p_tipo_fecha: this.tipoFecha(),
        p_desde: this.desde() || null,
        p_hasta: this.hasta() || null,
        p_limite: LIMITE_LISTADO,
      });
      if (numero === this.consulta) this.prestamosLista.set(filas);
    } catch (error) {
      if (numero !== this.consulta) return;
      this.prestamosLista.set([]);
      this.error.set(mensajeDeError(error));
    } finally {
      if (numero === this.consulta) this.cargandoTabla.set(false);
    }
  }

  // ── Filtros ──

  protected cambiarBusquedaCliente(evento: Event): void {
    this.busquedaCliente.set(limpiarCampo(evento, limpiarBusquedaCliente));
    this.resultadosClientes.set([]);
    this.clientesSinResultados.set(false);
  }

  protected async buscarClientes(): Promise<void> {
    const texto = this.busquedaCliente().trim();
    if (!texto || this.buscandoCliente()) return;
    this.buscandoCliente.set(true);
    this.error.set(null);
    this.clientesSinResultados.set(false);
    try {
      const encontrados = await this.clientesService.buscar(texto);
      this.resultadosClientes.set(encontrados);
      this.clientesSinResultados.set(encontrados.length === 0);
    } catch (error) {
      this.error.set(mensajeDeError(error));
    } finally {
      this.buscandoCliente.set(false);
    }
  }

  protected seleccionarCliente(cliente: Cliente): void {
    this.clienteFiltro.set(cliente);
    this.resultadosClientes.set([]);
    this.busquedaCliente.set('');
    void this.cargarPrestamos();
  }

  protected quitarCliente(): void {
    this.clienteFiltro.set(null);
    void this.cargarPrestamos();
  }

  protected fijarEstado(valor: FiltroEstado): void {
    this.estadoFiltro.set(valor);
    void this.cargarPrestamos();
  }

  protected cambiarSedeFiltro(evento: Event): void {
    const valor = (evento.target as HTMLSelectElement).value;
    this.sedeFiltro.set(valor ? Number(valor) : null);
    this.pagadas.set([]);
    void Promise.all([this.cargarPrestamos(), this.cargarCartera()]);
  }

  protected cambiarTipoFecha(evento: Event): void {
    this.tipoFecha.set((evento.target as HTMLSelectElement).value as TipoFecha);
    if (this.desde() || this.hasta()) void this.cargarPrestamos();
  }

  protected cambiarFecha(evento: Event, campo: 'desde' | 'hasta'): void {
    (campo === 'desde' ? this.desde : this.hasta).set((evento.target as HTMLInputElement).value);
    void this.cargarPrestamos();
  }

  protected limpiarFiltros(): void {
    this.busquedaCliente.set('');
    this.resultadosClientes.set([]);
    this.clientesSinResultados.set(false);
    this.clienteFiltro.set(null);
    this.estadoFiltro.set('');
    // Para TRABAJADOR vuelve a la sede propia; para ADMIN/ASESOR a "todas"
    this.sedeFiltro.set(this.puedeVerTodasLasSedes() ? null : (this.auth.trabajador()?.sede_id ?? null));
    this.tipoFecha.set('DESEMBOLSO');
    this.desde.set('');
    this.hasta.set('');
    void this.cargarPrestamos();
  }

  // ── Formato ──

  protected fmtMonto(valor: number): string {
    return formatearMonto(valor);
  }

  protected fmtFecha(valor: string): string {
    return formatearFecha(valor);
  }

  protected textoEstado(estado: EstadoCartera): string {
    return TEXTO_ESTADO[estado];
  }

  protected claseEstado(estado: EstadoCartera): string {
    return CLASE_ESTADO[estado];
  }
}

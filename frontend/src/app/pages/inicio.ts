import { Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Aviso } from '../components/aviso';
import { PagoRegistrado, RegistrarPago } from '../components/registrar-pago';
import { ColorCartera, FilaCartera, Sede, Uuid } from '../core/contrato';
import { FechaPipe, formatearFecha, MontoPipe } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { AuthService } from '../services/auth.service';
import { PrestamosService } from '../services/prestamos.service';

/** Tiempo que una fila recién pagada se ve en negro antes de salir de la vista (requisito 2.2). */
export const PAGO_VISIBLE_MS = 5000;

type Bloque = FilaCartera['bloque'];
type ColorFila = ColorCartera | 'NEGRO';
type FilaVista = Omit<FilaCartera, 'color'> & { color: ColorFila };
/** Fila pagada que sigue visible en negro en la posición que tenía. */
interface FilaPagada {
  fila: FilaVista;
  posicion: number;
}

const TODAS = 'TODAS';

const ESTILO: Record<ColorFila, { texto: string; fila: string; etiqueta: string }> = {
  NEGRO: { texto: 'Pago aplicado', fila: 'bg-slate-900 text-white', etiqueta: 'bg-white text-slate-900' },
  ROJO: { texto: 'Moroso', fila: 'border-l-4 border-l-red-600', etiqueta: 'bg-red-600 text-white' },
  AMARILLO: { texto: 'Vence hoy', fila: 'border-l-4 border-l-amber-400', etiqueta: 'bg-amber-300 text-amber-950' },
  VERDE: { texto: 'Esta semana', fila: 'border-l-4 border-l-emerald-500', etiqueta: 'bg-emerald-500 text-white' },
  NEUTRO: { texto: 'Este mes', fila: 'border-l-4 border-l-slate-200', etiqueta: 'bg-slate-100 text-slate-700' },
};

/**
 * Pantalla principal (requisitos 1 y 2): cartera operativa de la sede en dos bloques paralelos,
 * con color por vencimiento y cobro directo. Lo que no sale aquí se consulta en /prestamos ("Ver más").
 */
@Component({
  selector: 'app-pagina-inicio',
  imports: [Aviso, RouterLink, RegistrarPago, MontoPipe, FechaPipe],
  template: `
    <div class="space-y-6">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p class="text-xs font-semibold uppercase tracking-widest text-vino-700">Inicio</p>
          <h1 class="mt-1 text-3xl font-bold tracking-tight text-slate-900">Cartera del mes</h1>
          <p class="mt-1 text-slate-500">Cartera de {{ nombreSede() }} al {{ hoyTexto() }}.</p>
        </div>
        <div class="flex flex-wrap items-end gap-3">
          @if (esAsesor()) {
            <label class="block">
              <span class="text-sm font-medium text-slate-700">Sede</span>
              <select id="sel-sede-inicio" [value]="sede()" (change)="cambiarSede($event)" class="mt-1.5 block rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-vino-500 focus:ring-4 focus:ring-vino-100">
                @for (s of sedes(); track s.id) {
                  <option [value]="s.id">{{ s.nombre }}</option>
                }
                <option [value]="todas">Todas las sedes</option>
              </select>
            </label>
          }
          <a routerLink="/prestamos" class="rounded-xl bg-vino-700 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-vino-700/25 transition hover:bg-vino-800">Ver más</a>
        </div>
      </div>

      <app-aviso [mensaje]="error()" />

      @if (cobrando(); as id) {
        <div class="space-y-2">
          <div class="flex justify-end">
            <button type="button" (click)="cobrando.set(null)" class="text-sm font-semibold text-vino-700 hover:text-vino-900">Cerrar cobro</button>
          </div>
          <app-registrar-pago [prestamoId]="id" (pagado)="alPagar($event)" />
        </div>
      }

      <div class="grid gap-6 lg:grid-cols-2">
        @for (b of bloques; track b.id) {
          <section class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" [attr.aria-label]="b.titulo">
            <header class="border-b border-slate-100 px-5 py-4">
              <h2 class="font-semibold text-slate-900">{{ b.titulo }}</h2>
              <p class="text-xs text-slate-500">{{ b.ayuda }}</p>
            </header>
            @if (cargando()) {
              <p class="p-4 text-sm text-slate-500">Cargando…</p>
            } @else if (filas(b.id).length === 0) {
              <p class="p-4 text-sm text-slate-500">{{ b.vacio }}</p>
            } @else {
              <ul class="divide-y divide-slate-100">
                @for (f of filas(b.id); track f.prestamo_id) {
                  <li class="flex flex-wrap items-center gap-3 px-4 py-3 text-sm" [class]="estilo(f.color).fila">
                    <div class="min-w-0 flex-1">
                      <p class="font-medium">{{ f.apellidos }}, {{ f.nombres }}</p>
                      <p class="text-xs opacity-75">DNI {{ f.dni }}@if (todasLasSedes()) { · {{ f.sede }} }</p>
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

  protected readonly bloques: { id: Bloque; titulo: string; ayuda: string; vacio: string }[] = [
    { id: 'MES', titulo: 'Préstamos vigentes del mes', ayuda: 'Próxima cuota vence este mes', vacio: 'No hay cuotas por vencer este mes.' },
    { id: 'MOROSO', titulo: 'Préstamos morosos', ayuda: 'Con cuotas vencidas, del atraso más antiguo al más reciente', vacio: 'No hay préstamos morosos.' },
  ];
  protected readonly todas = TODAS;
  protected readonly esAsesor = this.auth.esAsesor;
  protected readonly sedes = signal<Sede[]>([]);
  /** Id de la sede elegida o TODAS. Por defecto, la del usuario. */
  protected readonly sede = signal<string>(String(this.auth.trabajador()?.sede_id ?? ''));
  protected readonly todasLasSedes = computed(() => this.sede() === TODAS);
  protected readonly datos = signal<FilaCartera[]>([]);
  private readonly pagadas = signal<FilaPagada[]>([]);
  protected readonly hoy = signal('');
  protected readonly cargando = signal(true);
  protected readonly cobrando = signal<Uuid | null>(null);
  protected readonly error = signal<string | null>(null);
  private readonly temporizadores = new Set<ReturnType<typeof setTimeout>>();

  protected readonly hoyTexto = computed(() => formatearFecha(this.hoy()));
  protected readonly nombreSede = computed(() => {
    if (this.todasLasSedes()) return 'todas las sedes';
    const id = Number(this.sede());
    return this.sedes().find((s) => s.id === id)?.nombre ?? this.auth.trabajador()?.sedes?.nombre ?? 'la sede';
  });

  async ngOnInit(): Promise<void> {
    try {
      const [sedes, hoy] = await Promise.all([this.prestamos.listarSedes(), this.prestamos.fechaSistema()]);
      this.sedes.set(sedes);
      this.hoy.set(hoy);
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
    await this.cargar();
  }

  ngOnDestroy(): void {
    this.temporizadores.forEach(clearTimeout);
  }

  /** Filas del bloque: las de la BD más las recién pagadas, en negro y en su lugar. */
  protected filas(bloque: Bloque): FilaVista[] {
    const filas: FilaVista[] = this.datos().filter((f) => f.bloque === bloque);
    for (const p of this.pagadas().filter((p) => p.fila.bloque === bloque).sort((a, b) => a.posicion - b.posicion)) {
      filas.splice(Math.min(p.posicion, filas.length), 0, p.fila);
    }
    return filas;
  }

  protected estilo(color: ColorFila) {
    return ESTILO[color];
  }

  protected cambiarSede(evento: Event): void {
    this.sede.set((evento.target as HTMLSelectElement).value);
    this.pagadas.set([]);
    void this.cargar();
  }

  protected cobrar(id: Uuid): void {
    this.cobrando.set(id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** Si el pago regulariza el préstamo, su fila queda en negro un momento y luego sale (requisito 2.2). */
  protected async alPagar(pago: PagoRegistrado): Promise<void> {
    const antes = this.bloques.map((b) => ({ bloque: b.id, filas: this.filas(b.id) }));
    await this.cargar();
    const nuevas: FilaPagada[] = [];
    for (const { bloque, filas } of antes) {
      const posicion = filas.findIndex((f) => f.prestamo_id === pago.prestamoId && f.color !== 'NEGRO');
      const sigue = this.datos().some((f) => f.bloque === bloque && f.prestamo_id === pago.prestamoId);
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

  private async cargar(): Promise<void> {
    this.error.set(null);
    try {
      const todas = this.todasLasSedes();
      this.datos.set(
        await this.prestamos.cartera(
          this.esAsesor() ? { p_sede: todas ? null : Number(this.sede()) || null, p_todas: todas } : {},
        ),
      );
    } catch (e) {
      this.datos.set([]);
      this.error.set(mensajeDeError(e));
    } finally {
      this.cargando.set(false);
    }
  }
}

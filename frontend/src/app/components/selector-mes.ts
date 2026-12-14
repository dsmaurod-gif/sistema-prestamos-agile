import { Component, ElementRef, HostListener, computed, inject, input, output, signal } from '@angular/core';
import { Icono } from './icono';

const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Set', 'Oct', 'Nov', 'Dic'];

/**
 * Calendario para elegir un mes y un año. Los valores son el primer día del mes ('AAAA-MM-01').
 * Solo se pueden elegir meses entre `minimo` y `maximo` (inclusive); el resto aparece deshabilitado.
 * La flecha junto al año abre la lista de años disponibles.
 */
@Component({
  selector: 'app-selector-mes',
  imports: [Icono],
  template: `
    <div class="relative">
      <button
        type="button"
        id="btn-selector-mes"
        (click)="alternar()"
        [attr.aria-expanded]="abierto()"
        aria-haspopup="dialog"
        class="mt-1.5 flex w-full items-center gap-3 rounded-xl border bg-white px-4 py-3 text-left transition focus:outline-none focus-visible:ring-4 focus-visible:ring-vino-100"
        [class]="abierto() ? 'border-vino-500 ring-4 ring-vino-100' : 'border-slate-300 hover:border-vino-300'"
      >
        <app-icono nombre="calendario" class="h-5 w-5 shrink-0 text-slate-600" />
        <span id="txt-mes" class="flex-1 text-sm font-semibold text-slate-900" aria-live="polite">{{ texto() }}</span>
        <svg class="h-4 w-4 shrink-0 text-slate-700 transition" [class.rotate-180]="abierto()" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>

      @if (abierto()) {
        <div role="dialog" aria-label="Elegir mes" id="calendario-mes" [class]="arriba() ? 'bottom-full mb-2' : 'mt-2'" class="absolute left-0 right-0 z-30 rounded-2xl border border-slate-200 bg-white p-4 shadow-xl shadow-slate-900/10">
          <div class="flex items-center justify-between gap-2">
            <button type="button" id="btn-anio-anterior" (click)="moverAnio(-1)" [disabled]="!hayAnioAnterior()" aria-label="Año anterior" class="grid h-9 w-9 place-items-center rounded-lg bg-slate-100 text-slate-700 transition hover:bg-vino-50 hover:text-vino-800 disabled:cursor-not-allowed disabled:opacity-40">
              <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
            </button>
            <button type="button" id="btn-elegir-anio" (click)="vistaAnios.set(!vistaAnios())" [attr.aria-expanded]="vistaAnios()" aria-label="Elegir año" class="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-base font-bold text-slate-900 transition hover:bg-slate-100">
              {{ anioVista() }}
              <svg class="h-4 w-4 text-slate-700 transition" [class.rotate-180]="vistaAnios()" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
            </button>
            <button type="button" id="btn-anio-siguiente" (click)="moverAnio(1)" [disabled]="!hayAnioSiguiente()" aria-label="Año siguiente" class="grid h-9 w-9 place-items-center rounded-lg bg-slate-100 text-slate-700 transition hover:bg-vino-50 hover:text-vino-800 disabled:cursor-not-allowed disabled:opacity-40">
              <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
            </button>
          </div>

          @if (vistaAnios()) {
            <div class="mt-3 grid max-h-56 grid-cols-3 gap-2 overflow-y-auto scroll-fino" role="listbox" aria-label="Años">
              @for (a of anios(); track a) {
                <button type="button" role="option" [id]="'anio-' + a" (click)="elegirAnio(a)" [attr.aria-selected]="a === anioVista()"
                  class="rounded-xl border px-2 py-2.5 text-sm font-semibold transition"
                  [class]="a === anioVista() ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 text-slate-800 hover:border-vino-300 hover:bg-vino-50'">{{ a }}</button>
              }
            </div>
          } @else {
            <div class="mt-3 grid grid-cols-4 gap-2" role="group" aria-label="Meses">
              @for (nombre of meses; track nombre; let i = $index) {
                <button type="button" [id]="'mes-' + (i + 1)" (click)="elegir(i)" [disabled]="deshabilitado(i)"
                  [attr.aria-pressed]="esSeleccionado(i)" [attr.aria-current]="esActual(i) ? 'date' : null"
                  class="rounded-xl border px-1 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-35"
                  [class]="esSeleccionado(i) ? 'border-slate-900 bg-slate-900 text-white' : esActual(i) ? 'border-vino-400 text-vino-800 hover:bg-vino-50' : 'border-slate-200 text-slate-800 hover:border-vino-300 hover:bg-vino-50'">{{ nombre }}</button>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class SelectorMes {
  private readonly anfitrion = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Mes elegido ('AAAA-MM-01'). */
  readonly valor = input.required<string>();
  /** Primer y último mes que se pueden elegir ('AAAA-MM-01'). */
  readonly minimo = input.required<string>();
  readonly maximo = input.required<string>();
  /** Mes de hoy, para resaltarlo. */
  readonly actual = input<string>('');
  /** Texto del mes elegido, por ejemplo «Diciembre de 2026». */
  readonly texto = input<string>('');
  readonly elegido = output<string>();

  protected readonly meses = MESES;
  protected readonly abierto = signal(false);
  protected readonly vistaAnios = signal(false);
  /** Si abajo no hay lugar para el calendario, se abre hacia arriba. */
  protected readonly arriba = signal(false);
  protected readonly anioVista = signal(new Date().getFullYear());

  private readonly anioMin = computed(() => Number(this.minimo().slice(0, 4)));
  private readonly anioMax = computed(() => Number(this.maximo().slice(0, 4)));
  protected readonly anios = computed(() => {
    const lista: number[] = [];
    for (let a = this.anioMin(); a <= this.anioMax(); a++) lista.push(a);
    return lista;
  });
  protected readonly hayAnioAnterior = computed(() => this.anioVista() > this.anioMin());
  protected readonly hayAnioSiguiente = computed(() => this.anioVista() < this.anioMax());

  private clave(indice: number): string {
    return `${this.anioVista()}-${String(indice + 1).padStart(2, '0')}-01`;
  }

  protected deshabilitado(indice: number): boolean {
    const c = this.clave(indice);
    return c < this.minimo() || c > this.maximo();
  }

  protected esSeleccionado(indice: number): boolean {
    return this.clave(indice) === this.valor();
  }

  protected esActual(indice: number): boolean {
    return this.clave(indice) === this.actual();
  }

  protected alternar(): void {
    if (!this.abierto()) {
      const caja = this.anfitrion.nativeElement.getBoundingClientRect();
      this.arriba.set(window.innerHeight - caja.bottom < 320 && caja.top > 320);
      this.anioVista.set(Number(this.valor().slice(0, 4)) || new Date().getFullYear());
      this.vistaAnios.set(false);
    }
    this.abierto.update((a) => !a);
  }

  protected moverAnio(delta: number): void {
    const nuevo = this.anioVista() + delta;
    if (nuevo >= this.anioMin() && nuevo <= this.anioMax()) this.anioVista.set(nuevo);
  }

  protected elegirAnio(anio: number): void {
    this.anioVista.set(anio);
    this.vistaAnios.set(false);
  }

  protected elegir(indice: number): void {
    if (this.deshabilitado(indice)) return;
    this.elegido.emit(this.clave(indice));
    this.abierto.set(false);
  }

  @HostListener('document:click', ['$event'])
  protected clicFuera(evento: Event): void {
    if (this.abierto() && !this.anfitrion.nativeElement.contains(evento.target as Node)) this.abierto.set(false);
  }

  @HostListener('document:keydown.escape')
  protected cerrarConEscape(): void {
    if (this.abierto()) this.abierto.set(false);
  }
}

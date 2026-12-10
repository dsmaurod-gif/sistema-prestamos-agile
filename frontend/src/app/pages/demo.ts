import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Aviso } from '../components/aviso';
import { formatearFecha } from '../core/formato';
import { mensajeDeError } from '../core/supabase';
import { DemoService } from '../services/demo.service';

// Modo demostración (solo ADMIN): fecha simulada del sistema y recálculo de estados.
@Component({
  selector: 'app-pagina-demo',
  imports: [FormsModule, Aviso],
  template: `
    <p class="text-xs font-semibold uppercase tracking-widest text-vino-700">Administración</p>
    <h1 class="mt-1 text-3xl font-bold tracking-tight text-slate-900">Modo demostración</h1>
    <p class="mt-1 max-w-3xl text-sm text-slate-600">
      Solo para la presentación. La fecha simulada afecta a todos los usuarios: al avanzarla, las
      cuotas pasan a vencidas y los clientes a Moroso o Extrajudicial. Al volver a una fecha anterior,
      las cuotas sin pagos vuelven a pendiente; lo que ya se cobró, los clientes Extrajudiciales y
      los préstamos cancelados no se revierten.
    </p>

    <div class="mt-4 space-y-2">
      <app-aviso [mensaje]="error()" />
      <app-aviso tipo="info" [mensaje]="exito()" />
    </div>

    <section class="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 class="font-semibold text-slate-900">Fecha simulada</h2>
      <p class="mt-1 text-sm text-slate-600">
        Fecha que usa el sistema:
        <strong>{{
          fechaActual() ? formatear(fechaActual()) + ' (simulada)' : 'la fecha real'
        }}</strong>
      </p>
      <div class="mt-3 flex flex-wrap items-end gap-3">
        <label class="text-sm font-medium text-slate-700">
          Nueva fecha
          <input
            type="date"
            name="fecha"
            min="2000-01-01"
            max="2100-12-31"
            [(ngModel)]="fecha"
            [disabled]="ocupado()"
            class="mt-1 block rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 disabled:bg-slate-100"
          />
        </label>
        <button
          type="button"
          (click)="fijarFecha()"
          [disabled]="ocupado() || !fechaEnRango()"
          class="rounded-xl bg-vino-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-vino-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Fijar fecha simulada
        </button>
        <button
          type="button"
          (click)="volverAFechaReal()"
          [disabled]="ocupado()"
          class="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Volver a la fecha real
        </button>
      </div>
    </section>

    <section class="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 class="font-semibold text-slate-900">Estados de los clientes</h2>
      <p class="mt-1 text-sm text-slate-600">
        Recalcula cuotas vencidas, Moroso y Extrajudicial de todos los clientes con la fecha actual
        del sistema. Úsalo después de cambiar la fecha.
      </p>
      <button
        type="button"
        (click)="actualizarEstados()"
        [disabled]="ocupado()"
        class="mt-3 rounded-xl bg-vino-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-vino-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {{ ocupado() ? 'Procesando…' : 'Actualizar estados ahora' }}
      </button>
    </section>

  `,
})
export class Demo implements OnInit {
  private readonly demo = inject(DemoService);

  protected readonly formatear = formatearFecha;
  protected readonly fechaActual = this.demo.fechaReferencia;
  protected readonly fecha = signal('');
  protected readonly ocupado = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly exito = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    await this.ejecutar(async () => {
      await this.demo.cargarFechaReferencia();
      this.fecha.set(this.fechaActual());
    });
  }

  /** Fecha escrita y dentro de 2000-01-01 a 2100-12-31 (evita años de 6 dígitos). */
  protected fechaEnRango(): boolean {
    const fecha = this.fecha();
    return /^\d{4}-\d{2}-\d{2}$/.test(fecha) && fecha >= '2000-01-01' && fecha <= '2100-12-31';
  }

  protected async fijarFecha(): Promise<void> {
    const fecha = this.fecha();
    await this.ejecutar(async () => {
      await this.demo.fijarFechaReferencia(fecha);
      this.exito.set(
        `Fecha simulada fijada en ${formatearFecha(fecha)}. Pulsa «Actualizar estados ahora» para ver los cambios.`,
      );
    });
  }

  protected async volverAFechaReal(): Promise<void> {
    await this.ejecutar(async () => {
      await this.demo.volverAFechaReal();
      this.fecha.set(this.fechaActual());
      this.exito.set(
        'El sistema vuelve a usar la fecha real.',
      );
    });
  }

  protected async actualizarEstados(): Promise<void> {
    await this.ejecutar(async () => {
      await this.demo.actualizarEstados();
      this.exito.set('Estados actualizados con la fecha actual del sistema.');
    });
  }

  private async ejecutar(accion: () => Promise<void>): Promise<void> {
    this.ocupado.set(true);
    this.error.set(null);
    this.exito.set(null);
    try {
      await accion();
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.ocupado.set(false);
    }
  }
}

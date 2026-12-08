import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Aviso } from '../components/aviso';
import { Cliente, EstadoCliente } from '../core/contrato';
import { mensajeDeError } from '../core/supabase';
import {
  errorDni,
  errorTelefono,
  limpiarCampo,
  limpiarNombre,
  limpiarTelefono,
  limpiarTexto,
  soloDigitos,
  telefonoValido,
} from '../core/validaciones';
import { ClientesService } from '../services/clientes.service';

type Vista = 'buscar' | 'registrar';

const ESTADO_ESTILO: Record<EstadoCliente, string> = {
  AL_DIA: 'bg-emerald-100 text-emerald-800',
  MOROSO: 'bg-amber-100 text-amber-900',
  EXTRAJUDICIAL: 'bg-red-100 text-red-800',
};

const ESTADO_TEXTO: Record<EstadoCliente, string> = {
  AL_DIA: 'Al día',
  MOROSO: 'Moroso',
  EXTRAJUDICIAL: 'Extrajudicial',
};

const CAMPO =
  'mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-slate-900 outline-none transition focus:border-vino-500 focus:ring-4 focus:ring-vino-100 disabled:bg-slate-50';

/** Buscar clientes y registrar uno nuevo (DNI). Las reglas las valida la base de datos. */
@Component({
  selector: 'app-pagina-clientes',
  imports: [FormsModule, RouterLink, Aviso],
  template: `
    <div class="space-y-6">
      <header class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p class="text-xs font-semibold uppercase tracking-widest text-vino-700">Clientes</p>
          <h1 class="mt-1 text-3xl font-bold tracking-tight text-slate-900">Clientes</h1>
          <p class="mt-1 text-slate-500">Busca un cliente por DNI o nombre, o registra uno nuevo.</p>
        </div>
        <nav class="flex gap-1 rounded-xl bg-slate-100 p-1">
          <button id="tab-buscar" type="button" (click)="cambiarVista('buscar')" [class]="pestana('buscar')">Buscar</button>
          <button id="tab-registrar" type="button" (click)="cambiarVista('registrar')" [class]="pestana('registrar')">+ Registrar</button>
        </nav>
      </header>

      @if (vista() === 'buscar') {
        <div class="space-y-4">
          <form (ngSubmit)="buscar()" class="flex gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm" novalidate>
            <input id="input-busqueda-cliente" type="search" name="q" [(ngModel)]="consulta"
              placeholder="DNI, nombre o apellido…" maxlength="60" autocomplete="off" [disabled]="buscando()"
              class="flex-1 rounded-xl border border-slate-300 bg-white px-4 py-3 text-slate-900 outline-none transition focus:border-vino-500 focus:ring-4 focus:ring-vino-100" />
            <button id="btn-buscar-cliente" type="submit" [disabled]="buscando() || !consulta.trim()"
              class="rounded-xl bg-vino-700 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-vino-700/25 transition hover:bg-vino-800 disabled:opacity-50 disabled:shadow-none">
              {{ buscando() ? 'Buscando…' : 'Buscar' }}
            </button>
          </form>
          <app-aviso [mensaje]="errorBuscar()" />

          @if (encontrados().length > 0) {
            <div class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <table class="w-full text-sm">
                <thead class="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr><th class="px-4 py-3">DNI</th><th class="px-4 py-3">Apellidos y nombres</th><th class="px-4 py-3">Teléfono</th><th class="px-4 py-3">Estado</th><th class="px-4 py-3"></th></tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  @for (c of encontrados(); track c.id) {
                    <tr class="transition hover:bg-vino-50/40">
                      <td class="px-4 py-3 font-mono">{{ c.dni }}</td>
                      <td class="px-4 py-3 font-medium text-slate-900">{{ c.apellidos }}, {{ c.nombres }}</td>
                      <td class="px-4 py-3 text-slate-600">{{ c.telefono }}</td>
                      <td class="px-4 py-3"><span class="rounded-full px-2.5 py-0.5 text-xs font-semibold" [class]="estadoEstilo(c.estado)">{{ estadoTexto(c.estado) }}</span></td>
                      <td class="px-4 py-3 text-right"><a [routerLink]="['/clientes', c.id]" class="font-semibold text-vino-700 hover:text-vino-900">Ver ficha →</a></td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else if (buscado() && !buscando() && !errorBuscar()) {
            <p class="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center text-slate-500 shadow-sm">No se encontraron clientes.</p>
          }
        </div>
      }

      @if (vista() === 'registrar') {
        <form (ngSubmit)="registrar()" class="mx-auto max-w-lg space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm" novalidate>
          <app-aviso [mensaje]="errorReg()" />
          <label class="block text-sm font-medium text-slate-700">DNI
            <input id="inp-dni" name="dni" inputmode="numeric" maxlength="8" autocomplete="off" [value]="dni"
              (input)="dni = limpiarCampo($event, limpiarDni)" [class]="campo" />
            @if (errorDni(dni); as e) { <span class="text-xs text-red-600">{{ e }}</span> }
          </label>
          <label class="block text-sm font-medium text-slate-700">Fecha de caducidad del DNI
            <input id="inp-caducidad" type="date" name="caducidad" [(ngModel)]="caducidad" [class]="campo" />
          </label>
          <label class="block text-sm font-medium text-slate-700">Nombres
            <input id="inp-nombres" name="nombres" maxlength="80" autocomplete="off" [value]="nombres"
              (input)="nombres = limpiarCampo($event, limpiarNombres)" [class]="campo + ' uppercase'" />
          </label>
          <label class="block text-sm font-medium text-slate-700">Apellidos
            <input id="inp-apellidos" name="apellidos" maxlength="80" autocomplete="off" [value]="apellidos"
              (input)="apellidos = limpiarCampo($event, limpiarNombres)" [class]="campo + ' uppercase'" />
          </label>
          <label class="block text-sm font-medium text-slate-700">Teléfono
            <input id="inp-telefono" type="tel" name="telefono" inputmode="numeric" maxlength="9" [value]="telefono"
              (input)="telefono = limpiarCampo($event, limpiarTelefono)" [class]="campo" />
            @if (errorTelefono(telefono); as e) { <span class="text-xs text-red-600">{{ e }}</span> }
          </label>
          <label class="block text-sm font-medium text-slate-700">Dirección <span class="text-slate-400">(opcional)</span>
            <input id="inp-direccion" name="direccion" maxlength="120" [value]="direccion"
              (input)="direccion = limpiarCampo($event, limpiarDireccion)" [class]="campo" />
          </label>
          <button id="btn-registrar-cliente" type="submit" [disabled]="registrando() || !puedeRegistrar()"
            class="w-full rounded-xl bg-vino-700 py-3 text-sm font-semibold text-white shadow-lg shadow-vino-700/25 transition hover:bg-vino-800 disabled:opacity-50 disabled:shadow-none">
            {{ registrando() ? 'Registrando…' : 'Registrar cliente' }}
          </button>
        </form>
      }
    </div>
  `,
})
export class Clientes {
  private readonly svc = inject(ClientesService);
  private readonly router = inject(Router);

  protected readonly vista = signal<Vista>('buscar');
  protected readonly campo = CAMPO;

  protected consulta = '';
  protected readonly encontrados = signal<Cliente[]>([]);
  protected readonly buscando = signal(false);
  protected readonly buscado = signal(false);
  protected readonly errorBuscar = signal<string | null>(null);

  protected dni = '';
  protected caducidad = '';
  protected nombres = '';
  protected apellidos = '';
  protected telefono = '';
  protected direccion = '';
  protected readonly registrando = signal(false);
  protected readonly errorReg = signal<string | null>(null);

  protected readonly limpiarCampo = limpiarCampo;
  protected readonly errorDni = errorDni;
  protected readonly errorTelefono = errorTelefono;
  protected readonly limpiarTelefono = limpiarTelefono;
  protected readonly limpiarDni = (v: string): string => soloDigitos(v, 8);
  protected readonly limpiarNombres = (v: string): string => limpiarNombre(v, 80);
  protected readonly limpiarDireccion = (v: string): string => limpiarTexto(v, 120);

  protected pestana(v: Vista): string {
    return this.vista() === v
      ? 'rounded-lg bg-vino-700 px-4 py-2 text-sm font-semibold text-white shadow'
      : 'rounded-lg px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-white';
  }

  protected estadoEstilo(e: EstadoCliente): string {
    return ESTADO_ESTILO[e];
  }

  protected estadoTexto(e: EstadoCliente): string {
    return ESTADO_TEXTO[e];
  }

  protected cambiarVista(v: Vista): void {
    this.vista.set(v);
    this.errorBuscar.set(null);
    this.errorReg.set(null);
  }

  protected async buscar(): Promise<void> {
    const q = this.consulta.trim();
    if (!q || this.buscando()) return;
    this.buscando.set(true);
    this.errorBuscar.set(null);
    try {
      const res = await this.svc.buscar(q);
      this.encontrados.set(res);
      this.buscado.set(true);
      if (/^\d{8}$/.test(q) && res.length === 1) await this.router.navigate(['/clientes', res[0].id]);
    } catch (e) {
      this.errorBuscar.set(mensajeDeError(e));
    } finally {
      this.buscando.set(false);
    }
  }

  protected puedeRegistrar(): boolean {
    return (
      this.dni.length === 8 &&
      !!this.caducidad &&
      !!this.nombres.trim() &&
      !!this.apellidos.trim() &&
      telefonoValido(this.telefono)
    );
  }

  protected async registrar(): Promise<void> {
    if (this.registrando() || !this.puedeRegistrar()) return;
    this.registrando.set(true);
    this.errorReg.set(null);
    try {
      const id = await this.svc.registrar({
        p_dni: this.dni,
        p_nombres: this.nombres.trim(),
        p_apellidos: this.apellidos.trim(),
        p_telefono: this.telefono,
        p_direccion: this.direccion.trim() || null,
        p_dni_caducidad: this.caducidad,
      });
      await this.router.navigate(['/clientes', id]);
    } catch (e) {
      this.errorReg.set(mensajeDeError(e));
    } finally {
      this.registrando.set(false);
    }
  }
}

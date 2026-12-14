import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Aviso } from '../components/aviso';
import { Cliente, EstadoCliente, RespuestaConsultaRuc } from '../core/contrato';
import { mensajeDeError } from '../core/supabase';
import {
  errorDni,
  errorRuc,
  errorTelefono,
  limpiarBusquedaCliente,
  limpiarCampo,
  limpiarNombre,
  limpiarTelefono,
  limpiarTexto,
  soloDigitos,
  telefonoValido,
} from '../core/validaciones';
import { ClientesService } from '../services/clientes.service';

type Vista = 'buscar' | 'registrar';
/** Solo DNI, o DNI del titular más el RUC de su negocio. */
type Modo = 'DNI' | 'RUC';
/** Cómo se obtuvieron los nombres: sin consultar, de RENIEC (bloqueados) o a mano porque el servicio no respondió. */
type FuenteNombres = 'pendiente' | 'reniec' | 'manual';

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
          <p class="mt-1 text-slate-500">Busca un cliente por DNI, RUC o nombre, o registra uno nuevo.</p>
        </div>
        <nav class="flex gap-1 rounded-xl bg-slate-100 p-1">
          <button id="tab-buscar" type="button" (click)="cambiarVista('buscar')" [class]="pestana('buscar')">Buscar</button>
          <button id="tab-registrar" type="button" (click)="cambiarVista('registrar')" [class]="pestana('registrar')">+ Registrar</button>
        </nav>
      </header>

      @if (vista() === 'buscar') {
        <div class="space-y-4">
          <form (ngSubmit)="buscar()" class="flex gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm" novalidate>
            <input id="input-busqueda-cliente" type="search" name="q" [value]="consulta" (input)="consulta = limpiarCampo($event, limpiarBusqueda)"
              placeholder="DNI, RUC, nombre o apellido…" maxlength="60" autocomplete="off" [disabled]="buscando()"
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
                      <td class="px-4 py-3 font-medium text-slate-900">{{ c.apellidos }}, {{ c.nombres }}@if (!c.nombre_verificado) { <span class="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-normal text-amber-700">No verificado</span> }</td>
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

          <div>
            <span class="block text-sm font-medium text-slate-700">Identificar al cliente con</span>
            <div class="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1" role="group" aria-label="Documento de identificación">
              <button id="modo-dni" type="button" (click)="cambiarModo('DNI')" [attr.aria-pressed]="modo() === 'DNI'" [class]="botonModo('DNI')">Solo DNI</button>
              <button id="modo-ruc" type="button" (click)="cambiarModo('RUC')" [attr.aria-pressed]="modo() === 'RUC'" [class]="botonModo('RUC')">DNI + RUC</button>
            </div>
          </div>

          <div>
            <label class="block text-sm font-medium text-slate-700" for="inp-dni">DNI</label>
            <div class="mt-1.5 flex gap-2">
              <input id="inp-dni" name="dni" inputmode="numeric" maxlength="8" autocomplete="off" [value]="dni"
                (input)="cambiarDni($event)" class="block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-slate-900 outline-none transition focus:border-vino-500 focus:ring-4 focus:ring-vino-100" />
              <button id="btn-consultar-dni" type="button" (click)="consultarDni()" [disabled]="dni.length !== 8 || consultandoDni()"
                class="shrink-0 rounded-xl border border-vino-700 px-4 py-3 text-sm font-semibold text-vino-700 transition hover:bg-vino-50 disabled:opacity-50">
                {{ consultandoDni() ? 'Consultando…' : 'Consultar RENIEC' }}
              </button>
            </div>
            @if (errorDni(dni); as e) { <span class="text-xs text-red-600">{{ e }}</span> }
            @if (avisoDni(); as m) { <p id="aviso-dni" class="mt-1.5 text-sm" [class]="fuente() === 'manual' ? 'text-amber-700' : 'text-red-600'">{{ m }}</p> }
            @if (fuente() === 'reniec') { <p id="aviso-verificado" class="mt-1.5 text-sm font-medium text-emerald-700">✓ Verificado en RENIEC. Los nombres vienen del registro oficial y no se pueden editar.</p> }
          </div>

          @if (modo() === 'RUC') {
            <div>
              <label class="block text-sm font-medium text-slate-700" for="inp-ruc">RUC</label>
              <div class="mt-1.5 flex gap-2">
                <input id="inp-ruc" name="ruc" inputmode="numeric" maxlength="11" autocomplete="off" [value]="ruc"
                  (input)="cambiarRuc($event)" class="block w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-slate-900 outline-none transition focus:border-vino-500 focus:ring-4 focus:ring-vino-100" />
                <button id="btn-consultar-ruc" type="button" (click)="consultarRuc()" [disabled]="ruc.length !== 11 || !!errorRuc(ruc) || consultandoRuc()"
                  class="shrink-0 rounded-xl border border-vino-700 px-4 py-3 text-sm font-semibold text-vino-700 transition hover:bg-vino-50 disabled:opacity-50">
                  {{ consultandoRuc() ? 'Consultando…' : 'Consultar SUNAT' }}
                </button>
              </div>
              @if (errorRuc(ruc); as e) { <span class="text-xs text-red-600">{{ e }}</span> }
              @if (errorConsultaRuc(); as m) { <p id="aviso-ruc" class="mt-1.5 text-sm text-red-600">{{ m }}</p> }
              @if (datosRuc(); as r) {
                <dl id="datos-ruc" class="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50 px-4 text-sm">
                  <div class="flex justify-between gap-4 py-2"><dt class="text-slate-500">Razón social</dt><dd class="text-right font-medium text-slate-900">{{ r.razon_social }}</dd></div>
                  <div class="flex justify-between gap-4 py-2"><dt class="text-slate-500">Estado</dt><dd class="font-medium" [class]="r.estado.toUpperCase() === 'ACTIVO' ? 'text-emerald-700' : 'text-red-600'">{{ r.estado }}</dd></div>
                  <div class="flex justify-between gap-4 py-2"><dt class="text-slate-500">Condición</dt><dd class="font-medium" [class]="r.condicion.toUpperCase() === 'HABIDO' ? 'text-emerald-700' : 'text-red-600'">{{ r.condicion }}</dd></div>
                </dl>
              }
            </div>
          }

          <label class="block text-sm font-medium text-slate-700">Fecha de caducidad del DNI
            <input id="inp-caducidad" type="date" name="caducidad" [(ngModel)]="caducidad" [class]="campo" />
          </label>
          <label class="block text-sm font-medium text-slate-700">Nombres
            <input id="inp-nombres" name="nombres" maxlength="80" autocomplete="off" [value]="nombres" [disabled]="nombresBloqueados()"
              (input)="nombres = limpiarCampo($event, limpiarNombres)" [class]="campo + ' uppercase'" />
          </label>
          <label class="block text-sm font-medium text-slate-700">Apellidos
            <input id="inp-apellidos" name="apellidos" maxlength="80" autocomplete="off" [value]="apellidos" [disabled]="nombresBloqueados()"
              (input)="apellidos = limpiarCampo($event, limpiarNombres)" [class]="campo + ' uppercase'" />
          </label>
          @if (fuente() === 'manual') {
            <label class="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
              <input id="chk-confirma-manual" type="checkbox" name="confirmaManual" [(ngModel)]="confirmaManual" class="mt-0.5 h-4 w-4" />
              <span>Confirmo que los nombres y apellidos coinciden con el DNI físico del cliente. Quedará como cliente <strong>no verificado</strong>.</span>
            </label>
          } @else if (fuente() === 'pendiente') {
            <p class="-mt-2 text-xs text-slate-500">Consulta el DNI en RENIEC para completar los nombres.</p>
          }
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

  protected readonly modo = signal<Modo>('DNI');
  protected readonly fuente = signal<FuenteNombres>('pendiente');
  protected readonly consultandoDni = signal(false);
  protected readonly avisoDni = signal<string | null>(null);
  protected confirmaManual = false;
  protected ruc = '';
  protected readonly consultandoRuc = signal(false);
  protected readonly errorConsultaRuc = signal<string | null>(null);
  /** Respuesta de SUNAT; el RUC solo se acepta si está ACTIVO y HABIDO (ver rucAceptado). */
  protected readonly datosRuc = signal<(RespuestaConsultaRuc & { existe: true }) | null>(null);
  protected dni = '';
  protected caducidad = '';
  protected nombres = '';
  protected apellidos = '';
  protected telefono = '';
  protected direccion = '';
  protected readonly registrando = signal(false);
  protected readonly errorReg = signal<string | null>(null);

  protected readonly limpiarCampo = limpiarCampo;
  protected readonly limpiarBusqueda = limpiarBusquedaCliente;
  protected readonly errorDni = errorDni;
  protected readonly errorRuc = errorRuc;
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

  protected botonModo(m: Modo): string {
    return 'rounded-lg px-2 py-2 text-sm font-semibold transition ' + (this.modo() === m ? 'bg-vino-700 text-white shadow' : 'text-slate-600 hover:bg-white');
  }

  /** Nombres y apellidos solo se escriben a mano si RENIEC no respondió; con RENIEC quedan bloqueados. */
  protected nombresBloqueados(): boolean {
    return this.fuente() !== 'manual';
  }

  protected cambiarModo(m: Modo): void {
    this.modo.set(m);
    if (m === 'DNI') this.limpiarRuc();
  }

  /** Al cambiar el DNI se pierde lo consultado: hay que volver a consultar. */
  protected cambiarDni(evento: Event): void {
    this.dni = limpiarCampo(evento, this.limpiarDni);
    this.fuente.set('pendiente');
    this.avisoDni.set(null);
    this.confirmaManual = false;
    this.nombres = '';
    this.apellidos = '';
  }

  protected cambiarRuc(evento: Event): void {
    this.ruc = limpiarCampo(evento, (v) => soloDigitos(v, 11));
    this.datosRuc.set(null);
    this.errorConsultaRuc.set(null);
  }

  private limpiarRuc(): void {
    this.ruc = '';
    this.datosRuc.set(null);
    this.errorConsultaRuc.set(null);
  }

  protected async consultarDni(): Promise<void> {
    if (this.dni.length !== 8 || this.consultandoDni()) return;
    const consultado = this.dni;
    this.consultandoDni.set(true);
    this.avisoDni.set(null);
    try {
      const r = await this.svc.consultarDni(consultado);
      if (consultado !== this.dni) return; // cambió el DNI mientras se consultaba
      if (r.existe) {
        this.nombres = r.nombres;
        this.apellidos = r.apellidos;
        this.fuente.set('reniec');
      } else {
        this.fuente.set('pendiente');
        this.avisoDni.set('El DNI no existe en RENIEC. Revisa el número.');
      }
    } catch {
      if (consultado !== this.dni) return;
      // Servicio caído: ingreso manual con confirmación (el cliente queda como no verificado)
      this.fuente.set('manual');
      this.avisoDni.set('El servicio de RENIEC no está disponible. Puedes ingresar los nombres a mano y confirmarlos con el DNI físico.');
    } finally {
      this.consultandoDni.set(false);
    }
  }

  protected async consultarRuc(): Promise<void> {
    if (this.ruc.length !== 11 || errorRuc(this.ruc) || this.consultandoRuc()) return;
    const consultado = this.ruc;
    this.consultandoRuc.set(true);
    this.errorConsultaRuc.set(null);
    this.datosRuc.set(null);
    try {
      const r = await this.svc.consultarRuc(consultado);
      if (consultado !== this.ruc) return;
      if (!r.existe) {
        this.errorConsultaRuc.set('El RUC no existe en SUNAT. Revisa el número.');
      } else if (r.estado.toUpperCase() !== 'ACTIVO' || r.condicion.toUpperCase() !== 'HABIDO') {
        this.datosRuc.set(r);
        this.errorConsultaRuc.set(`No se puede registrar: el RUC debe estar ACTIVO y HABIDO (figura ${r.estado} / ${r.condicion}).`);
      } else {
        this.datosRuc.set(r);
      }
    } catch (e) {
      if (consultado === this.ruc) this.errorConsultaRuc.set(mensajeDeError(e));
    } finally {
      this.consultandoRuc.set(false);
    }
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
      if (/^(\d{8}|\d{11})$/.test(q) && res.length === 1) await this.router.navigate(['/clientes', res[0].id]);
    } catch (e) {
      this.errorBuscar.set(mensajeDeError(e));
    } finally {
      this.buscando.set(false);
    }
  }

  /** El RUC consultado está ACTIVO y HABIDO. */
  private rucAceptado(): boolean {
    const r = this.datosRuc();
    return !!r && r.estado.toUpperCase() === 'ACTIVO' && r.condicion.toUpperCase() === 'HABIDO';
  }

  protected puedeRegistrar(): boolean {
    const nombresOk = this.fuente() === 'reniec' || (this.fuente() === 'manual' && this.confirmaManual);
    return (
      nombresOk &&
      (this.modo() === 'DNI' || this.rucAceptado()) &&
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
        p_verificado: this.fuente() === 'reniec',
        p_ruc: this.modo() === 'RUC' ? this.ruc : null,
        p_razon_social: this.modo() === 'RUC' ? (this.datosRuc()?.razon_social ?? null) : null,
      });
      await this.router.navigate(['/clientes', id]);
    } catch (e) {
      this.errorReg.set(mensajeDeError(e));
    } finally {
      this.registrando.set(false);
    }
  }
}

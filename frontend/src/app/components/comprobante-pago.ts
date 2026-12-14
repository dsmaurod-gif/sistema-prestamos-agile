import { Component, computed, effect, ElementRef, inject, input, signal, viewChild, ViewEncapsulation } from '@angular/core';
import QRCode from 'qrcode';
import { AVISO_DEMO, documentoBoleta } from '../core/boleta';
import { descargarBoletaPdf } from '../core/boleta-pdf';
import { Comprobante, Uuid } from '../core/contrato';
import { mensajeDeError } from '../core/supabase';
import { PagosService } from '../services/pagos.service';
import { ArchivoVoucher, TransferenciasService } from '../services/transferencias.service';
import { Aviso } from './aviso';

/**
 * Requisito 4.2: comprobante con formato de boleta de venta electrónica (demostración), para imprimir o descargar.
 *   <app-comprobante-pago [pagoId]="id" />   el trabajador, con sesión
 *   <app-comprobante-pago [datos]="c" />     el cliente que pagó con QR
 */
@Component({
  selector: 'app-comprobante-pago',
  imports: [Aviso],
  // Sin encapsulación: las reglas @media print deben alcanzar al body de la página
  encapsulation: ViewEncapsulation.None,
  styles: `
    .boleta-copia {
      display: none;
    }
    @page boleta {
      size: A5;
      margin: 10mm;
    }
    @media print {
      body.imprimiendo-boleta > :not(.boleta-copia) {
        display: none !important;
      }
      body.imprimiendo-boleta > .boleta-copia {
        display: block;
        page: boleta;
        border: none !important;
      }
      body.imprimiendo-boleta > .boleta-copia,
      body.imprimiendo-boleta > .boleta-copia * {
        visibility: visible !important;
      }
      body[data-imprimir='contrato'] .comprobante-impresion {
        display: none !important;
      }
    }
  `,
  template: `
    <app-aviso [mensaje]="error()" />
    @if (documento(); as d) {
      <article #hoja class="comprobante-impresion space-y-3 rounded-md border border-slate-300 bg-white p-4 text-xs text-slate-900">
        @if (d.emisor; as e) {
          <header class="flex flex-wrap items-start justify-between gap-3 border-b border-slate-300 pb-3">
            <div>
              <p class="text-sm font-bold">{{ e.razonSocial }}</p>
              <p>{{ e.nombreComercial }}</p>
              <p class="text-slate-600">{{ e.direccion }}</p>
            </div>
            <div class="rounded border-2 border-slate-800 px-3 py-2 text-center font-bold">
              <p>RUC {{ e.ruc }}</p>
              <h2>{{ d.titulo }}</h2>
              <p class="font-mono">{{ d.numero }}</p>
            </div>
          </header>
        } @else {
          <header class="border-b border-slate-300 pb-3 text-center">
            <h2 class="text-base font-bold">{{ d.titulo }}</h2>
            <p class="font-mono">{{ d.numero }}</p>
          </header>
        }

        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5">
          @for (f of d.datos; track f.etiqueta) {
            <dt class="text-slate-600">{{ f.etiqueta }}</dt>
            <dd>{{ f.valor }}</dd>
          }
        </dl>

        @if (d.items.length > 0) {
          <table class="w-full border-y border-slate-300">
            <thead>
              <tr class="border-b border-slate-300 text-left">
                <th class="py-1 pr-2">Cant.</th>
                <th class="py-1 pr-2">Descripción</th>
                <th class="py-1 pr-2 text-right">P. unit.</th>
                <th class="py-1 pr-2 text-right">Valor venta</th>
                <th class="py-1 text-right">IGV</th>
              </tr>
            </thead>
            <tbody>
              @for (i of d.items; track i.descripcion) {
                <tr class="align-top">
                  <td class="py-1 pr-2">1</td>
                  <td class="py-1 pr-2">{{ i.descripcion }}</td>
                  <td class="py-1 pr-2 text-right">{{ i.precio }}</td>
                  <td class="py-1 pr-2 text-right">{{ i.valorVenta }}</td>
                  <td class="py-1 text-right">{{ i.igv }}</td>
                </tr>
              }
            </tbody>
          </table>
        }

        <dl class="ml-auto grid w-full max-w-64 grid-cols-[1fr_auto] gap-x-4 gap-y-0.5">
          @for (f of d.totales; track f.etiqueta) {
            <dt [class.font-bold]="f.destacado">{{ f.etiqueta }}</dt>
            <dd class="text-right" [class.font-bold]="f.destacado">{{ f.valor }}</dd>
          }
        </dl>
        @if (d.enLetras) {
          <p class="font-semibold">{{ d.enLetras }}</p>
        }

        <dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 border-t border-slate-300 pt-2">
          @for (f of d.informativos; track f.etiqueta) {
            <dt [class.font-bold]="f.destacado">{{ f.etiqueta }}</dt>
            <dd class="text-right" [class.font-bold]="f.destacado">{{ f.valor }}</dd>
          }
        </dl>

        @if (voucher(); as v) {
          <section class="space-y-1 border-t border-slate-300 pt-2" id="voucher-adjunto">
            <p class="font-bold">Voucher adjunto</p>
            @if (v.mime === 'application/pdf') {
              <p class="text-slate-600">El voucher es un PDF guardado en el sistema (Transferencias → Ver voucher).</p>
            } @else {
              <img [src]="'data:' + v.mime + ';base64,' + v.base64" alt="Voucher de la transferencia" class="mx-auto max-h-64 w-auto max-w-full border border-slate-200" />
            }
          </section>
        }

        @if (d.leyenda) {
          <footer class="flex flex-col items-center gap-1 text-center">
            @if (qr(); as imagen) {
              <img [src]="imagen" alt="Código QR de la boleta" class="h-28 w-28" />
            }
            <p>{{ d.leyenda }}</p>
            <p class="font-bold">{{ avisoDemo }}</p>
          </footer>
        }
      </article>
      <div class="no-imprimir mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" (click)="descargar()" [disabled]="descargando()"
          class="rounded-xl bg-vino-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-vino-800 disabled:opacity-50">
          {{ descargando() ? 'Generando…' : 'Descargar PDF' }}
        </button>
        <button type="button" (click)="imprimir()" class="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
          Imprimir
        </button>
      </div>
    }
  `,
})
export class ComprobantePago {
  private readonly pagos = inject(PagosService);
  private readonly transferencias = inject(TransferenciasService);
  private readonly hoja = viewChild<ElementRef<HTMLElement>>('hoja');

  readonly pagoId = input<Uuid | null>(null);
  readonly datos = input<Comprobante | null>(null);

  private readonly cargado = signal<Comprobante | null>(null);
  protected readonly documento = computed(() => {
    const c = this.datos() ?? this.cargado();
    return c ? documentoBoleta(c) : null;
  });
  protected readonly qr = signal<string | null>(null);
  /** Voucher de la transferencia que originó el pago, si la hubo. */
  protected readonly voucher = signal<ArchivoVoucher | null>(null);
  protected readonly descargando = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly avisoDemo = AVISO_DEMO;

  constructor() {
    effect(() => {
      const id = this.pagoId();
      if (id) void this.cargar(id);
    });
    effect(() => void this.dibujarQr(this.documento()?.qr ?? null));
    effect(() => void this.cargarVoucher((this.datos() ?? this.cargado())?.transferencia?.id ?? null));
  }

  protected async descargar(): Promise<void> {
    const d = this.documento();
    if (!d || this.descargando()) return;
    this.descargando.set(true);
    this.error.set(null);
    try {
      await descargarBoletaPdf(d, this.qr(), this.voucher());
    } catch {
      this.error.set('No se pudo generar el PDF. Intente de nuevo.');
    } finally {
      this.descargando.set(false);
    }
  }

  /**
   * Imprime una copia puesta directamente en <body>: así las ventanas y bloques que contienen la boleta
   * (o el contrato abierto a la vez) no la recortan ni la dejan en blanco.
   */
  protected imprimir(): void {
    const hoja = this.hoja()?.nativeElement;
    if (!hoja) return;
    const copia = hoja.cloneNode(true) as HTMLElement;
    copia.classList.replace('comprobante-impresion', 'boleta-copia');
    document.body.append(copia);
    document.body.classList.add('imprimiendo-boleta');
    window.addEventListener(
      'afterprint',
      () => {
        copia.remove();
        document.body.classList.remove('imprimiendo-boleta');
      },
      { once: true },
    );
    window.print();
  }

  private async cargar(id: Uuid): Promise<void> {
    this.error.set(null);
    try {
      this.cargado.set(await this.pagos.comprobante(id));
    } catch (e) {
      this.error.set(mensajeDeError(e));
    }
  }

  private async cargarVoucher(id: Uuid | null): Promise<void> {
    this.voucher.set(null);
    if (!id) return;
    try {
      this.voucher.set(await this.transferencias.voucher(id));
    } catch {
      // Sin voucher a la vista (p. ej. el cliente que pagó con QR): la boleta sale igual
    }
  }

  private async dibujarQr(texto: string | null): Promise<void> {
    this.qr.set(texto ? await QRCode.toDataURL(texto, { width: 240, margin: 1 }) : null);
  }
}

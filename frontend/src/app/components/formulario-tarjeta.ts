import { Component, DestroyRef, inject, input, OnInit, output, signal } from '@angular/core';
import { ResultadoPagoCobro } from '../core/contrato';
import { mensajeDeError } from '../core/supabase';
import { CobrosService } from '../services/cobros.service';
import { Aviso } from './aviso';

const SDK_URL = 'https://sdk.mercadopago.com/js/v2';
const ID_CONTENEDOR = 'formulario-tarjeta';

/** Lo que entrega el Card Payment Brick al enviar: el token de un solo uso, nunca el número de la tarjeta. */
interface DatosBrick {
  token?: string;
  issuer_id?: string | number;
  payment_method_id?: string;
  payer?: { email?: string; identification?: { type?: string; number?: string } };
}

interface ControladorBrick {
  unmount(): void;
}

interface SdkMercadoPago {
  bricks(): {
    create(
      nombre: 'cardPayment',
      /** El SDK busca el contenedor por su id: un elemento HTML no sirve (falla con «startsWith»). */
      idContenedor: string,
      ajustes: {
        initialization: { amount: number };
        locale?: string;
        customization: Record<string, unknown>;
        callbacks: {
          onReady?: () => void;
          onSubmit: (datos: DatosBrick) => Promise<void>;
          onError?: (error: unknown) => void;
        };
      },
    ): Promise<ControladorBrick>;
  };
}

declare global {
  interface Window {
    MercadoPago?: new (llavePublica: string, opciones?: { locale?: string }) => SdkMercadoPago;
  }
}

let sdkPendiente: Promise<void> | null = null;

/** Carga el SDK de Mercado Pago una sola vez. */
function cargarSdk(): Promise<void> {
  if (window.MercadoPago) return Promise.resolve();
  sdkPendiente ??= new Promise<void>((resolver, rechazar) => {
    const script = document.createElement('script');
    script.src = SDK_URL;
    script.async = true;
    script.onload = () => resolver();
    script.onerror = () => {
      sdkPendiente = null;
      script.remove();
      rechazar(new Error('No se pudo cargar el formulario de pago. Revise su conexión e intente de nuevo.'));
    };
    document.head.appendChild(script);
  });
  return sdkPendiente;
}

/**
 * Formulario de tarjeta de Mercado Pago (Card Payment Brick) con los colores del sistema. Los datos de la tarjeta se
 * escriben en campos seguros de Mercado Pago: este sistema solo recibe un token de un solo uso.
 *   <app-formulario-tarjeta [token]="token" (resultado)="..." />
 */
@Component({
  selector: 'app-formulario-tarjeta',
  imports: [Aviso],
  template: `
    <div class="space-y-3">
      <app-aviso [mensaje]="error()" />
      @if (cargando()) {
        <p class="text-sm text-slate-500">Cargando el formulario de pago seguro…</p>
      }
      <div [id]="ID_CONTENEDOR" class="min-h-24"></div>
      <p class="text-center text-xs text-slate-500">
        Pago seguro con Mercado Pago. Los datos de su tarjeta no se guardan en este sistema.
      </p>
    </div>
  `,
})
export class FormularioTarjeta implements OnInit {
  private readonly cobros = inject(CobrosService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly ID_CONTENEDOR = ID_CONTENEDOR;

  readonly token = input.required<string>();
  readonly resultado = output<ResultadoPagoCobro>();

  protected readonly cargando = signal(true);
  protected readonly error = signal<string | null>(null);

  private brick: ControladorBrick | null = null;
  private activo = true;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.activo = false;
      this.brick?.unmount();
      this.brick = null;
    });
  }

  async ngOnInit(): Promise<void> {
    try {
      const [config] = await Promise.all([this.cobros.configuracionTarjeta(this.token()), cargarSdk()]);
      if (!this.activo) return;
      if (!window.MercadoPago) throw new Error('No se pudo cargar el formulario de pago. Intente de nuevo.');
      const mp = new window.MercadoPago(config.publicKey, { locale: 'es-PE' });
      const brick = await mp.bricks().create('cardPayment', ID_CONTENEDOR, {
        initialization: { amount: config.monto },
        locale: 'es-PE',
        customization: {
          // El cobro es de un solo pago: sin cuotas.
          paymentMethods: { minInstallments: 1, maxInstallments: 1 },
          visual: {
            style: { theme: 'default', customVariables: ESTILO_VINO },
            texts: { formSubmit: 'Pagar con tarjeta' },
          },
        },
        callbacks: {
          onReady: () => this.cargando.set(false),
          onSubmit: (datos) => this.enviar(datos),
          onError: () => this.error.set('No se pudo mostrar el formulario de pago. Intente de nuevo.'),
        },
      });
      if (!this.activo) {
        brick.unmount();
        return;
      }
      this.brick = brick;
    } catch (e) {
      this.error.set(mensajeDeError(e));
    } finally {
      this.cargando.set(false);
    }
  }

  /** El monto no se envía: el servidor cobra el de la base de datos. */
  private async enviar(datos: DatosBrick): Promise<void> {
    this.error.set(null);
    const email = datos.payer?.email?.trim();
    if (!datos.token || !datos.payment_method_id) {
      this.error.set('No se pudo leer los datos de la tarjeta. Intente de nuevo.');
      throw new Error('tarjeta sin token');
    }
    if (!email) {
      this.error.set('Ingrese su correo electrónico.');
      throw new Error('falta el correo');
    }
    try {
      const resultado = await this.cobros.pagarConTarjeta({
        token: this.token(),
        email,
        tarjeta: {
          token: datos.token,
          payment_method_id: datos.payment_method_id,
          issuer_id: datos.issuer_id ? String(datos.issuer_id) : undefined,
          identificacion_tipo: datos.payer?.identification?.type,
          identificacion_numero: datos.payer?.identification?.number,
        },
      });
      this.resultado.emit(resultado);
    } catch (e) {
      this.error.set(mensajeDeError(e));
      // Al rechazar, el formulario vuelve a quedar disponible para reintentar.
      throw e;
    }
  }
}

/** Colores y bordes del sistema (vino sobre neutros fríos), los mismos de styles.css. */
const ESTILO_VINO = {
  baseColor: '#7f2145', // vino-700: botón y acentos
  baseColorFirstVariant: '#661b39', // vino-800
  baseColorSecondVariant: '#f6e3e8', // vino-100
  buttonTextColor: '#ffffff',
  formBackgroundColor: '#ffffff',
  inputBackgroundColor: '#ffffff',
  textPrimaryColor: '#0f172a', // slate-900
  textSecondaryColor: '#64748b', // slate-500
  outlinePrimaryColor: '#b4476a', // vino-500: borde al enfocar
  outlineSecondaryColor: '#cbd5e1', // slate-300
  errorColor: '#b91c1c', // red-700
  successColor: '#15803d', // green-700
  borderRadiusSmall: '8px',
  borderRadiusMedium: '12px', // rounded-xl, como los demás campos
  borderRadiusLarge: '12px',
  formPadding: '0px',
};

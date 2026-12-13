import { Comprobante, MedioPago, TipoPago } from './contrato';
import { formatearFecha, formatearMonto } from './formato';

export const TEXTO_TIPO_PAGO: Record<TipoPago, string> = {
  PAGO_TOTAL: 'Pago total',
  AMORTIZACION: 'Amortización',
};
export const TEXTO_MEDIO_PAGO: Record<MedioPago, string> = {
  EFECTIVO: 'Efectivo',
  YAPE: 'Yape',
  TRANSFERENCIA: 'Transferencia',
};

export interface Fila {
  etiqueta: string;
  valor: string;
  destacado?: boolean;
}

export interface ItemBoleta {
  descripcion: string;
  precio: string;
  valorVenta: string;
  igv: string;
}

/** Todo lo que se escribe en el comprobante: lo usan la vista en pantalla y el PDF. */
export interface DocumentoBoleta {
  /** Falta si la base de datos aún no tiene sql/15_boleta.sql. */
  emisor: { razonSocial: string; nombreComercial: string; ruc: string; direccion: string } | null;
  titulo: string;
  numero: string;
  datos: Fila[];
  items: ItemBoleta[];
  totales: Fila[];
  enLetras: string | null;
  informativos: Fila[];
  leyenda: string | null;
  /** Texto del código QR. */
  qr: string | null;
  archivo: string;
}

/** Cómo pagó el cliente una transferencia (para la boleta). */
const TEXTO_CANAL_PAGO = { AGENTE: 'Agente (depósito)', APP_BANCO: 'App o banca por internet', OTRO: 'Otro canal' } as const;

export const AVISO_DEMO = 'DEMOSTRACIÓN - SIN VALOR TRIBUTARIO';

const hora = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function documentoBoleta(c: Comprobante): DocumentoBoleta {
  const b = c.boleta;
  const correlativo = String(c.numero).padStart(8, '0');
  const numero = b ? `${b.serie}-${correlativo}` : `N.° ${correlativo}`;
  const cuotas = c.cuotas.map((q) => q.numero).join(', ');
  const de = `${c.cuotas.length === 1 ? 'cuota' : 'cuotas'} ${cuotas}`;

  const items: ItemBoleta[] = [];
  if (b) {
    if (Number(c.interes) > 0) {
      items.push({ descripcion: `Interés del préstamo, ${de}`, precio: cifra(c.interes), valorVenta: cifra(b.op_gravada), igv: cifra(b.igv) });
    }
    if (Number(c.mora) > 0) {
      items.push({ descripcion: `Mora, ${de}`, precio: cifra(c.mora), valorVenta: cifra(c.mora), igv: cifra(0) });
    }
  }

  const totales: Fila[] = b
    ? [
        { etiqueta: 'Op. gravadas', valor: formatearMonto(b.op_gravada) },
        { etiqueta: 'Op. inafectas', valor: formatearMonto(b.op_inafecta) },
        { etiqueta: `IGV ${b.igv_porcentaje} %`, valor: formatearMonto(b.igv) },
        { etiqueta: 'IMPORTE TOTAL', valor: formatearMonto(b.importe_total), destacado: true },
      ]
    : [
        { etiqueta: 'Capital', valor: formatearMonto(c.capital) },
        { etiqueta: 'Interés', valor: formatearMonto(c.interes) },
        { etiqueta: 'Mora', valor: formatearMonto(c.mora) },
      ];

  const informativos: Fila[] = [
    ...(b ? [{ etiqueta: 'Devolución de capital (no es venta)', valor: formatearMonto(c.capital) }] : []),
    { etiqueta: 'Total recibido', valor: formatearMonto(c.monto), destacado: true },
    { etiqueta: 'Saldo pendiente', valor: c.cancelado ? 'Préstamo cancelado' : formatearMonto(c.saldo_pendiente) },
  ];

  return {
    emisor: b ? { razonSocial: b.razon_social, nombreComercial: b.nombre_comercial, ruc: b.ruc, direccion: b.direccion } : null,
    titulo: b ? 'BOLETA DE VENTA ELECTRÓNICA' : 'COMPROBANTE DE PAGO',
    numero,
    datos: [
      { etiqueta: 'Fecha de emisión', valor: `${formatearFecha(c.fecha)} ${hora.format(new Date(c.registrado_en))}` },
      ...(b ? [{ etiqueta: 'Moneda', valor: 'Soles (S/)' }] : []),
      { etiqueta: 'Cliente', valor: `${c.cliente.nombres} ${c.cliente.apellidos}` },
      { etiqueta: 'DNI', valor: c.cliente.dni },
      {
        etiqueta: 'Préstamo',
        valor: `N.° ${c.prestamo.id.slice(0, 8).toUpperCase()} · ${formatearMonto(c.prestamo.monto)} del ${formatearFecha(c.prestamo.fecha_desembolso)}`,
      },
      { etiqueta: 'Cuota(s)', valor: cuotas },
      { etiqueta: 'Operación', valor: TEXTO_TIPO_PAGO[c.tipo] },
      { etiqueta: 'Medio de pago', valor: TEXTO_MEDIO_PAGO[c.medio] },
      ...(c.transferencia ? [{ etiqueta: 'Pagó por', valor: TEXTO_CANAL_PAGO[c.transferencia.canal] }] : []),
      ...(c.referencia ? [{ etiqueta: 'Voucher', valor: `Operación N.° ${c.referencia} del ${formatearFecha(c.fecha)}` }] : []),
      { etiqueta: 'Sede', valor: c.sede },
      { etiqueta: 'Atendido por', valor: c.trabajador },
    ],
    items,
    totales,
    enLetras: b ? `SON: ${montoEnLetras(b.importe_total)}` : null,
    informativos,
    leyenda: b ? 'Representación impresa de la boleta de venta electrónica' : null,
    // Orden de SUNAT: RUC|tipo|serie|número|IGV|total|fecha|tipo de doc.|número de doc.|  (03 = boleta, 1 = DNI)
    qr: b ? `${b.ruc}|03|${b.serie}|${correlativo}|${Number(b.igv).toFixed(2)}|${Number(b.importe_total).toFixed(2)}|${c.fecha}|1|${c.cliente.dni}|` : null,
    archivo: `${b ? 'boleta' : 'comprobante'}-${b ? numero : correlativo}.pdf`,
  };
}

/** 1234.5 → '1,234.50' (sin el signo de la moneda, para las columnas del detalle). */
function cifra(valor: number | string): string {
  return formatearMonto(valor).replace('S/ ', '');
}

const UNIDADES = [
  '', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE',
  'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE',
  'VEINTE', 'VEINTIUNO', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE',
];
const DECENAS = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
const CENTENAS = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];

function hastaMil(n: number): string {
  if (n === 100) return 'CIEN';
  const resto = n % 100;
  const bajo = resto < 30 ? UNIDADES[resto] : `${DECENAS[Math.floor(resto / 10)]}${resto % 10 ? ` Y ${UNIDADES[resto % 10]}` : ''}`;
  return [CENTENAS[Math.floor(n / 100)], bajo].filter(Boolean).join(' ');
}

/** 'UNO' se apocopa delante de 'MIL' y 'MILLONES': 21 000 → VEINTIÚN MIL. */
function apocopar(texto: string): string {
  return texto.replace(/VEINTIUNO$/, 'VEINTIÚN').replace(/UNO$/, 'UN');
}

function entero(n: number): string {
  if (n === 0) return 'CERO';
  const millones = Math.floor(n / 1_000_000);
  const miles = Math.floor(n / 1000) % 1000;
  return [
    millones === 1 ? 'UN MILLÓN' : millones > 1 ? `${apocopar(hastaMil(millones))} MILLONES` : '',
    miles === 1 ? 'MIL' : miles > 1 ? `${apocopar(hastaMil(miles))} MIL` : '',
    hastaMil(n % 1000),
  ]
    .filter(Boolean)
    .join(' ');
}

/** 40 → 'CUARENTA CON 00/100 SOLES' (se parte del texto a 2 decimales: sin errores de coma flotante). */
export function montoEnLetras(monto: number | string): string {
  const [soles, centimos] = Number(monto).toFixed(2).split('.');
  return `${entero(Number(soles))} CON ${centimos}/100 SOLES`;
}

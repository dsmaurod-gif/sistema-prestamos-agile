import { AVISO_DEMO, DocumentoBoleta, Fila } from './boleta';

const ANCHO = 148;
const MARGEN = 10;
const DERECHA = ANCHO - MARGEN;

/** Descarga el comprobante como PDF en A5. jsPDF se carga recién aquí para no pesar en el arranque. */
export async function descargarBoletaPdf(
  d: DocumentoBoleta,
  imagenQr: string | null,
  voucher: { mime: string; base64: string } | null = null,
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a5' });
  let y = 14;

  const escribir = (texto: string, x: number, tamano = 8, negrita = false, alinear: 'left' | 'center' | 'right' = 'left') => {
    pdf.setFont('helvetica', negrita ? 'bold' : 'normal');
    pdf.setFontSize(tamano);
    pdf.text(texto, x, y, { align: alinear });
  };
  const ajustar = (texto: string, ancho: number, tamano = 8): string[] => {
    pdf.setFontSize(tamano);
    return pdf.splitTextToSize(texto, ancho) as string[];
  };
  const linea = () => {
    pdf.setDrawColor(180);
    pdf.line(MARGEN, y, DERECHA, y);
    y += 5;
  };

  if (d.emisor) {
    // Izquierda: la empresa. Derecha: recuadro con RUC, tipo de documento y número.
    const inicio = y;
    for (const [texto, tamano, negrita] of [
      [d.emisor.razonSocial, 10, true],
      [d.emisor.nombreComercial, 8, false],
      [d.emisor.direccion, 8, false],
    ] as const) {
      for (const parte of ajustar(texto, 66, tamano)) {
        escribir(parte, MARGEN, tamano, negrita);
        y += 4.5;
      }
    }
    const finEmisor = y;
    const centro = DERECHA - 27;
    pdf.setDrawColor(60);
    pdf.rect(DERECHA - 54, inicio - 5, 54, 27);
    y = inicio;
    for (const texto of [`RUC ${d.emisor.ruc}`, 'BOLETA DE VENTA', 'ELECTRÓNICA', d.numero]) {
      escribir(texto, centro, 9, true, 'center');
      y += 5.5;
    }
    y = Math.max(finEmisor, inicio + 24);
  } else {
    escribir(d.titulo, ANCHO / 2, 12, true, 'center');
    y += 6;
    escribir(d.numero, ANCHO / 2, 9, false, 'center');
    y += 4;
  }
  linea();

  for (const fila of d.datos) {
    escribir(`${fila.etiqueta}:`, MARGEN, 8, true);
    for (const parte of ajustar(fila.valor, DERECHA - MARGEN - 30)) {
      escribir(parte, MARGEN + 30);
      y += 4.2;
    }
  }
  y += 1;

  if (d.items.length > 0) {
    linea();
    const columnas = () => {
      escribir('Cant.', MARGEN, 7.5, true);
      escribir('Descripción', MARGEN + 10, 7.5, true);
      escribir('P. unit.', DERECHA - 40, 7.5, true, 'right');
      escribir('Valor venta', DERECHA - 17, 7.5, true, 'right');
      escribir('IGV', DERECHA, 7.5, true, 'right');
      y += 5;
    };
    columnas();
    for (const item of d.items) {
      escribir('1', MARGEN);
      escribir(item.precio, DERECHA - 40, 8, false, 'right');
      escribir(item.valorVenta, DERECHA - 17, 8, false, 'right');
      escribir(item.igv, DERECHA, 8, false, 'right');
      for (const parte of ajustar(item.descripcion, 58)) {
        escribir(parte, MARGEN + 10);
        y += 4.2;
      }
    }
  }
  linea();

  const filas = (lista: Fila[], xEtiqueta: number) => {
    for (const fila of lista) {
      escribir(fila.etiqueta, xEtiqueta, 8.5, fila.destacado);
      escribir(fila.valor, DERECHA, 8.5, fila.destacado, 'right');
      y += 4.8;
    }
  };
  filas(d.totales, ANCHO / 2);
  if (d.enLetras) {
    y += 1;
    for (const parte of ajustar(d.enLetras, DERECHA - MARGEN)) {
      escribir(parte, MARGEN, 8, true);
      y += 4.2;
    }
  }
  linea();
  filas(d.informativos, MARGEN);

  if (imagenQr) {
    // El QR y las leyendas necesitan unos 45 mm; si no entran, pasan a otra hoja.
    if (y > 160) {
      pdf.addPage();
      y = MARGEN;
    }
    pdf.addImage(imagenQr, 'PNG', ANCHO / 2 - 15, y, 30, 30);
    y += 34;
  }
  if (d.leyenda) {
    escribir(d.leyenda, ANCHO / 2, 8, false, 'center');
    y += 5;
  }
  if (d.emisor) escribir(AVISO_DEMO, ANCHO / 2, 9, true, 'center');

  if (voucher) {
    // El voucher de la transferencia va en una hoja aparte
    pdf.addPage();
    y = MARGEN + 4;
    escribir('Voucher adjunto', MARGEN, 10, true);
    y += 6;
    if (voucher.mime === 'application/pdf') {
      escribir('El voucher es un PDF guardado en el sistema (Transferencias → Ver voucher).', MARGEN, 8);
    } else {
      const formato = voucher.mime === 'image/png' ? 'PNG' : 'JPEG';
      const imagen = 'data:' + voucher.mime + ';base64,' + voucher.base64;
      const props = pdf.getImageProperties(imagen);
      const ancho = Math.min(DERECHA - MARGEN, ((190 - y) * props.width) / props.height);
      pdf.addImage(imagen, formato, MARGEN, y, ancho, (ancho * props.height) / props.width);
    }
  }

  pdf.save(d.archivo);
}

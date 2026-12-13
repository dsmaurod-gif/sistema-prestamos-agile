import { describe, expect, it } from 'vitest';
import { documentoBoleta, montoEnLetras } from './boleta';
import { Comprobante } from './contrato';

const pago: Comprobante = {
  id: 'a',
  numero: 25,
  fecha: '2026-02-10',
  registrado_en: '2026-02-10T15:30:00Z',
  sede: 'Sede Trujillo',
  trabajador: 'Asesor Trujillo',
  cliente: { nombres: 'ANA', apellidos: 'PRUEBA', dni: '10000001' },
  prestamo: { id: 'abcdef12-0000', monto: 1000, plazo_meses: 2, fecha_desembolso: '2026-01-01' },
  tipo: 'AMORTIZACION',
  medio: 'YAPE',
  monto: 540,
  capital: 500,
  interes: 35.4,
  mora: 4.6,
  saldo_pendiente: 100,
  cancelado: false,
  cuotas: [{ numero: 1, capital: 500, interes: 35.4, mora: 4.6 }],
  boleta: {
    razon_social: 'PRÉSTAMOS DEMO S.A.C.',
    nombre_comercial: 'Préstamos Demo',
    ruc: '20XXXXXXXXX',
    direccion: 'Av. Ejemplo 123',
    serie: 'B001',
    igv_porcentaje: 18,
    op_gravada: 30,
    igv: 5.4,
    op_inafecta: 4.6,
    importe_total: 40,
  },
};

describe('montoEnLetras', () => {
  it.each([
    [0, 'CERO CON 00/100 SOLES'],
    [1, 'UNO CON 00/100 SOLES'],
    [40, 'CUARENTA CON 00/100 SOLES'],
    [100, 'CIEN CON 00/100 SOLES'],
    [116.5, 'CIENTO DIECISÉIS CON 50/100 SOLES'],
    [566.31, 'QUINIENTOS SESENTA Y SEIS CON 31/100 SOLES'],
    [1000, 'MIL CON 00/100 SOLES'],
    [21000.01, 'VEINTIÚN MIL CON 01/100 SOLES'],
    [1900, 'MIL NOVECIENTOS CON 00/100 SOLES'],
    [1000000, 'UN MILLÓN CON 00/100 SOLES'],
  ])('%s', (monto, texto) => {
    expect(montoEnLetras(monto)).toBe(texto);
  });
});

describe('documentoBoleta', () => {
  it('arma la boleta con serie, ítems, total en letras y datos del QR', () => {
    const d = documentoBoleta(pago);
    expect(d.titulo).toBe('BOLETA DE VENTA ELECTRÓNICA');
    expect(d.numero).toBe('B001-00000025');
    expect(d.items.map((i) => i.valorVenta)).toEqual(['30.00', '4.60']);
    expect(d.enLetras).toBe('SON: CUARENTA CON 00/100 SOLES');
    expect(d.qr).toBe('20XXXXXXXXX|03|B001|00000025|5.40|40.00|2026-02-10|1|10000001|');
    expect(d.archivo).toBe('boleta-B001-00000025.pdf');
  });

  it('sin el script 15 en la base muestra el comprobante simple', () => {
    const d = documentoBoleta({ ...pago, boleta: undefined });
    expect(d.titulo).toBe('COMPROBANTE DE PAGO');
    expect(d.emisor).toBeNull();
    expect(d.qr).toBeNull();
  });
});

import { formatearFecha, formatearMonto } from './formato';

describe('formato', () => {
  it('formatea montos con S/ y dos decimales', () => {
    expect(formatearMonto(1234.5)).toBe('S/ 1,234.50');
    expect(formatearMonto('0.01')).toBe('S/ 0.01');
    expect(formatearMonto(null)).toBe('');
  });

  it('formatea fechas AAAA-MM-DD sin correr el día', () => {
    expect(formatearFecha('2026-01-01')).toBe('01/01/2026');
  });

  it('formatea marcas de tiempo en hora de Lima', () => {
    // 03:00 UTC del 2 de enero = 22:00 del 1 de enero en Lima
    expect(formatearFecha('2026-01-02T03:00:00Z')).toBe('01/01/2026');
  });
});

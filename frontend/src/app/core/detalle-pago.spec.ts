import { describe, expect, it } from 'vitest';
import { DetallePagoCuota } from './contrato';
import { textoCuotasCubiertas } from './detalle-pago';

const cuota = (numero: number, completa: boolean): DetallePagoCuota => ({ numero, completa, mora: 0, interes: 0, capital: 0 });

describe('textoCuotasCubiertas', () => {
  it('una cuota completa', () => {
    expect(textoCuotasCubiertas([cuota(1, true)])).toBe('Cubre la cuota 1 completa');
  });
  it('varias cuotas completas', () => {
    expect(textoCuotasCubiertas([cuota(1, true), cuota(2, true)])).toBe('Cubre las cuotas 1 y 2 completas');
    expect(textoCuotasCubiertas([cuota(1, true), cuota(2, true), cuota(3, true)])).toBe('Cubre las cuotas 1, 2 y 3 completas');
  });
  it('una cuota completa y parte de la siguiente', () => {
    expect(textoCuotasCubiertas([cuota(1, true), cuota(2, false)])).toBe('Cubre la cuota 1 completa y parte de la cuota 2');
  });
  it('solo parte de una cuota', () => {
    expect(textoCuotasCubiertas([cuota(1, false)])).toBe('Cubre parte de la cuota 1');
  });
  it('sin cuotas no dice nada', () => {
    expect(textoCuotasCubiertas([])).toBe('');
  });
});

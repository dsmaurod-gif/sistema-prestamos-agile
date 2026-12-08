import { describe, expect, it } from 'vitest';
import { CuotaCalculada } from '../core/contrato';
import { montoExigible, sumarMontos } from './pagos.service';

const cuota = (numero: number, estado: CuotaCalculada['estado'], total: number): CuotaCalculada => ({
  id: String(numero),
  numero,
  fecha_vencimiento: '2026-01-01',
  cuota: total,
  estado,
  pagado: 0,
  saldo_cuota: total,
  mora: 0,
  mora_pendiente: 0,
  total_pendiente: total,
  dias_atraso: 0,
  mora_congelada_hasta: null,
});

describe('montoExigible', () => {
  it('con cuotas vencidas es la suma de todas ellas', () => {
    expect(montoExigible([cuota(1, 'PAGADA', 100), cuota(2, 'VENCIDA', 110.1), cuota(3, 'VENCIDA', 105.2), cuota(4, 'PENDIENTE', 100)])).toBe(215.3);
  });

  it('sin vencidas es la próxima cuota pendiente', () => {
    expect(montoExigible([cuota(2, 'PENDIENTE', 90), cuota(1, 'PAGADA', 100), cuota(3, 'PENDIENTE', 80)])).toBe(90);
  });

  it('un préstamo pagado no exige nada', () => {
    expect(montoExigible([cuota(1, 'PAGADA', 100)])).toBe(0);
  });
});

describe('sumarMontos', () => {
  it('suma en céntimos sin error de coma flotante', () => {
    expect(sumarMontos([0.1, 0.2])).toBe(0.3);
    expect(sumarMontos(['10.05', 0.95])).toBe(11);
  });
});

import { separarIgv } from './igv';
import { formatearTasa, tcea, tceaDeEvaluacion } from './tcea';

// Cronogramas reales de la base (5,000 a 6 meses, TEA 30 %, 14/12/2026): sql/23 y sql/28.
const SIN_IGV = [898.98, 898.98, 898.98, 898.98, 898.98, 898.96];
const CON_IGV = [911.04, 911.04, 911.04, 911.04, 911.04, 911.06];

describe('tcea', () => {
  it('sin IGV en la cuota, la TCEA es la TEA (30 %)', () => {
    expect(formatearTasa(tcea(5000, SIN_IGV))).toBe('30.00%');
  });

  it('con IGV en la cuota, la TCEA sube a ≈ 36.21 %', () => {
    const t = tcea(5000, CON_IGV) ?? 0;
    // TEM con IGV = ((1.30)^(30/360) - 1) × 1.18, anualizada
    const esperada = Math.pow(1 + (Math.pow(1.3, 30 / 360) - 1) * 1.18, 12) - 1;
    expect(t).toBeCloseTo(esperada, 3);
    // La cuota redondeada a céntimos (911.04) deja la TCEA real una centésima arriba de la teórica (36.20 %)
    expect(formatearTasa(t)).toBe('36.21%');
  });

  it('desde el informe de evaluación da lo mismo que desde el cronograma', () => {
    expect(tceaDeEvaluacion(5000, 6, 911.04, 5466.26)).toBeCloseTo(tcea(5000, CON_IGV) ?? 0, 6);
  });

  it('devuelve null si no hay datos válidos y 0 si no hay costo', () => {
    expect(tcea(0, SIN_IGV)).toBeNull();
    expect(tcea(5000, [])).toBeNull();
    expect(tcea(5000, [100])).toBeNull();
    expect(tcea(1000, [500, 500])).toBe(0);
    expect(tceaDeEvaluacion(5000, 6, null, null)).toBeNull();
    expect(formatearTasa(null)).toBe('—');
  });
});

describe('separarIgv', () => {
  it('separa el IGV con el mismo redondeo que la boleta', () => {
    expect(separarIgv(130.42, 0.18)).toEqual({ interes: 110.53, igv: 19.89 });
    expect(separarIgv(110.52, 0)).toEqual({ interes: 110.52, igv: 0 });
    expect(separarIgv(110.52, undefined)).toEqual({ interes: 110.52, igv: 0 });
  });
});

/**
 * EXPERIMENTO (sql/28_igv_en_cuota.sql): en los préstamos con IGV en la cuota, `cuotas.interes` guarda
 * interés + IGV. Esto lo separa con el mismo redondeo que la boleta (base = interés ÷ (1 + tasa)).
 */
export function separarIgv(interesConIgv: number, tasa: number | null | undefined): { interes: number; igv: number } {
  const total = Number(interesConIgv) || 0;
  const t = Number(tasa) || 0;
  if (t <= 0) return { interes: total, igv: 0 };
  const base = Math.round((total / (1 + t)) * 100) / 100;
  return { interes: base, igv: Math.round((total - base) * 100) / 100 };
}

/** Tasa del préstamo en porcentaje entero para mostrar ("18"). */
export function porcentajeIgv(tasa: number | null | undefined): string {
  return String(Math.round((Number(tasa) || 0) * 100));
}

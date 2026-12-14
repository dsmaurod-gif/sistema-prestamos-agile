/**
 * TCEA (tasa de costo efectivo anual) de un préstamo: la tasa que iguala lo desembolsado con las cuotas que
 * paga el cliente (tasa interna de retorno), llevada a un año de 360 días, la misma convención con que la base
 * pasa de TEA a TEM. Incluye todo lo que va en la cuota: interés y, si se cobra, el IGV (sql/28).
 * La mora no entra: solo se paga si hay atraso.
 */
export const DIAS_ENTRE_CUOTAS = 30;

export function tcea(monto: number, cuotas: number[], diasEntreCuotas = DIAS_ENTRE_CUOTAS): number | null {
  const m = Number(monto);
  const flujo = cuotas.map(Number);
  if (!(m > 0) || flujo.length === 0 || flujo.some((c) => !Number.isFinite(c) || c < 0)) return null;
  const total = flujo.reduce((a, c) => a + c, 0);
  if (total < m) return null;
  if (total === m) return 0;

  // Valor presente de las cuotas a la tasa por periodo r; baja cuando r sube, así que se busca por bisección.
  const valorPresente = (r: number) => flujo.reduce((a, c, i) => a + c / Math.pow(1 + r, i + 1), 0);
  let bajo = 0;
  let alto = 1;
  while (valorPresente(alto) > m && alto < 1e6) alto *= 2;
  for (let i = 0; i < 200; i++) {
    const medio = (bajo + alto) / 2;
    if (valorPresente(medio) > m) bajo = medio;
    else alto = medio;
  }
  const porPeriodo = (bajo + alto) / 2;
  return Math.pow(1 + porPeriodo, 360 / diasEntreCuotas) - 1;
}

/**
 * TCEA a partir del informe de evaluación (aún no hay cronograma): todas las cuotas valen `cuota`
 * y la última absorbe la diferencia de céntimos hasta `totalAPagar`.
 */
export function tceaDeEvaluacion(monto: number, plazo: number, cuota: number | null, totalAPagar: number | null): number | null {
  if (cuota === null || totalAPagar === null || !Number.isInteger(plazo) || plazo < 1) return null;
  const cuotas = Array.from({ length: plazo }, () => Number(cuota));
  cuotas[plazo - 1] = Math.round((Number(totalAPagar) - Number(cuota) * (plazo - 1)) * 100) / 100;
  return tcea(monto, cuotas);
}

/** '36.21%' (dos decimales); '—' si no se puede calcular. */
export function formatearTasa(tasa: number | null): string {
  return tasa === null ? '—' : `${(tasa * 100).toFixed(2)}%`;
}

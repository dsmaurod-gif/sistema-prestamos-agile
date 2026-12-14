import { DetallePagoCuota } from './contrato';

/** "Cubre la cuota 1 completa y parte de la cuota 2", según lo que el pago deja pagado y lo que solo abona. */
export function textoCuotasCubiertas(cuotas: DetallePagoCuota[]): string {
  const completas = cuotas.filter((c) => c.completa).map((c) => c.numero);
  const parciales = cuotas.filter((c) => !c.completa).map((c) => c.numero);
  const lista = (n: number[]) => (n.length === 1 ? `la cuota ${n[0]}` : `las cuotas ${n.slice(0, -1).join(', ')} y ${n[n.length - 1]}`);
  const partes: string[] = [];
  if (completas.length > 0) partes.push(`${lista(completas)} completa${completas.length > 1 ? 's' : ''}`);
  if (parciales.length > 0) partes.push(`parte de ${lista(parciales)}`);
  return partes.length > 0 ? `Cubre ${partes.join(' y ')}` : '';
}

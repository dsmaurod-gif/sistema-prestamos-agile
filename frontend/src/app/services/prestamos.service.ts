import { inject, Injectable } from '@angular/core';
import { resultado, rpc, SUPABASE } from '../core/supabase';
import {
  AprobarPrestamoParams,
  BuscarPrestamosParams,
  CarteraParams,
  EvaluacionPrestamo,
  EvaluarPrestamoParams,
  FilaCartera,
  PrestamoConCuotas,
  PrestamoDetalle,
  PrestamoHistorial,
  Sede,
  Uuid,
} from '../core/contrato';

export interface PrestamoContrato extends PrestamoDetalle {
  sedes: { nombre: string } | null;
  trabajadores: { nombre: string } | null;
}

@Injectable({ providedIn: 'root' })
export class PrestamosService {
  private readonly db = inject(SUPABASE);

  /** fn_evaluar_prestamo → informe de evaluación. No crea nada. */
  async evaluar(params: EvaluarPrestamoParams): Promise<EvaluacionPrestamo> {
    return rpc(this.db, 'fn_evaluar_prestamo', params);
  }

  /** fn_aprobar_prestamo → id del préstamo creado con su cronograma. Irreversible. */
  async aprobar(datos: AprobarPrestamoParams): Promise<Uuid> {
    return rpc(this.db, 'fn_aprobar_prestamo', datos);
  }

  /** EXPERIMENTO (sql/28): IGV que se cobra en la cuota de un préstamo nuevo (0 si no aplica o no está el script). */
  async igvVigente(): Promise<number> {
    try {
      return Number(await rpc(this.db, 'fn_igv_vigente', {})) || 0;
    } catch {
      return 0;
    }
  }

  /** fn_fecha_hoy → fecha operativa del sistema ('AAAA-MM-DD'). */
  async fechaSistema(): Promise<string> {
    return rpc(this.db, 'fn_fecha_hoy', {});
  }

  /** Préstamo con su cliente y su cronograma. */
  async obtener(id: Uuid): Promise<PrestamoDetalle> {
    return resultado(
      await this.db.from('prestamos').select('*, clientes(*), cuotas(*)').eq('id', id).single(),
    );
  }

   async obtenerContrato(id: Uuid): Promise<PrestamoContrato> {
    const prestamo = resultado(
      await this.db
        .from('prestamos')
        .select('*, clientes(*), cuotas(*), sedes(nombre), trabajadores(nombre)')
        .eq('id', id)
        .single(),
    ) as unknown as PrestamoContrato; // PostgREST devuelve cada relación como objeto
    prestamo.cuotas.sort((a, b) => a.numero - b.numero);
    return prestamo;
  }

  /** Préstamos de un cliente, del más reciente al más antiguo. */
  async listarPorCliente(clienteId: Uuid): Promise<PrestamoConCuotas[]> {
    return resultado(
      await this.db
        .from('prestamos')
        .select('*, cuotas(*)')
        .eq('cliente_id', clienteId)
        .order('fecha_desembolso', { ascending: false }),
    );
  }

  /** Cartera de /inicio: bloques MES y MOROSO de la sede (el asesor puede elegir otra o todas). */
  async cartera(params: CarteraParams): Promise<FilaCartera[]> {
    return rpc(this.db, 'fn_cartera_inicio', params);
  }

  /** HU-10 historial con filtros de cliente, estado de cartera, sede y rango de fechas. Solo lectura. */
  async buscar(filtros: BuscarPrestamosParams): Promise<PrestamoHistorial[]> {
    return rpc(this.db, 'fn_buscar_prestamos', filtros);
  }

  /**
   * Ids de los préstamos cuya cuota que VENCE entre dos fechas (inclusive, 'AAAA-MM-DD') ya está pagada,
   * sin importar cuándo se pagó: un adelanto cuenta en el mes en que vencía la cuota.
   */
  async idsConCuotaDelMesPagada(desde: string, hasta: string): Promise<Set<Uuid>> {
    const filas = resultado(
      await this.db
        .from('cuotas')
        .select('prestamo_id')
        .eq('estado', 'PAGADA')
        .gte('fecha_vencimiento', desde)
        .lte('fecha_vencimiento', hasta),
    ) as { prestamo_id: Uuid }[];
    return new Set(filas.map((f) => f.prestamo_id));
  }

  /** Lista todas las sedes disponibles para el filtro de préstamos. */
  async listarSedes(): Promise<Sede[]> {
    return resultado(await this.db.from('sedes').select('id, nombre, ciudad').order('nombre'));
  }
}

import { inject, Injectable } from '@angular/core';
import { funcion, resultado, rpc, SUPABASE } from '../core/supabase';
import { sinTildes } from '../core/validaciones';
import {
  Cliente,
  DeudaCliente,
  RegistrarClienteParams,
  RespuestaConsultaDni,
  RespuestaConsultaRuc,
  Uuid,
} from '../core/contrato';

@Injectable({ providedIn: 'root' })
export class ClientesService {
  private readonly db = inject(SUPABASE);

  /** fn_registrar_cliente → id del cliente nuevo. */
  async registrar(datos: RegistrarClienteParams): Promise<Uuid> {
    return rpc(this.db, 'fn_registrar_cliente', datos);
  }

  /** Edge Function consultar-dni (RENIEC). Si el servicio no responde lanza un error: la pantalla ofrece el ingreso manual. */
  async consultarDni(dni: string): Promise<RespuestaConsultaDni> {
    return funcion<RespuestaConsultaDni>(this.db, 'consultar-dni', { dni });
  }

  /** Edge Function consultar-ruc (SUNAT). Solo se acepta un RUC ACTIVO y HABIDO (lo valida la pantalla). */
  async consultarRuc(ruc: string): Promise<RespuestaConsultaRuc> {
    return funcion<RespuestaConsultaRuc>(this.db, 'consultar-ruc', { ruc });
  }

  /** Busca por DNI o RUC exactos, o por parte del nombre o apellido (máximo 20). */
  async buscar(texto: string): Promise<Cliente[]> {
    // Sin tildes y sin los caracteres que romperían el filtro de PostgREST
    const q = sinTildes(texto)
      .trim()
      .replace(/[,()"\\%*]/g, '');
    if (!q) return [];
    // Los nombres pueden estar guardados con tilde ("SEBASTIÁN") o sin ella.
    // Cada vocal se busca como «cualquier carácter» (_), así "sebastian" y "sebastián" encuentran ambos.
    const patron = q.replace(/[aeiou]/gi, '_');
    return resultado(
      await this.db
        .from('clientes')
        .select('*')
        .or(`dni.eq.${q},ruc.eq.${q},apellidos.ilike.%${patron}%,nombres.ilike.%${patron}%`)
        .limit(20),
    );
  }

  async obtener(id: Uuid): Promise<Cliente> {
    return resultado(await this.db.from('clientes').select('*').eq('id', id).single());
  }

  /** fn_deuda_cliente → deuda vencida y mora del cliente. */
  async deuda(clienteId: Uuid): Promise<DeudaCliente> {
    const [fila] = await rpc(this.db, 'fn_deuda_cliente', { p_cliente: clienteId });
    return fila;
  }

  /** fn_capital_vigente → capital vigente del cliente. */
  async capitalVigente(clienteId: Uuid): Promise<number> {
    return rpc(this.db, 'fn_capital_vigente', { p_cliente: clienteId });
  }
}

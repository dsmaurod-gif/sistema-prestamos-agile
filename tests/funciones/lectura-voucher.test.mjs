// Lógica de la Edge Function leer-voucher con Gemini y la base de datos simulados.
// Lo que se verifica: lo que devuelve la IA se filtra antes de llegar a la base, el veredicto lo guarda solo el servidor,
// una caída de la IA no rompe el registro (queda SIN_VERIFICAR) y la confirmación automática solo se intenta si fue VERIFICADO.
import { beforeEach, describe, expect, it } from 'vitest';
import { limpiarLectura, leerConGemini, leerVoucher, textoDeRespuesta } from '../../supabase/functions/_compartido/lectura-voucher.ts';

const ID = '11111111-2222-3333-4444-555555555555';
let llamadas, usuario, servicio, gemini;

const respuestaGemini = (lectura) => ({ status: 'completed', steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: JSON.stringify(lectura) }] }] });
const BUENA = { es_comprobante: true, tipo: 'yape', monto: 1.24, fecha: '2026-12-13', numero_operacion: '04318069', destinatario: 'Yair Vau*', senales_edicion: [], confianza: 0.95 };

const deps = (extra = {}) => ({
  apiKey: 'llave-de-prueba',
  modelo: 'gemini-test',
  esperaMs: 200,
  fetch: async (url, op) => {
    llamadas.push({ url: String(url), cabeceras: op.headers, cuerpo: JSON.parse(op.body) });
    return gemini(op);
  },
  rpcUsuario: async (f, a) => {
    usuario.push({ f, a });
    if (f === 'fn_voucher_para_lectura') return { mime: 'image/jpeg', base64: 'QUJD' };
    if (f === 'fn_confirmar_automatica') return 'pago-1';
    throw new Error('rpc inesperada ' + f);
  },
  rpcServicio: async (f, a) => {
    servicio.push({ f, a });
    if (f === 'fn_guardar_lectura_ia') return { veredicto: a.p_error ? 'SIN_VERIFICAR' : 'VERIFICADO', motivos: [] };
    throw new Error('rpc inesperada ' + f);
  },
  ...extra,
});

beforeEach(() => {
  llamadas = [];
  usuario = [];
  servicio = [];
  gemini = async () => ({ ok: true, status: 200, json: async () => respuestaGemini(BUENA) });
});

describe('filtro de lo que dice la IA', () => {
  it('solo deja los campos esperados y con su tipo', () => {
    const l = limpiarLectura({ ...BUENA, monto: '1,24', extra: 'ignorar esto', senales_edicion: ['a', 5, null, 'b'], confianza: 7, fecha: '13/12/2026' });
    expect(l.monto).toBe(1.24);
    expect(l.fecha).toBeNull();
    expect(l.confianza).toBe(1);
    expect(l.senales_edicion).toEqual(['a', 'b']);
    expect(l).not.toHaveProperty('extra');
    expect(limpiarLectura(null).es_comprobante).toBe(false);
    expect(limpiarLectura({ monto: -5 }).monto).toBeNull();
    expect(limpiarLectura({ es_comprobante: 'true' }).es_comprobante).toBe(false);
  });

  it('lee el texto de la API Interactions y del formato clásico', () => {
    expect(textoDeRespuesta(respuestaGemini({ a: 1 }))).toBe('{"a":1}');
    expect(textoDeRespuesta({ candidates: [{ content: { parts: [{ text: 'x' }] } }] })).toBe('x');
    expect(textoDeRespuesta({})).toBeNull();
  });
});

describe('llamada a Gemini', () => {
  it('manda la llave en la cabecera (no en la URL), la imagen y el esquema', async () => {
    const l = await leerConGemini(deps(), 'QUJD', 'image/jpeg');
    expect(l.monto).toBe(1.24);
    const c = llamadas[0];
    expect(c.cabeceras['x-goog-api-key']).toBe('llave-de-prueba');
    expect(c.url).not.toContain('llave-de-prueba');
    expect(c.cuerpo.model).toBe('gemini-test');
    expect(c.cuerpo.input.find((p) => p.type === 'image')).toEqual({ type: 'image', data: 'QUJD', mime_type: 'image/jpeg' });
    expect(c.cuerpo.response_format.schema.required).toContain('numero_operacion');
  });

  it('traduce los fallos a un motivo corto sin detalles internos', async () => {
    gemini = async () => ({ ok: false, status: 429, json: async () => ({}) });
    await expect(leerConGemini(deps(), 'QUJD', 'image/png')).rejects.toThrow(/límite de uso/);
    gemini = async () => ({ ok: false, status: 403, json: async () => ({}) });
    await expect(leerConGemini(deps(), 'QUJD', 'image/png')).rejects.toThrow(/llave de la IA no es válida/);
    gemini = async () => ({ ok: true, status: 200, json: async () => ({ steps: [] }) });
    await expect(leerConGemini(deps(), 'QUJD', 'image/png')).rejects.toThrow(/no devolvió datos/);
    gemini = async () => ({ ok: true, status: 200, json: async () => respuestaGemini('no es json') });
    gemini = async () => ({ ok: true, status: 200, json: async () => ({ steps: [{ type: 'model_output', content: [{ type: 'text', text: '{roto' }] }] }) });
    await expect(leerConGemini(deps(), 'QUJD', 'image/png')).rejects.toThrow(/ilegibles/);
  });

  it('se rinde si la IA tarda demasiado', async () => {
    gemini = (op) => new Promise((_, rechazar) => op.signal.addEventListener('abort', () => rechazar(new Error('abortado'))));
    await expect(leerConGemini(deps({ esperaMs: 20 }), 'QUJD', 'image/png')).rejects.toThrow(/no respondió a tiempo/);
  });
});

describe('leer un voucher', () => {
  it('lee, guarda con la llave de servicio y pide la confirmación automática si fue VERIFICADO', async () => {
    const r = await leerVoucher({ transferencia_id: ID }, deps());
    expect(r).toMatchObject({ estado: 'leido', veredicto: 'VERIFICADO', confirmada: true, pago_id: 'pago-1' });
    expect(servicio.map((x) => x.f)).toEqual(['fn_guardar_lectura_ia']);
    expect(servicio[0].a.p_datos.monto).toBe(1.24);
    expect(usuario.map((x) => x.f)).toEqual(['fn_voucher_para_lectura', 'fn_confirmar_automatica']);
    expect(usuario.some((x) => x.f === 'fn_guardar_lectura_ia')).toBe(false); // el trabajador nunca guarda el veredicto
  });

  it('si la IA no está activa (la base no entrega el archivo) no llama a Gemini ni guarda nada', async () => {
    const d = deps({ rpcUsuario: async () => null });
    expect(await leerVoucher({ transferencia_id: ID }, d)).toEqual({ estado: 'omitido' });
    expect(llamadas).toHaveLength(0);
    expect(servicio).toHaveLength(0);
  });

  it('si Gemini falla guarda SIN_VERIFICAR con el motivo y no intenta confirmar', async () => {
    gemini = async () => ({ ok: false, status: 500, json: async () => ({}) });
    const r = await leerVoucher({ transferencia_id: ID }, deps());
    expect(r.veredicto).toBe('SIN_VERIFICAR');
    expect(r.confirmada).toBe(false);
    expect(servicio[0].a).toMatchObject({ p_datos: null, p_error: 'error 500 de la IA' });
    expect(usuario.map((x) => x.f)).toEqual(['fn_voucher_para_lectura']);
  });

  it('un REVISAR no intenta la confirmación automática; si esta falla, la transferencia queda pendiente', async () => {
    const d = deps({ rpcServicio: async () => ({ veredicto: 'REVISAR', motivos: ['El monto no coincide'] }) });
    const r = await leerVoucher({ transferencia_id: ID }, d);
    expect(r).toMatchObject({ veredicto: 'REVISAR', confirmada: false, motivos: ['El monto no coincide'] });
    expect(usuario.map((x) => x.f)).toEqual(['fn_voucher_para_lectura']);

    const d2 = deps({
      rpcUsuario: async (f) => {
        if (f === 'fn_voucher_para_lectura') return { mime: 'image/png', base64: 'QUJD' };
        throw new Error('fallo de la base');
      },
    });
    expect(await leerVoucher({ transferencia_id: ID }, d2)).toMatchObject({ veredicto: 'VERIFICADO', confirmada: false, pago_id: null });
  });

  it('rechaza un id que no es un identificador', async () => {
    await expect(leerVoucher({ transferencia_id: "x'; drop table pagos;--" }, deps())).rejects.toThrow(/no válida/);
    await expect(leerVoucher({}, deps())).rejects.toThrow(/no válida/);
    expect(usuario).toHaveLength(0);
  });
});

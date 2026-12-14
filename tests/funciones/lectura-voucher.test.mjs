// Lógica de la Edge Function verificar-voucher con Gemini y la base de datos simulados.
// Lo que se verifica: lo que devuelve la IA se filtra antes de llegar a la base, el veredicto lo guarda solo el servidor,
// una caída de la IA nunca deja una verificación válida (queda SIN_VERIFICAR) y no se gasta la IA si la base rechaza los datos.
import { beforeEach, describe, expect, it } from 'vitest';
import { ErrorLectura, limpiarLectura, leerConGemini, textoDeRespuesta, verificarVoucher } from '../../supabase/functions/_compartido/lectura-voucher.ts';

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
    if (f === 'fn_preparar_verificacion') return { id: 'v-1', mime: 'image/jpeg' };
    throw new Error('rpc inesperada ' + f);
  },
  rpcServicio: async (f, a) => {
    servicio.push({ f, a });
    if (f === 'fn_resolver_verificacion') return { veredicto: a.p_error ? 'SIN_VERIFICAR' : 'VERIFICADO', motivos: [], datos: a.p_datos };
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

describe('verificar un voucher antes de registrar', () => {
  const ENTRADA = { prestamo_id: ID, monto: 1.24, fecha_operacion: '2026-12-13', referencia: '04318069', voucher_base64: 'QUJD'.repeat(40) };

  it('prepara con la sesión del trabajador, lee con Gemini y resuelve con la llave de servicio', async () => {
    const r = await verificarVoucher(ENTRADA, deps());
    expect(r).toMatchObject({ verificacion_id: 'v-1', veredicto: 'VERIFICADO', motivos: [] });
    expect(usuario.map((x) => x.f)).toEqual(['fn_preparar_verificacion']);
    expect(usuario[0].a).toMatchObject({ p_prestamo: ID, p_monto: 1.24, p_fecha_operacion: '2026-12-13', p_referencia: '04318069' });
    expect(servicio.map((x) => x.f)).toEqual(['fn_resolver_verificacion']);
    expect(servicio[0].a.p_id).toBe('v-1');
    expect(servicio[0].a.p_datos.monto).toBe(1.24);
    expect(usuario.some((x) => x.f === 'fn_resolver_verificacion')).toBe(false); // el trabajador nunca guarda el veredicto
    expect(llamadas).toHaveLength(1);
  });

  it('no llama a Gemini si la base rechaza los datos o el archivo (no se gasta la IA)', async () => {
    const d = deps({ rpcUsuario: async () => { throw new ErrorLectura('Ya existe una transferencia con ese N.° de operación.'); } });
    await expect(verificarVoucher(ENTRADA, d)).rejects.toThrow(/Ya existe/);
    expect(llamadas).toHaveLength(0);
    expect(servicio).toHaveLength(0);
  });

  it('si Gemini falla guarda SIN_VERIFICAR con el motivo: nunca queda verificado', async () => {
    gemini = async () => ({ ok: false, status: 500, json: async () => ({}) });
    const r = await verificarVoucher(ENTRADA, deps());
    expect(r.veredicto).toBe('SIN_VERIFICAR');
    expect(servicio[0].a).toMatchObject({ p_datos: null, p_error: 'error 500 de la IA' });
  });

  it('un REVISAR devuelve los motivos y lo leído para mostrarlo', async () => {
    const d = deps({
      rpcServicio: async () => ({ veredicto: 'REVISAR', motivos: ['El monto no coincide'], datos: { monto: 5 } }),
    });
    expect(await verificarVoucher(ENTRADA, d)).toMatchObject({ veredicto: 'REVISAR', motivos: ['El monto no coincide'], leido: { monto: 5 } });
  });

  it('rechaza entradas que no son válidas sin tocar la base', async () => {
    await expect(verificarVoucher({ ...ENTRADA, prestamo_id: "x'; drop table pagos;--" }, deps())).rejects.toThrow(/no válido/);
    await expect(verificarVoucher({ ...ENTRADA, monto: 'diez' }, deps())).rejects.toThrow(/monto/);
    await expect(verificarVoucher({ ...ENTRADA, voucher_base64: 'corto' }, deps())).rejects.toThrow(/voucher no es válido/);
    await expect(verificarVoucher({ ...ENTRADA, voucher_base64: '<script>'.repeat(30) }, deps())).rejects.toThrow(/voucher no es válido/);
    expect(usuario).toHaveLength(0);
  });
});

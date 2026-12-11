// Lógica de las Edge Functions del cobro con QR de Yape, con Mercado Pago y la base de datos simulados.
// Lo que se verifica: el monto sale de la base de datos, un pago solo se registra si Mercado Pago lo aprobó
// por el monto exacto y para ese cobro, y no se cobra dos veces.
import { beforeEach, describe, expect, it } from 'vitest';
import { estadoCobro, pagarCobro } from '../../supabase/functions/_compartido/cobros.ts';

const TOKEN = 'a'.repeat(64);
const COBRO_ID = '11111111-2222-3333-4444-555555555555';
const SECRETO = 'secreto-de-prueba';
const ENTRADA = { token: TOKEN, celular: '999111222', otp: '123456', email: 'cliente@correo.pe' };

let llamadas, rpcs, mp, publico, trabajador;

/** Mercado Pago simulado: responde según la URL y guarda lo que recibió. */
function mercadoPago() {
  return async (url, opciones = {}) => {
    llamadas.push({ url: String(url), cuerpo: opciones.body ? JSON.parse(opciones.body) : null });
    const respuesta = (cuerpo, status = 200) => ({ ok: status < 400, status, json: async () => cuerpo });
    if (String(url).includes('/platforms/pci/yape')) return mp.token();
    if (String(url).endsWith('/v1/payments') && opciones.method === 'POST') return mp.pago(respuesta);
    const m = String(url).match(/\/v1\/payments\/(.+)$/);
    if (m) return respuesta(mp.pagos[m[1]] ?? { message: 'not found' }, mp.pagos[m[1]] ? 200 : 404);
    throw new Error('URL inesperada ' + url);
  };
}

const deps = () => ({
  fetch: mercadoPago(),
  accessToken: 'TEST-token',
  publicKey: 'TEST-public',
  secreto: SECRETO,
  rpc: async (funcion, args) => {
    rpcs.push({ funcion, args });
    if (funcion === 'fn_cobro_publico') return publico ? [publico] : [];
    if (funcion === 'fn_cobro_obtener') return [trabajador];
    if (funcion === 'fn_cobro_asociar_pago') return null;
    if (funcion === 'fn_cobro_registrar') return 'pago-1';
    throw new Error('rpc inesperada ' + funcion);
  },
});

beforeEach(() => {
  llamadas = [];
  rpcs = [];
  publico = { id: COBRO_ID, numero: 7, monto: '100.50', estado: 'PENDIENTE', mp_payment_id: null };
  trabajador = { id: COBRO_ID, monto: '100.50', estado: 'PENDIENTE', vence_en: '2030-01-01', pago_id: null, mp_payment_id: null };
  mp = {
    pagos: {},
    token: async () => ({ ok: true, status: 200, json: async () => ({ id: 'token-yape' }) }),
    pago: async (r) => r({ id: 99, status: 'approved', status_detail: 'accredited' }, 201),
  };
});

describe('pagarCobro (página del cliente)', () => {
  it('valida el enlace, el celular, el código y el correo antes de llamar a nadie', async () => {
    await expect(pagarCobro({ ...ENTRADA, token: 'corto' }, deps())).rejects.toThrow(/enlace de pago/);
    await expect(pagarCobro({ ...ENTRADA, celular: '12345' }, deps())).rejects.toThrow(/celular/);
    await expect(pagarCobro({ ...ENTRADA, otp: '12' }, deps())).rejects.toThrow(/6 dígitos/);
    await expect(pagarCobro({ ...ENTRADA, email: 'x' }, deps())).rejects.toThrow(/correo/);
    expect(llamadas).toHaveLength(0);
    expect(rpcs).toHaveLength(0);
  });

  it('cobra el monto de la base de datos, aunque el navegador mande otro, para ese cobro', async () => {
    const r = await pagarCobro({ ...ENTRADA, monto: 1 }, deps());
    expect(r.estado).toBe('APROBADO');
    const pago = llamadas.find((l) => l.url.endsWith('/v1/payments')).cuerpo;
    expect(pago).toMatchObject({ transaction_amount: 100.5, payment_method_id: 'yape', external_reference: COBRO_ID, installments: 1 });
    const asociar = rpcs.find((x) => x.funcion === 'fn_cobro_asociar_pago');
    expect(asociar.args).toEqual({ p_token: TOKEN, p_secreto: SECRETO, p_mp_payment_id: '99' });
  });

  it('un cobro vencido, cancelado, pagado o inexistente no se cobra', async () => {
    publico.estado = 'EXPIRADO';
    await expect(pagarCobro(ENTRADA, deps())).rejects.toThrow(/venció/);
    publico.estado = 'REGISTRADO';
    await expect(pagarCobro(ENTRADA, deps())).rejects.toThrow(/ya fue pagado/);
    publico.estado = 'CANCELADO';
    await expect(pagarCobro(ENTRADA, deps())).rejects.toThrow(/cancelado/);
    publico = null;
    await expect(pagarCobro(ENTRADA, deps())).rejects.toThrow(/enlace de pago/);
    expect(llamadas).toHaveLength(0);
  });

  it('no cobra otra vez si el intento anterior fue aprobado o sigue en proceso', async () => {
    publico.mp_payment_id = '50';
    mp.pagos['50'] = { id: 50, status: 'approved' };
    await expect(pagarCobro(ENTRADA, deps())).rejects.toThrow(/ya fue pagado/);
    mp.pagos['50'] = { id: 50, status: 'in_process' };
    await expect(pagarCobro(ENTRADA, deps())).rejects.toThrow(/en proceso/);
    expect(llamadas.some((l) => l.url.includes('/platforms/pci/yape'))).toBe(false);
  });

  it('permite reintentar si el intento anterior fue rechazado', async () => {
    publico.mp_payment_id = '50';
    mp.pagos['50'] = { id: 50, status: 'rejected' };
    expect((await pagarCobro(ENTRADA, deps())).estado).toBe('APROBADO');
  });

  it('informa el rechazo de Yape en español', async () => {
    mp.pago = async (r) => r({ id: 98, status: 'rejected', status_detail: 'cc_rejected_call_for_authorize' }, 201);
    const r = await pagarCobro(ENTRADA, deps());
    expect(r.estado).toBe('RECHAZADO');
    expect(r.mensaje).toMatch(/Yape no autorizó/);
  });

  it('un código de Yape inválido da un mensaje claro y no crea ningún pago', async () => {
    mp.token = async () => ({ ok: false, status: 400, json: async () => ({ message: 'the otp is not valid' }) });
    await expect(pagarCobro(ENTRADA, deps())).rejects.toThrow(/código de Yape/);
    expect(llamadas.some((l) => l.url.endsWith('/v1/payments'))).toBe(false);
  });
});

describe('estadoCobro (pantalla del trabajador)', () => {
  const aprobado = (extra = {}) => ({ id: 99, status: 'approved', transaction_amount: 100.5, external_reference: COBRO_ID, payment_method_id: 'yape', ...extra });

  it('un cobro ya registrado devuelve su pago sin consultar a Mercado Pago', async () => {
    trabajador = { ...trabajador, estado: 'REGISTRADO', pago_id: 'pago-9' };
    expect(await estadoCobro({ cobro: COBRO_ID }, deps())).toEqual({ estado: 'REGISTRADO', pago_id: 'pago-9' });
    expect(llamadas).toHaveLength(0);
  });

  it('con el pago aprobado por el monto exacto y para este cobro, registra el pago con el secreto', async () => {
    trabajador.mp_payment_id = '99';
    mp.pagos['99'] = aprobado();
    expect(await estadoCobro({ cobro: COBRO_ID }, deps())).toEqual({ estado: 'REGISTRADO', pago_id: 'pago-1' });
    expect(rpcs.find((x) => x.funcion === 'fn_cobro_registrar').args).toEqual({
      p_cobro: COBRO_ID, p_secreto: SECRETO, p_mp_payment_id: '99', p_mp_monto: 100.5,
    });
  });

  it('no registra un pago aprobado de otro cobro, de otro monto o de otro medio', async () => {
    trabajador.mp_payment_id = '99';
    for (const extra of [{ external_reference: 'otro' }, { transaction_amount: 100.49 }, { payment_method_id: 'visa' }]) {
      mp.pagos['99'] = aprobado(extra);
      await expect(estadoCobro({ cobro: COBRO_ID }, deps())).rejects.toThrow(/no coincide/);
    }
    expect(rpcs.some((x) => x.funcion === 'fn_cobro_registrar')).toBe(false);
  });

  it('sin pago asociado el cobro sigue pendiente, y vencido figura EXPIRADO', async () => {
    expect(await estadoCobro({ cobro: COBRO_ID }, deps())).toEqual({ estado: 'PENDIENTE' });
    trabajador.estado = 'EXPIRADO';
    expect(await estadoCobro({ cobro: COBRO_ID }, deps())).toEqual({ estado: 'EXPIRADO' });
  });

  it('un intento rechazado o en proceso se informa al trabajador', async () => {
    trabajador.mp_payment_id = '99';
    mp.pagos['99'] = { id: 99, status: 'rejected', status_detail: 'cc_amount_rate_limit_exceeded' };
    const rechazo = await estadoCobro({ cobro: COBRO_ID }, deps());
    expect(rechazo).toMatchObject({ estado: 'PENDIENTE', intento: 'RECHAZADO' });
    expect(rechazo.mensaje).toMatch(/límite/);
    mp.pagos['99'] = { id: 99, status: 'in_process' };
    expect(await estadoCobro({ cobro: COBRO_ID }, deps())).toEqual({ estado: 'PENDIENTE', intento: 'EN_PROCESO' });
  });

  it('rechaza un identificador de cobro mal formado', async () => {
    await expect(estadoCobro({ cobro: "x'; drop table cobros;--" }, deps())).rejects.toThrow(/no válido/);
  });
});

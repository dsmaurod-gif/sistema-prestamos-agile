// Lógica de las Edge Functions del cobro con QR de Yape, con Mercado Pago y la base de datos simulados.
// Lo que se verifica: el monto sale de la base de datos, un pago solo se registra si Mercado Pago lo aprobó
// por el monto exacto y para ese cobro, y no se cobra dos veces.
import { beforeEach, describe, expect, it } from 'vitest';
import { configuracionPago, estadoCobro, pagarCobro, pagarCobroTarjeta, procesarPago } from '../../supabase/functions/_compartido/cobros.ts';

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
    if (funcion === 'fn_cobro_registrar_servidor') return 'pago-1';
    throw new Error('rpc inesperada ' + funcion);
  },
});

beforeEach(() => {
  llamadas = [];
  rpcs = [];
  publico = { id: COBRO_ID, numero: 7, monto: '100.50', estado: 'PENDIENTE', mp_payment_id: null };
  trabajador = { id: COBRO_ID, monto: '100.50', estado: 'PENDIENTE', vence_en: '2030-01-01', pago_id: null, mp_payment_id: null };
  mp = {
    // El pago que el cliente acaba de hacer (id 99), tal como lo devuelve Mercado Pago al consultarlo
    pagos: { 99: { id: 99, status: 'approved', transaction_amount: 100.5, external_reference: COBRO_ID, payment_method_id: 'yape' } },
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

  it('registra el pago apenas Mercado Pago lo aprueba, sin esperar a la pantalla del asesor', async () => {
    const r = await pagarCobro(ENTRADA, deps());
    expect(r.estado).toBe('APROBADO');
    const registro = rpcs.find((x) => x.funcion === 'fn_cobro_registrar_servidor');
    expect(registro.args).toEqual({ p_token: TOKEN, p_secreto: SECRETO, p_mp_payment_id: '99', p_mp_monto: 100.5 });
    // Se confirmó con Mercado Pago (no con la respuesta del navegador) antes de registrar
    expect(llamadas.some((l) => l.url.endsWith('/v1/payments/99'))).toBe(true);
  });

  it('no registra si el pago aprobado no es de este cobro, de este monto o de Yape', async () => {
    for (const extra of [{ external_reference: 'otro' }, { transaction_amount: 100.49 }, { payment_method_id: 'visa' }]) {
      rpcs = [];
      mp.pagos['99'] = { id: 99, status: 'approved', transaction_amount: 100.5, external_reference: COBRO_ID, payment_method_id: 'yape', ...extra };
      expect((await pagarCobro(ENTRADA, deps())).estado).toBe('APROBADO'); // el cliente igual pagó
      expect(rpcs.some((x) => x.funcion === 'fn_cobro_registrar_servidor')).toBe(false);
    }
  });

  it('un pago en proceso o rechazado no se registra', async () => {
    mp.pago = async (r) => r({ id: 99, status: 'in_process' }, 201);
    mp.pagos['99'] = { id: 99, status: 'in_process' };
    expect((await pagarCobro(ENTRADA, deps())).estado).toBe('EN_PROCESO');
    mp.pago = async (r) => r({ id: 98, status: 'rejected', status_detail: 'cc_rejected_call_for_authorize' }, 201);
    expect((await pagarCobro(ENTRADA, deps())).estado).toBe('RECHAZADO');
    expect(rpcs.some((x) => x.funcion === 'fn_cobro_registrar_servidor')).toBe(false);
  });

  it('si el registro falla, el cliente igual ve su pago aprobado y el cobro queda pendiente para el asesor', async () => {
    const d = deps();
    const rpcOriginal = d.rpc;
    d.rpc = async (f, a) => {
      if (f === 'fn_cobro_registrar_servidor') throw new Error('base de datos caída');
      return rpcOriginal(f, a);
    };
    const r = await pagarCobro(ENTRADA, d);
    expect(r.estado).toBe('APROBADO');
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

// ---------- Cobro con tarjeta (medio TRANSFERENCIA) ----------
const TARJETA = { token: 'abcdef0123456789abcdef0123456789', payment_method_id: 'visa', issuer_id: '310', identificacion_tipo: 'DNI', identificacion_numero: '12345678' };
const ENTRADA_TARJETA = { token: TOKEN, tarjeta: TARJETA, email: 'cliente@correo.pe' };

describe('pagarCobroTarjeta (página del cliente)', () => {
  beforeEach(() => {
    publico = { ...publico, medio: 'TRANSFERENCIA' };
    trabajador = { ...trabajador, medio: 'TRANSFERENCIA' };
  });

  it('cobra el monto de la base de datos con el token de la tarjeta, sin pedir celular ni código de Yape', async () => {
    const r = await pagarCobroTarjeta({ ...ENTRADA_TARJETA, monto: 1 }, deps());
    expect(r.estado).toBe('APROBADO');
    const pago = llamadas.find((l) => l.url.endsWith('/v1/payments')).cuerpo;
    expect(pago).toMatchObject({
      transaction_amount: 100.5,
      installments: 1,
      token: TARJETA.token,
      payment_method_id: 'visa',
      issuer_id: 310,
      external_reference: COBRO_ID,
      payer: { email: 'cliente@correo.pe', identification: { type: 'DNI', number: '12345678' } },
    });
    expect(llamadas.some((l) => l.url.includes('/platforms/pci/yape'))).toBe(false);
    expect(rpcs.find((x) => x.funcion === 'fn_cobro_asociar_pago').args).toEqual({ p_token: TOKEN, p_secreto: SECRETO, p_mp_payment_id: '99' });
  });

  it('valida el enlace, el correo y los datos de la tarjeta antes de llamar a nadie', async () => {
    await expect(pagarCobroTarjeta({ ...ENTRADA_TARJETA, token: 'corto' }, deps())).rejects.toThrow(/enlace de pago/);
    await expect(pagarCobroTarjeta({ ...ENTRADA_TARJETA, email: 'x' }, deps())).rejects.toThrow(/correo/);
    await expect(pagarCobroTarjeta({ ...ENTRADA_TARJETA, tarjeta: undefined }, deps())).rejects.toThrow(/datos de la tarjeta/);
    await expect(pagarCobroTarjeta({ ...ENTRADA_TARJETA, tarjeta: { ...TARJETA, token: "x'; --" } }, deps())).rejects.toThrow(/datos de la tarjeta/);
    await expect(pagarCobroTarjeta({ ...ENTRADA_TARJETA, tarjeta: { ...TARJETA, payment_method_id: 'VISA; drop' } }, deps())).rejects.toThrow(/reconoció la tarjeta/);
    await expect(pagarCobroTarjeta({ ...ENTRADA_TARJETA, tarjeta: { ...TARJETA, issuer_id: 'abc' } }, deps())).rejects.toThrow(/emisor/);
    await expect(pagarCobroTarjeta({ ...ENTRADA_TARJETA, tarjeta: { ...TARJETA, identificacion_numero: '1' } }, deps())).rejects.toThrow(/documento/);
    expect(llamadas).toHaveLength(0);
    expect(rpcs).toHaveLength(0);
  });

  it('un cobro de Yape no se paga con tarjeta, ni uno de tarjeta con Yape', async () => {
    publico.medio = 'YAPE';
    await expect(pagarCobroTarjeta(ENTRADA_TARJETA, deps())).rejects.toThrow(/se paga con Yape/);
    publico.medio = 'TRANSFERENCIA';
    await expect(pagarCobro(ENTRADA, deps())).rejects.toThrow(/se paga con tarjeta/);
    expect(llamadas).toHaveLength(0);
  });

  it('un cobro vencido, cancelado o pagado no se cobra', async () => {
    publico.estado = 'EXPIRADO';
    await expect(pagarCobroTarjeta(ENTRADA_TARJETA, deps())).rejects.toThrow(/venció/);
    publico.estado = 'PENDIENTE';
    publico.mp_payment_id = '50';
    mp.pagos['50'] = { id: 50, status: 'approved' };
    await expect(pagarCobroTarjeta(ENTRADA_TARJETA, deps())).rejects.toThrow(/ya fue pagado/);
    mp.pagos['50'] = { id: 50, status: 'in_process' };
    await expect(pagarCobroTarjeta(ENTRADA_TARJETA, deps())).rejects.toThrow(/en proceso/);
    expect(llamadas.some((l) => l.url.endsWith('/v1/payments') && l.cuerpo)).toBe(false);
  });

  it('informa el rechazo del banco en español, sin hablar de Yape', async () => {
    mp.pago = async (r) => r({ id: 98, status: 'rejected', status_detail: 'cc_rejected_insufficient_amount' }, 201);
    const r = await pagarCobroTarjeta(ENTRADA_TARJETA, deps());
    expect(r.estado).toBe('RECHAZADO');
    expect(r.mensaje).toMatch(/fondos/);
    mp.pago = async (r2) => r2({ id: 97, status: 'rejected', status_detail: 'cc_rejected_call_for_authorize' }, 201);
    expect((await pagarCobroTarjeta(ENTRADA_TARJETA, deps())).mensaje).not.toMatch(/Yape/);
  });

  it('si Mercado Pago rechaza la solicitud, no deja ningún pago asociado', async () => {
    mp.pago = async (r) => r({ message: 'Invalid value for transaction_amount', error: 'bad_request' }, 400);
    await expect(pagarCobroTarjeta(ENTRADA_TARJETA, deps())).rejects.toThrow(/Revise los datos de la tarjeta/);
    expect(rpcs.some((x) => x.funcion === 'fn_cobro_asociar_pago')).toBe(false);
  });
});

describe('configuracionPago y procesarPago', () => {
  beforeEach(() => {
    publico = { ...publico, medio: 'TRANSFERENCIA' };
  });

  it('entrega la llave pública y el monto solo para un cobro de tarjeta pendiente', async () => {
    expect(await configuracionPago({ token: TOKEN }, deps())).toEqual({ publicKey: 'TEST-public', monto: 100.5 });
    publico.medio = 'YAPE';
    await expect(configuracionPago({ token: TOKEN }, deps())).rejects.toThrow(/se paga con Yape/);
    publico.medio = 'TRANSFERENCIA';
    publico.estado = 'CANCELADO';
    await expect(configuracionPago({ token: TOKEN }, deps())).rejects.toThrow(/cancelado/);
    await expect(configuracionPago({ token: 'corto' }, deps())).rejects.toThrow(/enlace de pago/);
  });

  it('procesarPago elige la ruta según el cuerpo', async () => {
    expect(await procesarPago({ token: TOKEN, accion: 'configuracion' }, deps())).toMatchObject({ publicKey: 'TEST-public' });
    expect(await procesarPago(ENTRADA_TARJETA, deps())).toMatchObject({ estado: 'APROBADO' });
    publico.medio = 'YAPE';
    expect(await procesarPago(ENTRADA, deps())).toMatchObject({ estado: 'APROBADO' });
  });
});

describe('estadoCobro con un cobro de tarjeta', () => {
  const tarjetaAprobada = (extra = {}) => ({
    id: 99, status: 'approved', transaction_amount: 100.5, external_reference: COBRO_ID, payment_method_id: 'visa', payment_type_id: 'credit_card', ...extra,
  });
  beforeEach(() => {
    trabajador = { ...trabajador, medio: 'TRANSFERENCIA', mp_payment_id: '99' };
  });

  it('registra el pago aprobado con tarjeta de crédito o débito, por el monto exacto', async () => {
    for (const tipo of ['credit_card', 'debit_card']) {
      mp.pagos['99'] = tarjetaAprobada({ payment_type_id: tipo });
      expect(await estadoCobro({ cobro: COBRO_ID }, deps())).toEqual({ estado: 'REGISTRADO', pago_id: 'pago-1' });
    }
  });

  it('no registra un pago de otro tipo, de otro cobro o de otro monto', async () => {
    for (const extra of [{ payment_type_id: 'ticket' }, { payment_method_id: 'yape', payment_type_id: 'bank_transfer' }, { external_reference: 'otro' }, { transaction_amount: 100.49 }]) {
      mp.pagos['99'] = tarjetaAprobada(extra);
      await expect(estadoCobro({ cobro: COBRO_ID }, deps())).rejects.toThrow(/no coincide/);
    }
    expect(rpcs.some((x) => x.funcion === 'fn_cobro_registrar')).toBe(false);
  });

  it('un cobro de Yape no se confirma con un pago de tarjeta', async () => {
    trabajador.medio = 'YAPE';
    mp.pagos['99'] = tarjetaAprobada();
    await expect(estadoCobro({ cobro: COBRO_ID }, deps())).rejects.toThrow(/no coincide/);
  });

  it('el rechazo se informa con el texto de tarjeta', async () => {
    mp.pagos['99'] = { id: 99, status: 'rejected', status_detail: 'cc_rejected_bad_filled_security_code' };
    expect((await estadoCobro({ cobro: COBRO_ID }, deps())).mensaje).toMatch(/datos de la tarjeta/);
  });
});

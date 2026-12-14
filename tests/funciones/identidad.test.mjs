// Consulta de DNI (RENIEC) y RUC (SUNAT) con el proveedor simulado: normaliza los nombres, distingue
// "no existe" de "servicio caído" y nunca llama al proveedor con datos mal formados.
import { describe, expect, it } from 'vitest';
import { consultarDni, consultarRuc, ErrorIdentidad } from '../../supabase/functions/_compartido/identidad.ts';

const proveedor = (status, cuerpo = {}) => {
  const llamadas = [];
  return { llamadas, fetch: async (url, op) => { llamadas.push({ url: String(url), op }); return { ok: status < 400, status, json: async () => cuerpo }; } };
};
const caido = { fetch: async () => { throw new TypeError('red'); } };

describe('consultar DNI', () => {
  it('devuelve nombres y apellidos en mayúsculas y manda el token como Bearer', async () => {
    const p = proveedor(200, { first_name: 'lucía  maría', first_last_name: 'paredes', second_last_name: 'soto' });
    expect(await consultarDni({ dni: '45678912' }, { fetch: p.fetch, token: 'tok' })).toEqual({ existe: true, nombres: 'LUCÍA MARÍA', apellidos: 'PAREDES SOTO' });
    expect(p.llamadas[0].url).toBe('https://api.decolecta.com/v1/reniec/dni?numero=45678912');
    expect(p.llamadas[0].op.headers.Authorization).toBe('Bearer tok');
  });
  it('un DNI que no existe no es un error', async () => {
    for (const s of [400, 404, 422]) expect(await consultarDni({ dni: '45678912' }, { fetch: proveedor(s).fetch, token: 't' })).toEqual({ existe: false });
    expect(await consultarDni({ dni: '45678912' }, { fetch: proveedor(200, {}).fetch, token: 't' })).toEqual({ existe: false });
  });
  it('proveedor caído, error 500 o sin token: servicio no disponible (502)', async () => {
    await expect(consultarDni({ dni: '45678912' }, { ...caido, token: 't' })).rejects.toMatchObject({ estadoHttp: 502, message: /no disponible/ });
    await expect(consultarDni({ dni: '45678912' }, { fetch: proveedor(500).fetch, token: 't' })).rejects.toMatchObject({ estadoHttp: 502 });
    await expect(consultarDni({ dni: '45678912' }, { fetch: proveedor(200).fetch, token: undefined })).rejects.toMatchObject({ estadoHttp: 502 });
  });
  it('no llama al proveedor si el DNI no tiene 8 dígitos', async () => {
    const p = proveedor(200);
    for (const dni of ['1234567', '123456789', 'abcdefgh', undefined, 12345678]) {
      await expect(consultarDni({ dni }, { fetch: p.fetch, token: 't' })).rejects.toBeInstanceOf(ErrorIdentidad);
    }
    expect(p.llamadas).toHaveLength(0);
  });
});

describe('consultar RUC', () => {
  it('devuelve razón social, estado y condición', async () => {
    const p = proveedor(200, { razon_social: ' EMPRESA  SAC ', estado: 'ACTIVO', condicion: 'HABIDO' });
    expect(await consultarRuc({ ruc: '20601030013' }, { fetch: p.fetch, token: 't' })).toEqual({ existe: true, ruc: '20601030013', razon_social: 'EMPRESA SAC', estado: 'ACTIVO', condicion: 'HABIDO' });
    expect(p.llamadas[0].url).toBe('https://api.decolecta.com/v1/sunat/ruc?numero=20601030013');
  });
  it('RUC inexistente, mal formado o servicio caído', async () => {
    expect(await consultarRuc({ ruc: '20601030013' }, { fetch: proveedor(422).fetch, token: 't' })).toEqual({ existe: false });
    await expect(consultarRuc({ ruc: '123' }, { fetch: proveedor(200).fetch, token: 't' })).rejects.toBeInstanceOf(ErrorIdentidad);
    await expect(consultarRuc({ ruc: '20601030013' }, { ...caido, token: 't' })).rejects.toMatchObject({ estadoHttp: 502 });
  });
});

// Permisos reales a través de PostgREST: la llave pública va dentro del JavaScript del sitio,
// así que nadie sin sesión debe leer ni escribir, y con sesión solo se escribe por las funciones.
import { beforeAll, describe, expect, it } from 'vitest';
import { rest, rpc, sesion } from './cliente.mjs';

let trabajador, admin, asesor;
beforeAll(async () => {
  trabajador = await sesion('trabajador.trujillo@prestamos.demo');
  admin = await sesion('admin@prestamos.demo');
  asesor = await sesion('asesor@prestamos.demo');
});

describe('sin sesión (solo la llave pública)', () => {
  it.each(['clientes', 'prestamos', 'cuotas', 'pagos', 'trabajadores', 'parametros', 'sedes'])(
    'no puede leer la tabla %s',
    async (tabla) => {
      const r = await rest(null, `${tabla}?select=*&limit=1`);
      expect(r.status).toBe(401);
    },
  );

  it('no puede modificar cuotas ni parámetros', async () => {
    expect((await rest(null, 'cuotas?numero=eq.1', { method: 'PATCH', body: { estado: 'PAGADA' } })).status).toBe(401);
    expect((await rest(null, 'parametros?clave=eq.tea', { method: 'PATCH', body: { valor: '0.01' } })).status).toBe(401);
  });

  it.each(['fn_registrar_pago', 'fn_aprobar_prestamo', 'fn_registrar_cliente', 'fn_actualizar_estados'])(
    'no puede ejecutar %s',
    async (funcion) => {
      const r = await rpc(null, funcion, {});
      expect([401, 404]).toContain(r.status);
    },
  );
});

describe('con sesión de trabajador', () => {
  it('puede leer los datos que muestra la aplicación', async () => {
    const r = await rest(trabajador, 'prestamos?select=id,clientes(dni),cuotas(numero)&limit=1');
    expect(r.status).toBe(200);
  });

  it('puede usar las funciones de lectura que llaman a otras funciones internas', async () => {
    expect((await rpc(trabajador, 'fn_fecha_hoy')).status).toBe(200);
    const { datos: [p] } = await rest(trabajador, 'prestamos?select=id&limit=1');
    const r = await rpc(trabajador, 'fn_cuotas_prestamo', { p_prestamo: p.id });
    expect(r.status).toBe(200);
    expect(r.datos.length).toBeGreaterThan(0);
  });

  it('no puede escribir directamente en las tablas', async () => {
    for (const [tabla, cambio] of [
      ['cuotas?numero=eq.1', { estado: 'PAGADA' }],
      ['prestamos?estado=eq.VIGENTE', { estado: 'CANCELADO' }],
      ['parametros?clave=eq.tea', { valor: '0.01' }],
      ['clientes?estado=eq.MOROSO', { estado: 'AL_DIA' }],
    ]) {
      const r = await rest(trabajador, tabla, { method: 'PATCH', body: cambio });
      expect(r.status, tabla).toBe(403);
    }
    expect((await rest(trabajador, 'pagos', { method: 'POST', body: {} })).status).toBe(403);
  });

  it('el pago queda a nombre del trabajador de la sesión (no se puede suplantar)', async () => {
    const { datos: [p] } = await rest(trabajador, 'prestamos?select=id&estado=eq.VIGENTE&limit=1');
    const r = await rpc(trabajador, 'fn_registrar_pago', { p_prestamo: p.id, p_monto: 1, p_medio: 'EFECTIVO' });
    expect(r.status).toBe(200);
    const c = await rpc(trabajador, 'fn_comprobante', { p_pago: r.datos });
    expect(c.datos.trabajador).toBe('Trabajador Trujillo');
    expect(c.datos.sede).toBe('Sede Trujillo');
  });

  it('solo un ADMIN puede cambiar la fecha simulada', async () => {
    expect((await rpc(trabajador, 'fn_fijar_fecha_referencia', { p_fecha: '2030-01-01' })).status).toBe(400);
    expect((await rpc(admin, 'fn_fijar_fecha_referencia', { p_fecha: '' })).status).toBe(200);
  });
});

describe('cartera de /inicio por sede', () => {
  it('un trabajador no puede pedir la cartera de otras sedes', async () => {
    expect((await rpc(trabajador, 'fn_cartera_inicio', {})).status).toBe(200);
    expect((await rpc(trabajador, 'fn_cartera_inicio', { p_todas: true })).status).toBe(400);
  });

  it('el asesor ve la cartera de todas las sedes', async () => {
    const propia = await rpc(asesor, 'fn_cartera_inicio', {});
    const todas = await rpc(asesor, 'fn_cartera_inicio', { p_todas: true });
    expect(todas.status).toBe(200);
    expect(new Set(todas.datos.map((f) => f.sede)).size).toBeGreaterThan(1);
    expect(todas.datos.length).toBeGreaterThan(propia.datos.length);
  });
});

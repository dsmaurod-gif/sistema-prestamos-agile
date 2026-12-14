// Registro de clientes con DNI verificado en RENIEC y RUC (SUNAT): validaciones, bloqueo de nombres y migración 26.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { crearBase, sesion, uno, valor } from './bd.mjs';

let db;
beforeEach(async () => {
  db = await crearBase({ fecha: '2026-06-17' });
  await sesion(db);
});
const registrar = (dni, extra = '') =>
  valor(db, `select fn_registrar_cliente('${dni}','Lucía','Paredes Soto','987654321',null,'2035-12-31'${extra})`);

describe('registro con verificación y RUC', () => {
  it('sin los parámetros nuevos funciona como antes: no verificado y sin RUC', async () => {
    const id = await registrar('45678912');
    expect(await uno(db, `select nombre_verificado, ruc, razon_social from clientes where id = $1`, [id])).toEqual({ nombre_verificado: false, ruc: null, razon_social: null });
  });

  it('guarda la verificación de RENIEC y el RUC con su razón social en mayúsculas', async () => {
    const id = await registrar('45678913', `, true, '20601030013', 'Empresa  Demo sac'`);
    expect(await uno(db, `select nombre_verificado, ruc, razon_social from clientes where id = $1`, [id])).toEqual({ nombre_verificado: true, ruc: '20601030013', razon_social: 'EMPRESA DEMO SAC' });
  });

  it('valida el RUC: 11 dígitos, empieza con 10 o 20, y exige razón social (y al revés)', async () => {
    await expect(registrar('45678914', `, false, '1234', 'X'`)).rejects.toThrow(/11 dígitos/);
    await expect(registrar('45678914', `, false, '30601030013', 'X'`)).rejects.toThrow(/empezar con 10/);
    await expect(registrar('45678914', `, false, '20601030013', null`)).rejects.toThrow(/razón social/);
    await expect(registrar('45678914', `, false, null, 'Solo razon'`)).rejects.toThrow(/junto con el RUC/);
  });

  it('un cliente verificado no puede cambiar de nombre ni de DNI; uno no verificado sí', async () => {
    const ver = await registrar('45678915', `, true`);
    const man = await registrar('45678916', `, false`);
    await expect(db.query(`update clientes set nombres = 'OTRO' where id = $1`, [ver])).rejects.toThrow(/verificado no pueden modificarse/);
    await expect(db.query(`update clientes set dni = '11111111' where id = $1`, [ver])).rejects.toThrow(/verificado/);
    await db.query(`update clientes set nombres = 'OTRO' where id = $1`, [man]);
    // El estado de mora sí se actualiza en un cliente verificado
    await db.query(`update clientes set estado = 'MOROSO' where id = $1`, [ver]);
  });
});

describe('migración del script 26 sobre una base sin RUC', () => {
  it('agrega las columnas, conserva los clientes y es repetible', async () => {
    const antes = await registrar('45678917');
    await db.exec(`
      drop trigger trg_cliente_inmutable on clientes; drop function tg_cliente_inmutable();
      drop function fn_registrar_cliente(text,text,text,text,text,date,boolean,text,text);
      drop index ix_clientes_ruc;
      alter table clientes drop column nombre_verificado, drop column ruc, drop column razon_social;
      create function fn_registrar_cliente(p_dni text, p_nombres text, p_apellidos text, p_telefono text, p_direccion text, p_dni_caducidad date)
        returns uuid language sql as $$ select null::uuid $$;`);
    const sql = readFileSync(join(import.meta.dirname, '..', '..', 'sql', '26_dni_ruc.sql'), 'utf8');
    await db.exec(sql);
    await db.exec(sql);
    expect(await uno(db, `select nombre_verificado, ruc from clientes where id = $1`, [antes])).toEqual({ nombre_verificado: false, ruc: null });
    const id = await registrar('45678918', `, true, '10456789123', 'Persona Natural'`);
    expect(await valor(db, `select ruc from clientes where id = $1`, [id])).toBe('10456789123');
    await expect(db.query(`update clientes set apellidos = 'X' where id = $1`, [id])).rejects.toThrow(/verificado/);
    expect(Number(await valor(db, `select count(*) from pg_proc where proname = 'fn_registrar_cliente'`))).toBe(1);
  });
});

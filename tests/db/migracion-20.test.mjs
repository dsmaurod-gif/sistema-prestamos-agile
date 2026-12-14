// Migración en la nube: la base ya tiene los scripts 18 y 19 (con transferencias pendientes y rechazadas del diseño anterior)
// y se aplica encima el 20. Verifica que no falle, que limpie lo pendiente y que el flujo nuevo funcione sobre esos datos.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, nuevoCliente, SCRIPTS, sesion, valor } from './bd.mjs';

const jpg = (r = 'a') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1500, r), Buffer.from([0xff, 0xd9])]).toString('base64');

describe('migración del script 20 sobre una base con 18 y 19', () => {
  it('borra lo pendiente y rechazado, quita lo obsoleto y permite el flujo nuevo; es repetible', async () => {
    const db = await crearBase({ scripts: [...SCRIPTS, '16_pago_con_voucher.sql', '18_transferencias.sql', '19_lectura_ia_voucher.sql'], fecha: '2026-01-01' });
    const prestamo = await aprobar(db, await nuevoCliente(db), 1000, 2);
    await fijarFecha(db, '2026-02-01');
    await sesion(db);
    const reg = (ref, r) => valor(db, `select fn_registrar_transferencia($1,100,'2026-01-31',$2,'APP_BANCO',$3)`, [prestamo, ref, jpg(r)]);
    const pendiente = await reg('48291736', 'a');
    const rechazada = await reg('48291737', 'b');
    await sesion(db, 'Trujillo', 'ASESOR_GENERAL');
    await db.query(`select fn_rechazar_transferencia($1, 'datos incorrectos')`, [rechazada]);
    expect(Number(await valor(db, `select count(*) from transferencias`))).toBe(2);
    expect(pendiente).toBeTruthy();

    const sql20 = readFileSync(join(import.meta.dirname, '..', '..', 'sql', '20_transferencia_directa.sql'), 'utf8');
    await db.exec(sql20);
    await db.exec(sql20); // se puede volver a ejecutar

    expect(Number(await valor(db, `select count(*) from transferencias`))).toBe(0);
    expect(Number(await valor(db, `select count(*) from parametros where clave in ('ia_confirmacion_automatica','ia_monto_max_auto')`))).toBe(0);
    await sesion(db);
    const pago = await valor(db, `select fn_registrar_pago_transferencia($1,100,'2026-01-31','48291736','APP_BANCO',$2)`, [prestamo, jpg('a')]);
    expect(pago).toBeTruthy();
    await expect(valor(db, `select fn_registrar_pago($1,50,'TRANSFERENCIA')`, [prestamo])).rejects.toThrow(/se registran con su voucher/);
  });
});

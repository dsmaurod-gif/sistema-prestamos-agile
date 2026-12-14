// sql/27: el N.° de operación de una transferencia nueva admite solo números, de 6 a 12 dígitos.
import { describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, nuevoCliente, SCRIPTS, sesion, valor } from './bd.mjs';

const voucher = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1500, 'a'), Buffer.from([0xff, 0xd9])]).toString('base64');

describe('N.° de operación de la transferencia', () => {
  it('rechaza letras, guiones y largos fuera de 6 a 12, y acepta los extremos', async () => {
    const db = await crearBase({
      scripts: [...SCRIPTS, '16_pago_con_voucher.sql', '18_transferencias.sql', '19_lectura_ia_voucher.sql', '20_transferencia_directa.sql', '27_operacion_solo_digitos.sql'],
      fecha: '2026-01-01',
    });
    const prestamo = await aprobar(db, await nuevoCliente(db), 1000, 2);
    await fijarFecha(db, '2026-02-01');
    await sesion(db);
    const registrar = (referencia) =>
      valor(db, `select fn_registrar_pago_transferencia($1, 10, '2026-01-31', $2, 'APP_BANCO', $3)`, [prestamo, referencia, voucher]);

    for (const mala of ['abcdefgh', 'AB123456', '123-4567', '12345', '1234567890123']) {
      await expect(registrar(mala)).rejects.toThrow('solo números, de 6 a 12 dígitos');
    }
    expect(await registrar('123456')).toBeTruthy();
    expect(await valor(db, `select count(*)::int from pagos`)).toBe(1);
  });
});

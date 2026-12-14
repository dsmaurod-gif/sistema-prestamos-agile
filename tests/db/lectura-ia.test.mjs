// Lectura del voucher con IA (sql/19_lectura_ia_voucher.sql): la base compara lo leído con lo registrado y emite el
// veredicto; la confirmación automática solo actúa sobre un VERIFICADO, dentro del tope y con el parámetro encendido.
// Préstamo base: S/ 1,000 a 2 meses desembolsado el 01/01/2026 -> cuota 1 vence el 31/01. Hoy simulado: 01/02.
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, nuevoCliente, SCRIPTS, sesion, uno, valor } from './bd.mjs';

const jpg = (relleno = 'a') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1500, relleno), Buffer.from([0xff, 0xd9])]).toString('base64');
const pdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1500, 32), Buffer.from('\n%%EOF\n')]).toString('base64');

let db, prestamo, cuota1;
beforeEach(async () => {
  db = await crearBase({ scripts: [...SCRIPTS, '16_pago_con_voucher.sql', '18_transferencias.sql', '19_lectura_ia_voucher.sql'], fecha: '2026-01-01' });
  const cliente = await nuevoCliente(db);
  prestamo = await aprobar(db, cliente, 1000, 2);
  [cuota1] = (await db.query(`select * from cuotas where prestamo_id = $1 order by numero`, [prestamo])).rows;
  await fijarFecha(db, '2026-02-01');
  await sesion(db);
  await param('ia_destinatarios', 'Diego Mauricio Rodriguez;Prestamos Castillo');
});

const param = (clave, v) => db.query(`update parametros set valor = $2 where clave = $1`, [clave, v]);
const registrar = (o = {}) =>
  valor(db, `select fn_registrar_transferencia($1,$2,$3,$4,$5,$6)`, [
    prestamo, o.monto ?? cuota1.cuota, '2026-01-31', o.ref ?? '04318069', 'APP_BANCO', o.archivo ?? jpg(),
  ]);
const fila = (id) => uno(db, `select * from transferencias where id = $1`, [id]);
const lectura = (o = {}) => ({
  es_comprobante: true, tipo: 'yape', banco: null, monto: Number(cuota1.cuota), moneda: 'S/', fecha: '2026-01-31', hora: null,
  numero_operacion: '04318069', destinatario: 'Diego Mauricio R*', remitente: null, senales_edicion: [], confianza: 0.95, ...o,
});
const guardar = (id, datos, error = null) =>
  valor(db, `select fn_guardar_lectura_ia($1, $2::jsonb, $3)`, [id, datos === null ? null : JSON.stringify(datos), error]);

describe('qué se entrega a la lectura', () => {
  it('con la lectura apagada no se entrega nada', async () => {
    const id = await registrar();
    expect(await valor(db, `select fn_voucher_para_lectura($1)`, [id])).toBeNull();
  });

  it('encendida entrega el archivo; un PDF o una transferencia ya leída no', async () => {
    await param('lectura_ia_voucher', 'on');
    const id = await registrar();
    const archivo = await valor(db, `select fn_voucher_para_lectura($1)`, [id]);
    expect(archivo.mime).toBe('image/jpeg');
    expect(archivo.base64.length).toBeGreaterThan(100);
    expect(await valor(db, `select fn_voucher_para_lectura($1)`, [await registrar({ ref: 'PDF-0001', archivo: pdf(), monto: 100 })])).toBeNull();
    await guardar(id, lectura());
    expect(await valor(db, `select fn_voucher_para_lectura($1)`, [id])).toBeNull();
  });
});

describe('veredicto', () => {
  it('VERIFICADO cuando monto, fecha, operación y destinatario coinciden', async () => {
    const id = await registrar();
    const r = await guardar(id, lectura());
    expect(r.veredicto).toBe('VERIFICADO');
    expect(r.motivos).toEqual([]);
    const t = await fila(id);
    expect(t.estado).toBe('PENDIENTE'); // verificar no confirma: eso lo decide el parámetro automático
    expect(t.ia_datos.numero_operacion).toBe('04318069');
  });

  it('tolera el nombre recortado de Yape, una letra mal leída al final y los ceros a la izquierda', async () => {
    const id = await registrar({ ref: '4318069' });
    expect((await guardar(id, lectura({ destinatario: 'Diego Mauricio Rod*', numero_operacion: '04318069' }))).veredicto).toBe('VERIFICADO');
    const id2 = await registrar({ ref: '999-8877', archivo: jpg('b') });
    expect((await guardar(id2, lectura({ numero_operacion: '9998877', destinatario: 'Diegp Mauricio R*' }))).veredicto).toBe('VERIFICADO');
  });

  it('REVISAR con el motivo cuando algo no coincide', async () => {
    const casos = [
      [{ monto: 50 }, /monto del voucher/],
      [{ monto: null }, /No se leyó el monto/],
      [{ fecha: '2026-01-30' }, /fecha del voucher/],
      [{ fecha: null }, /No se leyó la fecha/],
      [{ numero_operacion: '11112222' }, /N\.° de operación del voucher/],
      [{ numero_operacion: null }, /No se leyó el número/],
      [{ destinatario: 'Pedro Gomez' }, /no es una cuenta de la empresa/],
      [{ destinatario: null }, /no es una cuenta de la empresa/],
      [{ es_comprobante: false }, /no parece un comprobante/],
      [{ senales_edicion: ['fuente distinta en el monto'] }, /señales de edición/],
      [{ confianza: 0.5 }, /Confianza de la lectura baja/],
    ];
    let n = 0;
    for (const [cambio, motivo] of casos) {
      const id = await registrar({ ref: `OP-${1000 + n}`, archivo: jpg(String.fromCharCode(98 + n)) });
      n += 1;
      const r = await guardar(id, lectura({ numero_operacion: `OP-${1000 + n - 1}`, ...cambio }));
      expect(r.veredicto, JSON.stringify(cambio)).toBe('REVISAR');
      expect(r.motivos.join(' | '), JSON.stringify(cambio)).toMatch(motivo);
    }
  });

  it('sin cuentas de la empresa configuradas nunca queda VERIFICADO', async () => {
    await param('ia_destinatarios', '');
    const r = await guardar(await registrar(), lectura());
    expect(r.veredicto).toBe('REVISAR');
    expect(r.motivos.join(' ')).toMatch(/No hay cuentas de la empresa configuradas/);
  });

  it('SIN_VERIFICAR si la IA falló; el veredicto no se pisa al guardar dos veces', async () => {
    const id = await registrar();
    const r = await guardar(id, null, 'la IA no respondió a tiempo');
    expect(r.veredicto).toBe('SIN_VERIFICAR');
    expect(r.motivos[0]).toMatch(/la IA no respondió/);
    expect((await guardar(id, lectura())).veredicto).toBe('SIN_VERIFICAR');
  });

  it('el destinatario se compara por las 2 primeras letras de cada palabra', async () => {
    const q = (a, b) => valor(db, `select fn_destinatario_coincide($1, $2)`, [a, b]);
    expect(await q('Yair Vas*', 'Yair Vauquez')).toBe(true);
    expect(await q('YAIR   VAU*', 'yair vau')).toBe(true);
    expect(await q('Pedro Gómez', 'Pedro Gomez Ruiz')).toBe(true);
    expect(await q('Pedro Gomez Ruiz Lopez', 'Pedro Gomez')).toBe(false);
    expect(await q('Maria Diaz', 'Diego Rodriguez;Prestamos Castillo')).toBe(false);
    expect(await q('Prestamos Castillo', 'Diego Rodriguez;Prestamos Castillo')).toBe(true);
    expect(await q('', 'Diego')).toBe(false);
    expect(await q('Diego', '')).toBeNull();
  });
});

describe('confirmación automática', () => {
  const verificada = async (o) => {
    const id = await registrar(o);
    await guardar(id, lectura({ numero_operacion: o?.ref ?? '04318069' }));
    return id;
  };

  it('apagada (por defecto) no confirma aunque esté VERIFICADA', async () => {
    const id = await verificada();
    expect(await valor(db, `select fn_confirmar_automatica($1)`, [id])).toBeNull();
    expect((await fila(id)).estado).toBe('PENDIENTE');
  });

  it('encendida confirma una VERIFICADA: pago registrado con la fecha del voucher y marcada como automática', async () => {
    await param('ia_confirmacion_automatica', 'on');
    await param('ia_monto_max_auto', '5000');
    const id = await verificada();
    const pago = await valor(db, `select fn_confirmar_automatica($1)`, [id]);
    expect(pago).not.toBeNull();
    const t = await fila(id);
    expect(t.estado).toBe('REALIZADO');
    expect(t.confirmada_auto).toBe(true);
    expect(t.pago_id).toBe(pago);
    const p = await uno(db, `select medio, fecha, referencia, mora from pagos where id = $1`, [pago]);
    expect(p.medio).toBe('TRANSFERENCIA');
    expect(p.referencia).toBe('04318069');
    expect(Number(p.mora)).toBe(0);
    const c = await valor(db, `select fn_comprobante($1)`, [pago]);
    expect(c.transferencia).toMatchObject({ verificado_ia: true, automatica: true, estado: 'REALIZADO' });
  });

  it('no confirma una REVISAR, una SIN_VERIFICAR, una sin lectura ni una que pase el tope', async () => {
    await param('ia_confirmacion_automatica', 'on');
    const revisar = await registrar({ ref: 'OP-2001', archivo: jpg('c') });
    await guardar(revisar, lectura({ monto: 1, numero_operacion: 'OP-2001' }));
    const sin = await registrar({ ref: 'OP-2002', archivo: jpg('d') });
    await guardar(sin, null, 'error');
    const nada = await registrar({ ref: 'OP-2003', archivo: jpg('e') });
    for (const id of [revisar, sin, nada]) {
      expect(await valor(db, `select fn_confirmar_automatica($1)`, [id])).toBeNull();
      expect((await fila(id)).estado).toBe('PENDIENTE');
    }
    await param('ia_monto_max_auto', '10');
    const grande = await verificada({ ref: 'OP-2004', archivo: jpg('f') });
    expect(await valor(db, `select fn_confirmar_automatica($1)`, [grande])).toBeNull();
  });

  it('no se puede confirmar dos veces ni una transferencia de otra sede', async () => {
    await param('ia_confirmacion_automatica', 'on');
    await param('ia_monto_max_auto', '5000');
    const id = await verificada();
    await valor(db, `select fn_confirmar_automatica($1)`, [id]);
    expect(await valor(db, `select fn_confirmar_automatica($1)`, [id])).toBeNull();
    const otra = await registrar({ ref: 'OP-3001', archivo: jpg('g'), monto: 100 });
    await guardar(otra, lectura({ numero_operacion: 'OP-3001', monto: 100 }));
    await sesion(db, 'Chimbote');
    await expect(valor(db, `select fn_confirmar_automatica($1)`, [otra])).rejects.toThrow(/otra sede/);
  });

  it('la lista muestra el veredicto y sus motivos', async () => {
    const id = await registrar();
    await guardar(id, lectura({ monto: 5 }));
    const fila1 = (await db.query(`select * from fn_listar_transferencias('PENDIENTE', null)`)).rows.find((x) => x.id === id);
    expect(fila1.ia_veredicto).toBe('REVISAR');
    expect(fila1.ia_motivos[0]).toMatch(/monto/);
  });
});

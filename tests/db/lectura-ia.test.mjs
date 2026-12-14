// Verificación del voucher con IA ANTES de registrar (sql/19_lectura_ia_voucher.sql): la base compara lo que leyó la IA con
// lo que ingresó el trabajador y, con la IA activa, EXIGE una verificación VERIFICADA, reciente, sin usar y con los mismos
// datos y el mismo archivo para poder registrar. La confirmación automática solo actúa sobre una transferencia verificada.
// Préstamo base: S/ 1,000 a 2 meses desembolsado el 01/01/2026 -> cuota 1 vence el 31/01. Hoy simulado: 01/02.
import { beforeEach, describe, expect, it } from 'vitest';
import { aprobar, crearBase, fijarFecha, nuevoCliente, SCRIPTS, sesion, uno, valor } from './bd.mjs';

const jpg = (relleno = 'a') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1500, relleno), Buffer.from([0xff, 0xd9])]).toString('base64');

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
const activar = () => param('lectura_ia_voucher', 'on');
const datos = (o = {}) => ({ monto: Number(cuota1.cuota), fecha: '2026-01-31', ref: '04318069', archivo: jpg(), ...o });
const lectura = (o = {}) => ({
  es_comprobante: true, tipo: 'yape', banco: null, monto: Number(cuota1.cuota), moneda: 'S/', fecha: '2026-01-31', hora: null,
  numero_operacion: '04318069', destinatario: 'Diego Mauricio R*', remitente: null, senales_edicion: [], confianza: 0.95, ...o,
});
const preparar = (o) => {
  const d = datos(o);
  return valor(db, `select fn_preparar_verificacion($1,$2,$3,$4,$5)`, [prestamo, d.monto, d.fecha, d.ref, d.archivo]);
};
const resolver = (id, l, error = null) =>
  valor(db, `select fn_resolver_verificacion($1, $2::jsonb, $3)`, [id, l === null ? null : JSON.stringify(l), error]);
/** Verifica como lo hace la Edge Function: prepara con la sesión del trabajador y resuelve con el servidor. */
const verificar = async (o, l = lectura({ numero_operacion: datos(o).ref, monto: datos(o).monto })) => {
  const { id } = await preparar(o);
  return { id, ...(await resolver(id, l)) };
};
const registrar = (o) => {
  const d = datos(o);
  return valor(db, `select fn_registrar_transferencia($1,$2,$3,$4,$5,$6)`, [prestamo, d.monto, d.fecha, d.ref, 'APP_BANCO', d.archivo]);
};
const fila = (id) => uno(db, `select * from transferencias where id = $1`, [id]);

describe('con la IA apagada todo sigue como antes', () => {
  it('se registra sin verificar y no se puede pedir una verificación', async () => {
    expect((await valor(db, `select fn_config_lectura_ia()`)).activa).toBe(false);
    await expect(preparar()).rejects.toThrow(/no está activa/);
    const t = await fila(await registrar());
    expect(t.estado).toBe('PENDIENTE');
    expect(t.ia_veredicto).toBeNull();
  });
});

describe('el registro exige la verificación (IA activa)', () => {
  beforeEach(activar);

  it('sin verificar no se puede registrar', async () => {
    await expect(registrar()).rejects.toThrow(/Verifique el voucher antes de registrar/);
    expect(Number(await valor(db, `select count(*) from transferencias`))).toBe(0);
  });

  it('con una verificación VERIFICADA se registra, queda marcada y la verificación se consume', async () => {
    const v = await verificar();
    expect(v.veredicto).toBe('VERIFICADO');
    const id = await registrar();
    const t = await fila(id);
    expect(t.estado).toBe('PENDIENTE'); // verificar no confirma: eso lo decide el parámetro automático
    expect(t.ia_veredicto).toBe('VERIFICADO');
    expect(t.ia_datos.numero_operacion).toBe('04318069');
    expect(await valor(db, `select usada from voucher_verificaciones where id = $1`, [v.id])).toBe(true);
    // la misma verificación no sirve para un segundo registro (aunque se rechace el primero)
    await db.query(`update transferencias set estado = 'RECHAZADO', motivo_rechazo = 'prueba de rechazo' where id = $1`, [id]);
    await expect(registrar()).rejects.toThrow(/Verifique el voucher antes de registrar/);
  });

  it('una verificación REVISAR o SIN_VERIFICAR no habilita el registro', async () => {
    await verificar(undefined, lectura({ monto: 5 }));
    await expect(registrar()).rejects.toThrow(/Verifique el voucher antes de registrar/);
    const { id } = await preparar({ ref: 'OP-9001', archivo: jpg('b') });
    expect((await resolver(id, null, 'la IA no respondió a tiempo')).veredicto).toBe('SIN_VERIFICAR');
    await expect(registrar({ ref: 'OP-9001', archivo: jpg('b') })).rejects.toThrow(/Verifique el voucher antes de registrar/);
    const sinResolver = await preparar({ ref: 'OP-9002', archivo: jpg('c') });
    expect(sinResolver.id).toBeTruthy();
    await expect(registrar({ ref: 'OP-9002', archivo: jpg('c') })).rejects.toThrow(/Verifique el voucher antes de registrar/);
  });

  it('cambiar el monto, la fecha, el N.° de operación o el archivo obliga a verificar de nuevo', async () => {
    await verificar();
    await expect(registrar({ monto: 100 })).rejects.toThrow(/Verifique el voucher antes de registrar/);
    await expect(registrar({ fecha: '2026-01-30' })).rejects.toThrow(/Verifique el voucher antes de registrar/);
    await expect(registrar({ ref: '04318070' })).rejects.toThrow(/Verifique el voucher antes de registrar/);
    await expect(registrar({ archivo: jpg('z') })).rejects.toThrow(/Verifique el voucher antes de registrar/);
    expect(await registrar()).toBeTruthy(); // con exactamente lo verificado, sí
  });

  it('la verificación vence a los 30 minutos y es de quien la pidió', async () => {
    const v = await verificar();
    await db.query(`update voucher_verificaciones set creado_en = now() - interval '31 minutes' where id = $1`, [v.id]);
    await expect(registrar()).rejects.toThrow(/Verifique el voucher antes de registrar/);

    const v2 = await verificar({ ref: 'OP-9100', archivo: jpg('d') });
    expect(v2.veredicto).toBe('VERIFICADO');
    await sesion(db, 'Trujillo', 'ASESOR');
    await expect(registrar({ ref: 'OP-9100', archivo: jpg('d') })).rejects.toThrow(/Verifique el voucher antes de registrar/);
  });

  it('la verificación aplica las mismas reglas que el registro (no se verifica lo que no se podría registrar)', async () => {
    await expect(preparar({ fecha: '2026-02-02' })).rejects.toThrow(/futura/);
    await expect(preparar({ monto: 100000 })).rejects.toThrow(/supera el total pendiente/);
    await expect(preparar({ archivo: Buffer.alloc(2000, 65).toString('base64') })).rejects.toThrow(/JPG o PNG, o un PDF/);
    await expect(preparar({ ref: 'op 12345' })).rejects.toThrow(/letras, números y guiones/);
    await verificar();
    await registrar();
    await expect(preparar({ archivo: jpg('e') })).rejects.toThrow(/N\.° de operación/);
  });

  it('limita las verificaciones por hora para controlar el gasto', async () => {
    await param('ia_verificaciones_hora', '2');
    await preparar({ ref: 'OP-9201', archivo: jpg('f') });
    await preparar({ ref: 'OP-9202', archivo: jpg('g') });
    await expect(preparar({ ref: 'OP-9203', archivo: jpg('h') })).rejects.toThrow(/máximo de 2 verificaciones por hora/);
  });

  it('la configuración le dice a la pantalla si la IA está activa', async () => {
    expect(await valor(db, `select fn_config_lectura_ia()`)).toMatchObject({ activa: true, automatica: false });
  });
});

describe('veredicto', () => {
  beforeEach(activar);

  it('VERIFICADO cuando monto, fecha, operación y destinatario coinciden', async () => {
    const r = await verificar();
    expect(r.veredicto).toBe('VERIFICADO');
    expect(r.motivos).toEqual([]);
    expect(r.datos.numero_operacion).toBe('04318069');
  });

  it('tolera el nombre recortado de Yape, una letra mal leída al final y los ceros a la izquierda', async () => {
    expect((await verificar({ ref: '4318069' }, lectura({ destinatario: 'Diego Mauricio Rod*', numero_operacion: '04318069' }))).veredicto).toBe('VERIFICADO');
    expect((await verificar({ ref: '999-8877', archivo: jpg('b') }, lectura({ numero_operacion: '9998877', destinatario: 'Diegp Mauricio R*' }))).veredicto).toBe('VERIFICADO');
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
      const ref = `OP-${1000 + n}`;
      const archivo = jpg(String.fromCharCode(98 + n));
      n += 1;
      const r = await verificar({ ref, archivo }, lectura({ numero_operacion: ref, ...cambio }));
      expect(r.veredicto, JSON.stringify(cambio)).toBe('REVISAR');
      expect(r.motivos.join(' | '), JSON.stringify(cambio)).toMatch(motivo);
    }
  });

  it('sin cuentas de la empresa configuradas nunca queda VERIFICADO', async () => {
    await param('ia_destinatarios', '');
    const r = await verificar();
    expect(r.veredicto).toBe('REVISAR');
    expect(r.motivos.join(' ')).toMatch(/No hay cuentas de la empresa configuradas/);
  });

  it('SIN_VERIFICAR si la IA falló; el veredicto no se pisa al resolver dos veces', async () => {
    const { id } = await preparar();
    const r = await resolver(id, null, 'la IA no respondió a tiempo');
    expect(r.veredicto).toBe('SIN_VERIFICAR');
    expect(r.motivos[0]).toMatch(/la IA no respondió/);
    expect((await resolver(id, lectura())).veredicto).toBe('SIN_VERIFICAR');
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
  beforeEach(activar);
  const verificada = async (o) => {
    await verificar(o);
    return registrar(o);
  };

  it('apagada (por defecto) no confirma aunque esté VERIFICADA', async () => {
    const id = await verificada();
    expect(await valor(db, `select fn_confirmar_automatica($1)`, [id])).toBeNull();
    expect((await fila(id)).estado).toBe('PENDIENTE');
  });

  it('encendida confirma una VERIFICADA: pago registrado con la fecha del voucher y marcado como automático', async () => {
    await param('ia_confirmacion_automatica', 'on');
    await param('ia_monto_max_auto', '5000');
    const id = await verificada();
    const pago = await valor(db, `select fn_confirmar_automatica($1)`, [id]);
    expect(pago).not.toBeNull();
    const t = await fila(id);
    expect(t.estado).toBe('REALIZADO');
    expect(t.confirmada_auto).toBe(true);
    expect(t.pago_id).toBe(pago);
    const p = await uno(db, `select medio, referencia, mora from pagos where id = $1`, [pago]);
    expect(p.medio).toBe('TRANSFERENCIA');
    expect(p.referencia).toBe('04318069');
    expect(Number(p.mora)).toBe(0);
    const c = await valor(db, `select fn_comprobante($1)`, [pago]);
    expect(c.transferencia).toMatchObject({ verificado_ia: true, automatica: true, estado: 'REALIZADO' });
  });

  it('no confirma una que pase el tope ni dos veces; un trabajador no confirma la de otro', async () => {
    await param('ia_confirmacion_automatica', 'on');
    const grande = await verificada();
    expect(await valor(db, `select fn_confirmar_automatica($1)`, [grande])).toBeNull(); // la cuota supera los S/ 500
    await param('ia_monto_max_auto', '5000');
    const pago = await valor(db, `select fn_confirmar_automatica($1)`, [grande]);
    expect(pago).not.toBeNull();
    expect(await valor(db, `select fn_confirmar_automatica($1)`, [grande])).toBeNull();

    const otra = await verificada({ ref: 'OP-3001', archivo: jpg('g'), monto: 100 });
    await sesion(db, 'Chimbote');
    await expect(valor(db, `select fn_confirmar_automatica($1)`, [otra])).rejects.toThrow(/otra sede/);
  });

  it('una transferencia registrada sin IA (IA apagada) nunca se confirma sola', async () => {
    await param('lectura_ia_voucher', 'off');
    await param('ia_confirmacion_automatica', 'on');
    await param('ia_monto_max_auto', '5000');
    const id = await registrar();
    expect(await valor(db, `select fn_confirmar_automatica($1)`, [id])).toBeNull();
    expect((await fila(id)).estado).toBe('PENDIENTE');
  });

  it('la lista muestra el veredicto y lo leído', async () => {
    const id = await verificada();
    const f = (await db.query(`select * from fn_listar_transferencias('PENDIENTE', null)`)).rows.find((x) => x.id === id);
    expect(f.ia_veredicto).toBe('VERIFICADO');
    expect(f.ia_datos.destinatario).toBe('Diego Mauricio R*');
  });
});

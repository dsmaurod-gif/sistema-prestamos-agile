-- =====================================================================
-- 15_boleta.sql  ·  Comprobante con el formato de boleta de venta electrónica (SUNAT), solo como diseño
-- Se ejecuta en Supabase (SQL Editor) después de 14_cobros_tarjeta.sql. Es re-ejecutable.
--
-- DEMOSTRACIÓN: no se firma ni se envía a SUNAT, así que no tiene valor tributario. La empresa y su RUC
-- son ficticios; sus datos se cambian en la tabla `parametros`.
-- Reparto del pago: el interés se toma con el IGV ya incluido (el cliente no paga más), la mora es inafecta y
-- el capital es la devolución del préstamo (no es una venta: va aparte, como dato informativo).
-- =====================================================================

insert into parametros (clave, valor, nota) values
  ('empresa_razon_social',     'PRÉSTAMOS CASTILLO S.A.C.', 'Razón social que sale en la boleta'),
  ('empresa_nombre_comercial', 'Préstamos Castillo',        'Nombre comercial que sale en la boleta'),
  ('empresa_ruc',              '20601847390',               'RUC que sale en la boleta (ficticio: dígito verificador inválido)'),
  ('empresa_direccion',        'Av. América Sur 3145, Urb. Monserrate, Trujillo', 'Dirección que sale en la boleta'),
  ('boleta_serie',             'B001',                      'Serie de la boleta: 4 caracteres, empieza con B'),
  ('igv_tasa',                 '0.18',                      'IGV incluido en el interés')
on conflict (clave) do nothing;

-- Si una versión anterior de este script dejó los datos de ejemplo, se reemplazan (no pisa otros cambios).
update parametros p set valor = v.nuevo
  from (values
    ('empresa_razon_social',     'PRÉSTAMOS DEMO S.A.C.',     'PRÉSTAMOS CASTILLO S.A.C.'),
    ('empresa_nombre_comercial', 'Préstamos Demo',            'Préstamos Castillo'),
    ('empresa_ruc',              '20XXXXXXXXX',               '20601847390'),
    ('empresa_direccion',        'Av. Ejemplo 123, Trujillo', 'Av. América Sur 3145, Urb. Monserrate, Trujillo')
  ) as v(clave, anterior, nuevo)
 where p.clave = v.clave and p.valor = v.anterior;

-- ---------- Boleta de un pago (trabajador) ----------
-- Los datos de fn_comprobante más el bloque `boleta`. El número de la boleta es pagos.numero.
create or replace function fn_boleta(p_pago uuid) returns jsonb
language sql stable as $$
  select fn_comprobante(pg.id) || jsonb_build_object('boleta', jsonb_build_object(
    'razon_social',     fn_param_txt('empresa_razon_social'),
    'nombre_comercial', fn_param_txt('empresa_nombre_comercial'),
    'ruc',              fn_param_txt('empresa_ruc'),
    'direccion',        fn_param_txt('empresa_direccion'),
    'serie',            fn_param_txt('boleta_serie'),
    'igv_porcentaje',   round(t.tasa * 100),
    'op_gravada',       round(pg.interes / (1 + t.tasa), 2),
    'igv',              pg.interes - round(pg.interes / (1 + t.tasa), 2),
    'op_inafecta',      pg.mora,
    'importe_total',    pg.interes + pg.mora))
    from pagos pg
   cross join (select fn_param_num('igv_tasa') as tasa) t
   where pg.id = p_pago
$$;

-- ---------- Boleta que ve el cliente que pagó con QR (sin sesión) ----------
-- Autoriza el token del cobro (64 caracteres al azar) y solo durante 24 horas desde que se registró el pago.
-- En plpgsql para que este script no falle en una base sin los cobros (13 y 14).
create or replace function fn_cobro_boleta(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_pago uuid;
begin
  select c.pago_id into v_pago from cobros c
   where c.token = p_token and c.estado = 'REGISTRADO' and c.registrado_en > now() - interval '24 hours';
  if v_pago is null then return null; end if;
  return fn_boleta(v_pago);
end $$;

-- ---------- Permisos ----------
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function fn_boleta(uuid), fn_cobro_boleta(text) from public, anon, authenticated;
    grant execute on function fn_boleta(uuid) to authenticated;
    grant execute on function fn_cobro_boleta(text) to anon, authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

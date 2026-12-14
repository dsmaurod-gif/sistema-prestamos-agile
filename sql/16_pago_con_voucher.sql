-- =====================================================================
-- 16_pago_con_voucher.sql  ·  Pago por Yape o transferencia con la FECHA DE SU VOUCHER
-- Se ejecuta UNA vez en Supabase (SQL Editor), después de 02_funciones.sql (y de 13/14 si se usan). Re-ejecutable.
--
-- Caso del profesor: la cuota vence un domingo y ese día no se atiende. El cliente no espera al lunes (ya sería
-- mora): transfiere el domingo y el lunes va a la sede con el voucher. El trabajador registra el pago con la
-- fecha del voucher y el sistema calcula la mora hasta ESA fecha (si es el día de vencimiento o antes: sin mora).
--
-- Reglas:
--   · Solo Yape o Transferencia (los medios que dejan un voucher); en efectivo la fecha es siempre la de hoy.
--   · La fecha no puede ser futura, ni anterior al desembolso o al último pago del préstamo, ni tener más de
--     `dias_max_voucher` días (parámetro, 7 por defecto).
--   · Se exige el N.° de operación del voucher y no puede repetirse (un voucher no se cobra dos veces).
--   · pagos.fecha guarda la fecha del voucher; pagos.registrado_en conserva cuándo se registró de verdad.
-- =====================================================================

insert into parametros (clave, valor, nota) values
  ('dias_max_voucher', '7', 'Días hacia atrás que admite la fecha de un voucher de Yape o transferencia')
on conflict (clave) do nothing;

alter table pagos add column if not exists referencia text;   -- N.° de operación del voucher
create unique index if not exists ux_pagos_referencia on pagos (medio, lower(referencia)) where referencia is not null;

-- ---------- Cuotas de un préstamo a una fecha cualquiera (no modifica nada) ----------
create or replace function fn_cuotas_prestamo_a(p_prestamo uuid, p_hoy date)
returns table (id uuid, numero int, fecha_vencimiento date, cuota numeric, capital numeric,
               interes numeric, saldo numeric, estado text, fecha_pago date, pagado numeric,
               saldo_cuota numeric, mora numeric, mora_pagada numeric, mora_pendiente numeric,
               total_pendiente numeric, dias_atraso int, mora_congelada_hasta date)
language sql stable as $$
  select c.id, c.numero, c.fecha_vencimiento, c.cuota, c.capital, c.interes, c.saldo, c.estado, c.fecha_pago,
         c.pagado, c.cuota - c.pagado, m.mora, c.mora_pagada, m.mora - c.mora_pagada,
         c.cuota - c.pagado + m.mora - c.mora_pagada,
         case when c.estado = 'PAGADA' then 0 else greatest(p_hoy - c.fecha_vencimiento, 0) end,
         c.mora_congelada_hasta
    from cuotas c
    cross join lateral (select case when c.estado = 'PAGADA' then c.mora_pagada
                                    else fn_mora_cuota(c, p_hoy) end as mora) m
   where c.prestamo_id = p_prestamo
   order by c.numero
$$;

-- La de siempre: a la fecha del sistema.
create or replace function fn_cuotas_prestamo(p_prestamo uuid)
returns table (id uuid, numero int, fecha_vencimiento date, cuota numeric, capital numeric,
               interes numeric, saldo numeric, estado text, fecha_pago date, pagado numeric,
               saldo_cuota numeric, mora numeric, mora_pagada numeric, mora_pendiente numeric,
               total_pendiente numeric, dias_atraso int, mora_congelada_hasta date)
language sql stable as $$
  select * from fn_cuotas_prestamo_a(p_prestamo, fn_fecha_hoy())
$$;

-- ---------- Registrar un pago (con fecha de voucher opcional) ----------
drop function if exists fn_registrar_pago(uuid, numeric, text);
create or replace function fn_registrar_pago(p_prestamo uuid, p_monto numeric, p_medio text,
                                             p_fecha_operacion date default null, p_referencia text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_t trabajadores%rowtype := fn_sesion(); v_p prestamos%rowtype; v_hoy date := fn_fecha_hoy();
  v_fecha date := coalesce(p_fecha_operacion, fn_fecha_hoy());   -- fecha a la que se aplica el pago
  v_ref text := nullif(trim(p_referencia), '');
  v_max int := coalesce(fn_param_num('dias_max_voucher'), 7)::int; v_ult date;
  v_total numeric; v_exigible numeric; v_habia_vencidas boolean;
  v_resto numeric := p_monto; c cuotas%rowtype; v_mora numeric;
  a_mora numeric; a_int numeric; a_cap numeric;
  t_mora numeric := 0; t_int numeric := 0; t_cap numeric := 0;
  v_detalle jsonb := '[]'; v_id uuid; v_saldo numeric;
begin
  if p_medio is null or p_medio not in ('EFECTIVO','YAPE','TRANSFERENCIA') then
    raise exception 'El medio de pago debe ser Efectivo, Yape o Transferencia.';
  end if;
  if p_medio = 'YAPE' and fn_param_txt('yape_requiere_cobro') = 'SI'
     and coalesce(current_setting('app.cobro_ok', true), '') <> 'on' then
    raise exception 'Los pagos con Yape se cobran con el QR: use «Cobrar con QR de Yape».';
  end if;
  if p_monto is null or p_monto <= 0 then raise exception 'El monto debe ser mayor a 0.'; end if;
  if p_monto <> round(p_monto, 2) then raise exception 'El monto debe tener como máximo 2 decimales.'; end if;

  -- Fecha del voucher (caso del domingo): solo medios digitales, con N.° de operación y dentro del plazo
  if v_ref is not null and (length(v_ref) < 4 or length(v_ref) > 40) then
    raise exception 'El número de operación debe tener entre 4 y 40 caracteres.';
  end if;
  if v_fecha <> v_hoy then
    if p_medio not in ('YAPE', 'TRANSFERENCIA') then
      raise exception 'Solo un pago por Yape o transferencia puede registrarse con la fecha de su voucher.';
    end if;
    if v_fecha > v_hoy then raise exception 'La fecha del voucher no puede ser futura.'; end if;
    -- La confirmación de una transferencia ya registrada (sql/18) no vuelve a medir los días: se midieron al registrarla
    if v_hoy - v_fecha > v_max and coalesce(current_setting('app.transferencia_ok', true), '') <> 'on' then
      raise exception 'El voucher tiene más de % días: no se puede registrar con su fecha.', v_max;
    end if;
    if v_ref is null then raise exception 'Ingrese el número de operación del voucher.'; end if;
  end if;

  select * into v_p from prestamos where id = p_prestamo for update;
  if not found then raise exception 'Préstamo no encontrado.'; end if;
  if v_p.estado <> 'VIGENTE' then raise exception 'El préstamo ya está cancelado.'; end if;
  if v_fecha < v_p.fecha_desembolso then raise exception 'La fecha del voucher es anterior al desembolso del préstamo.'; end if;
  select max(fecha) into v_ult from pagos where prestamo_id = p_prestamo;
  if v_ult is not null and v_fecha < v_ult then
    raise exception 'La fecha del voucher es anterior al último pago registrado de este préstamo (%).', to_char(v_ult, 'DD/MM/YYYY');
  end if;
  perform fn_actualizar_estados(v_p.cliente_id);
  -- Cobranza judicial: un cliente EXTRAJUDICIAL ya no puede pagar (se revisa después de actualizar estados)
  if exists (select 1 from clientes where id = v_p.cliente_id and estado = 'EXTRAJUDICIAL') then
    raise exception 'El cliente está en cobranza judicial (extrajudicial): no se permiten pagos.';
  end if;

  -- Lo que se debía a la fecha del pago (hoy, o la del voucher): vencida es la cuota anterior a esa fecha
  select sum(x.total_pendiente), bool_or(x.vencida) into v_total, v_habia_vencidas
    from (select y.total_pendiente,
                 case when v_fecha = v_hoy then y.estado = 'VENCIDA' else y.fecha_vencimiento < v_fecha end as vencida
            from fn_cuotas_prestamo_a(p_prestamo, v_fecha) y where y.estado <> 'PAGADA') x;
  if p_monto > v_total then
    raise exception 'El monto (S/ %) supera el total pendiente del préstamo (S/ %).',
      to_char(p_monto, 'FM999,990.00'), to_char(v_total, 'FM999,990.00');
  end if;
  if v_habia_vencidas then
    select sum(x.total_pendiente) into v_exigible
      from fn_cuotas_prestamo_a(p_prestamo, v_fecha) x
     where x.estado <> 'PAGADA'
       and case when v_fecha = v_hoy then x.estado = 'VENCIDA' else x.fecha_vencimiento < v_fecha end;
  else
    select x.total_pendiente into v_exigible from fn_cuotas_prestamo_a(p_prestamo, v_fecha) x
     where x.estado <> 'PAGADA' order by x.numero limit 1;
  end if;

  for c in select * from cuotas where prestamo_id = p_prestamo and estado <> 'PAGADA' order by numero for update loop
    exit when v_resto <= 0;
    -- Consolida la mora devengada hasta la fecha del pago antes de aplicar el abono
    v_mora := fn_mora_cuota(c, v_fecha);
    if v_fecha > c.fecha_vencimiento then
      c.mora_acumulada := v_mora;
      c.mora_calculada_hasta := v_fecha;
    end if;
    a_mora := least(v_resto, v_mora - c.mora_pagada);               v_resto := v_resto - a_mora;
    a_int  := least(v_resto, greatest(c.interes - c.pagado, 0));    v_resto := v_resto - a_int;
    a_cap  := least(v_resto, c.cuota - c.pagado - greatest(c.interes - c.pagado, 0)); v_resto := v_resto - a_cap;

    c.mora_pagada := c.mora_pagada + a_mora;
    c.pagado := c.pagado + a_int + a_cap;
    if c.pagado = c.cuota and c.mora_pagada = c.mora_acumulada then
      c.estado := 'PAGADA';  c.fecha_pago := v_fecha;
    end if;
    update cuotas set pagado = c.pagado, mora_acumulada = c.mora_acumulada,
                      mora_calculada_hasta = c.mora_calculada_hasta, mora_pagada = c.mora_pagada,
                      estado = c.estado, fecha_pago = c.fecha_pago
     where id = c.id;

    if a_mora + a_int + a_cap > 0 then
      v_detalle := v_detalle || jsonb_build_object('numero', c.numero, 'capital', a_cap, 'interes', a_int, 'mora', a_mora);
      t_mora := t_mora + a_mora;  t_int := t_int + a_int;  t_cap := t_cap + a_cap;
    end if;
  end loop;

  -- Amortización parcial de deuda atrasada: se congela la mora de lo que sigue vencido hasta fin de mes
  if v_habia_vencidas and p_monto < v_exigible then
    update cuotas set mora_congelada_hasta = (date_trunc('month', v_fecha) + interval '1 month - 1 day')::date
     where prestamo_id = p_prestamo and estado <> 'PAGADA' and fecha_vencimiento < v_fecha;
  end if;

  select coalesce(sum(x.total_pendiente), 0) into v_saldo
    from fn_cuotas_prestamo(p_prestamo) x where x.estado <> 'PAGADA';

  insert into pagos (prestamo_id, trabajador_id, sede_id, fecha, tipo, medio, monto,
                     capital, interes, mora, saldo_pendiente, cuotas, referencia)
  values (p_prestamo, v_t.id, v_t.sede_id, v_fecha,
          case when p_monto >= v_exigible then 'PAGO_TOTAL' else 'AMORTIZACION' end,
          p_medio, p_monto, t_cap, t_int, t_mora, v_saldo, v_detalle, v_ref)
  returning id into v_id;

  -- CANCELADO si ya no queda nada; MOROSO -> AL_DIA si ya no tiene cuotas vencidas
  perform fn_actualizar_estados(v_p.cliente_id);
  return v_id;
end $$;

-- ---------- Comprobante: ahora con el N.° de operación del voucher ----------
create or replace function fn_comprobante(p_pago uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', pg.id, 'numero', pg.numero, 'fecha', pg.fecha, 'registrado_en', pg.registrado_en,
    'sede', s.nombre, 'trabajador', t.nombre,
    'cliente', jsonb_build_object('nombres', cl.nombres, 'apellidos', cl.apellidos, 'dni', cl.dni),
    'prestamo', jsonb_build_object('id', p.id, 'monto', p.monto, 'plazo_meses', p.plazo_meses,
                                   'fecha_desembolso', p.fecha_desembolso),
    'tipo', pg.tipo, 'medio', pg.medio, 'monto', pg.monto,
    'capital', pg.capital, 'interes', pg.interes, 'mora', pg.mora,
    'saldo_pendiente', pg.saldo_pendiente, 'cancelado', pg.saldo_pendiente = 0,
    'cuotas', pg.cuotas, 'referencia', pg.referencia)
    from pagos pg
    join prestamos p     on p.id = pg.prestamo_id
    join clientes cl     on cl.id = p.cliente_id
    join sedes s         on s.id = pg.sede_id
    join trabajadores t  on t.id = pg.trabajador_id
   where pg.id = p_pago
$$;

-- ---------- Permisos ----------
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function fn_registrar_pago(uuid, numeric, text, date, text), fn_cuotas_prestamo_a(uuid, date)
      from public, anon, authenticated;
    grant execute on function fn_registrar_pago(uuid, numeric, text, date, text), fn_cuotas_prestamo_a(uuid, date)
      to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

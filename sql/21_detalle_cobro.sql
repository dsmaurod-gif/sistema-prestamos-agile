-- =====================================================================
-- 21_detalle_cobro.sql  ·  Detalle del pago con Yape y registro automático del cobro
-- Se ejecuta UNA vez en Supabase (SQL Editor), DESPUÉS de 13, 14 y 20. Es re-ejecutable.
--
--  1. fn_detalle_pago: de qué se compone un pago (mora → interés → capital, deuda más antigua primero) con la misma
--     regla de fn_registrar_pago, SIN registrar nada. Lo ve el asesor antes de cobrar.
--  2. Cada cobro guarda ese detalle al crearse (cobros.detalle): el asesor (ventana del QR) y el cliente (/pagar/:token)
--     ven la misma cifra. El pago real lo sigue repartiendo fn_registrar_pago.
--  3. fn_cobro_registrar_servidor: la Edge Function pagar-cobro registra el pago apenas Mercado Pago lo aprueba, aunque
--     el asesor haya cerrado su pantalla. Solo con el secreto compartido (el mismo de fn_cobro_registrar).
-- No modifica fn_registrar_pago ni fn_sesion.
-- =====================================================================

alter table cobros add column if not exists detalle jsonb;

-- ---------- 1. Detalle de un pago (solo lectura) ----------
create or replace function fn_detalle_pago(p_prestamo uuid, p_monto numeric)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_hoy date := fn_fecha_hoy(); v_resto numeric := p_monto; c cuotas%rowtype;
  v_mora numeric; a_mora numeric; a_int numeric; a_cap numeric;
  t_mora numeric := 0; t_int numeric := 0; t_cap numeric := 0; v_cuotas jsonb := '[]';
begin
  perform fn_sesion();   -- solo un trabajador con sesión
  if p_monto is null or p_monto <= 0 then return null; end if;

  for c in select * from cuotas where prestamo_id = p_prestamo and estado <> 'PAGADA' order by numero loop
    exit when v_resto <= 0;
    -- Igual que fn_registrar_pago: mora devengada hasta hoy, luego interés y por último capital de esa cuota
    v_mora := fn_mora_cuota(c, v_hoy);
    a_mora := least(v_resto, v_mora - c.mora_pagada);               v_resto := v_resto - a_mora;
    a_int  := least(v_resto, greatest(c.interes - c.pagado, 0));    v_resto := v_resto - a_int;
    a_cap  := least(v_resto, c.cuota - c.pagado - greatest(c.interes - c.pagado, 0)); v_resto := v_resto - a_cap;

    if a_mora + a_int + a_cap > 0 then
      v_cuotas := v_cuotas || jsonb_build_object(
        'numero', c.numero,
        'completa', (c.pagado + a_int + a_cap = c.cuota) and (c.mora_pagada + a_mora = v_mora),
        'mora', a_mora, 'interes', a_int, 'capital', a_cap);
      t_mora := t_mora + a_mora;  t_int := t_int + a_int;  t_cap := t_cap + a_cap;
    end if;
  end loop;

  return jsonb_build_object('mora', t_mora, 'interes', t_int, 'capital', t_cap, 'cuotas', v_cuotas);
end $$;

-- ---------- 2. El cobro guarda su detalle ----------
drop function if exists fn_crear_cobro(uuid, numeric, text);
create or replace function fn_crear_cobro(p_prestamo uuid, p_monto numeric, p_medio text default 'YAPE')
returns table (id uuid, numero bigint, token text, monto numeric, vence_en timestamptz, detalle jsonb)
language plpgsql security definer set search_path = public as $$
declare
  v_t trabajadores%rowtype := fn_sesion(); v_p prestamos%rowtype;
  v_total numeric; v_max numeric := fn_param_num('yape_monto_maximo');
  v_min int := coalesce(fn_param_num('cobro_minutos'), 15)::int;
begin
  if p_medio is null or p_medio not in ('YAPE', 'TRANSFERENCIA') then
    raise exception 'El cobro con QR solo admite Yape o tarjeta (Transferencia).';
  end if;
  if p_medio = 'TRANSFERENCIA' and fn_param_txt('cobro_tarjeta') = 'NO' then
    raise exception 'El cobro con tarjeta está desactivado.';
  end if;
  if p_monto is null or p_monto <= 0 then raise exception 'El monto debe ser mayor a 0.'; end if;
  if p_monto <> round(p_monto, 2) then raise exception 'El monto debe tener como máximo 2 decimales.'; end if;
  if p_medio = 'YAPE' and v_max is not null and p_monto > v_max then
    raise exception 'Un cobro con Yape no puede superar S/ %. Divida el pago o use otro medio.', to_char(v_max, 'FM999,990.00');
  end if;

  select * into v_p from prestamos where prestamos.id = p_prestamo;
  if not found then raise exception 'Préstamo no encontrado.'; end if;
  if v_p.estado <> 'VIGENTE' then raise exception 'El préstamo ya está cancelado.'; end if;
  perform fn_actualizar_estados(v_p.cliente_id);

  select sum(x.total_pendiente) into v_total from fn_cuotas_prestamo(p_prestamo) x where x.estado <> 'PAGADA';
  if p_monto > v_total then
    raise exception 'El monto (S/ %) supera el total pendiente del préstamo (S/ %).',
      to_char(p_monto, 'FM999,990.00'), to_char(v_total, 'FM999,990.00');
  end if;

  return query
    insert into cobros (prestamo_id, trabajador_id, sede_id, monto, medio, vence_en, detalle)
    values (p_prestamo, v_t.id, v_t.sede_id, p_monto, p_medio, now() + make_interval(mins => v_min),
            fn_detalle_pago(p_prestamo, p_monto))
    returning cobros.id, cobros.numero, cobros.token, cobros.monto, cobros.vence_en, cobros.detalle;
end $$;

-- Lo que ve el cliente al abrir el QR (sin sesión): ahora con el detalle
drop function if exists fn_cobro_publico(text);
create or replace function fn_cobro_publico(p_token text)
returns table (id uuid, numero bigint, monto numeric, estado text, vence_en timestamptz, mp_payment_id text, medio text, detalle jsonb)
language sql stable security definer set search_path = public as $$
  select c.id, c.numero, c.monto,
         case when c.estado = 'PENDIENTE' and c.vence_en < now() then 'EXPIRADO' else c.estado end,
         c.vence_en, c.mp_payment_id, c.medio, c.detalle
    from cobros c where c.token = p_token
$$;

-- ---------- 3. Registro del pago desde la Edge Function pagar-cobro (sin sesión) ----------
-- Igual que fn_cobro_registrar, pero sin la sesión del asesor: el pago queda a nombre del trabajador que CREÓ el cobro
-- (su sede y su usuario). Solo se llega aquí con el secreto compartido y con un pago que Mercado Pago aprobó por el
-- monto exacto (la Edge Function lo comprueba antes). Es idempotente.
create or replace function fn_cobro_registrar_servidor(p_token text, p_secreto text, p_mp_payment_id text, p_mp_monto numeric)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_secreto text := (select valor from secretos where clave = 'cobro_secreto');
  c cobros%rowtype; v_sub uuid; v_pago uuid;
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub_ant text := current_setting('request.jwt.claim.sub', true);
begin
  if v_secreto is null or p_secreto is distinct from v_secreto then
    raise exception 'Confirmación de cobro no autorizada.';
  end if;
  if p_mp_payment_id is null or length(trim(p_mp_payment_id)) = 0 then
    raise exception 'Falta el identificador del pago aprobado.';
  end if;

  select * into c from cobros where token = p_token for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if c.estado = 'REGISTRADO' then return c.pago_id; end if;
  if c.estado <> 'PENDIENTE' then raise exception 'El cobro fue cancelado.'; end if;
  if c.mp_payment_id is distinct from p_mp_payment_id then
    raise exception 'El pago confirmado no corresponde a este cobro.';
  end if;
  if p_mp_monto is distinct from c.monto then
    raise exception 'El monto aprobado (S/ %) no coincide con el del cobro (S/ %).',
      to_char(p_mp_monto, 'FM999,990.00'), to_char(c.monto, 'FM999,990.00');
  end if;

  select auth_user_id into v_sub from trabajadores where id = c.trabajador_id and activo;
  if v_sub is null then raise exception 'El trabajador que creó el cobro ya no está activo.'; end if;

  -- fn_registrar_pago toma al trabajador y la sede de la sesión: dentro de esta transacción actúa el creador del cobro
  perform set_config('request.jwt.claims', json_build_object('sub', v_sub)::text, true);
  perform set_config('request.jwt.claim.sub', v_sub::text, true);
  perform set_config('app.cobro_ok', 'on', true);
  v_pago := fn_registrar_pago(c.prestamo_id, c.monto, c.medio);
  perform set_config('app.cobro_ok', 'off', true);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub_ant, ''), true);

  update cobros set estado = 'REGISTRADO', pago_id = v_pago, mp_payment_id = p_mp_payment_id,
                    registrado_en = now()
   where id = c.id;
  return v_pago;
end $$;

-- ---------- Permisos ----------
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function fn_detalle_pago(uuid, numeric), fn_crear_cobro(uuid, numeric, text), fn_cobro_publico(text),
                           fn_cobro_registrar_servidor(text, text, text, numeric)
      from public, anon, authenticated;
    grant execute on function fn_detalle_pago(uuid, numeric), fn_crear_cobro(uuid, numeric, text) to authenticated;
    grant execute on function fn_cobro_publico(text), fn_cobro_registrar_servidor(text, text, text, numeric) to anon, authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

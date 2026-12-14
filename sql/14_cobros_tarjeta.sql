-- =====================================================================
-- 14_cobros_tarjeta.sql  ·  Cobro con tarjeta (medio «Transferencia») por Mercado Pago
-- Se ejecuta UNA vez en Supabase (SQL Editor), después de 13_cobros_yape.sql. Es re-ejecutable.
--
-- Mismo flujo que el cobro con QR de Yape: el trabajador crea un COBRO (monto fijado por el servidor), el cliente
-- abre /pagar/:token y paga con su tarjeta en el formulario seguro de Mercado Pago (los datos de la tarjeta nunca
-- pasan por este sistema), y la Edge Function `estado-cobro` confirma con Mercado Pago antes de registrar el pago.
-- El cobro guarda su medio: YAPE o TRANSFERENCIA (tarjeta). El pago se registra con ese mismo medio.
-- =====================================================================

-- Interruptor: con NO el cobro con tarjeta se oculta y no se puede crear (el de Yape no cambia).
insert into parametros (clave, valor, nota) values
  ('cobro_tarjeta', 'SI', 'SI = se puede cobrar con tarjeta desde un QR (medio Transferencia); NO lo desactiva')
on conflict (clave) do nothing;

alter table cobros drop constraint if exists cobros_medio_check;
alter table cobros add constraint cobros_medio_check check (medio in ('YAPE', 'TRANSFERENCIA'));

-- ---------- Crear un cobro (trabajador): ahora con el medio ----------
drop function if exists fn_crear_cobro(uuid, numeric);
create or replace function fn_crear_cobro(p_prestamo uuid, p_monto numeric, p_medio text default 'YAPE')
returns table (id uuid, numero bigint, token text, monto numeric, vence_en timestamptz)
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
    insert into cobros (prestamo_id, trabajador_id, sede_id, monto, medio, vence_en)
    values (p_prestamo, v_t.id, v_t.sede_id, p_monto, p_medio, now() + make_interval(mins => v_min))
    returning cobros.id, cobros.numero, cobros.token, cobros.monto, cobros.vence_en;
end $$;

-- ---------- Lo que ve el cliente al abrir el QR (sin sesión): ahora con el medio ----------
drop function if exists fn_cobro_publico(text);
create or replace function fn_cobro_publico(p_token text)
returns table (id uuid, numero bigint, monto numeric, estado text, vence_en timestamptz, mp_payment_id text, medio text)
language sql stable security definer set search_path = public as $$
  select c.id, c.numero, c.monto,
         case when c.estado = 'PENDIENTE' and c.vence_en < now() then 'EXPIRADO' else c.estado end,
         c.vence_en, c.mp_payment_id, c.medio
    from cobros c where c.token = p_token
$$;

-- ---------- Estado de un cobro (trabajador que lo creó, asesor o admin): ahora con el medio ----------
drop function if exists fn_cobro_obtener(uuid);
create or replace function fn_cobro_obtener(p_cobro uuid)
returns table (id uuid, numero bigint, monto numeric, estado text, vence_en timestamptz, pago_id uuid, mp_payment_id text, medio text)
language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); c cobros%rowtype;
begin
  select * into c from cobros where cobros.id = p_cobro;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if c.trabajador_id <> v_t.id and v_t.rol not in ('ASESOR_GENERAL', 'ADMIN') then
    raise exception 'Este cobro lo creó otro trabajador.';
  end if;
  return query select c.id, c.numero, c.monto,
         case when c.estado = 'PENDIENTE' and c.vence_en < now() then 'EXPIRADO' else c.estado end,
         c.vence_en, c.pago_id, c.mp_payment_id, c.medio;
end $$;

-- ---------- Registrar el pago de un cobro confirmado por Mercado Pago: con el medio del cobro ----------
create or replace function fn_cobro_registrar(p_cobro uuid, p_secreto text, p_mp_payment_id text, p_mp_monto numeric)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_t trabajadores%rowtype := fn_sesion(); c cobros%rowtype; v_pago uuid;
  v_secreto text := (select valor from secretos where clave = 'cobro_secreto');
begin
  if v_secreto is null or p_secreto is distinct from v_secreto then
    raise exception 'Confirmación de cobro no autorizada.';
  end if;
  if p_mp_payment_id is null or length(trim(p_mp_payment_id)) = 0 then
    raise exception 'Falta el identificador del pago aprobado.';
  end if;

  select * into c from cobros where id = p_cobro for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if c.estado = 'REGISTRADO' then return c.pago_id; end if;
  if c.estado <> 'PENDIENTE' then raise exception 'El cobro fue cancelado.'; end if;
  if c.trabajador_id <> v_t.id and v_t.rol not in ('ASESOR_GENERAL', 'ADMIN') then
    raise exception 'Este cobro lo creó otro trabajador.';
  end if;
  if c.mp_payment_id is distinct from p_mp_payment_id then
    raise exception 'El pago confirmado no corresponde a este cobro.';
  end if;
  if p_mp_monto is distinct from c.monto then
    raise exception 'El monto aprobado (S/ %) no coincide con el del cobro (S/ %).',
      to_char(p_mp_monto, 'FM999,990.00'), to_char(c.monto, 'FM999,990.00');
  end if;

  perform set_config('app.cobro_ok', 'on', true);
  v_pago := fn_registrar_pago(c.prestamo_id, c.monto, c.medio);
  perform set_config('app.cobro_ok', 'off', true);

  update cobros set estado = 'REGISTRADO', pago_id = v_pago, mp_payment_id = p_mp_payment_id,
                    registrado_en = now()
   where id = p_cobro;
  return v_pago;
end $$;

-- ---------- Permisos (los DROP anteriores los quitaron) ----------
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function fn_crear_cobro(uuid, numeric, text), fn_cobro_publico(text), fn_cobro_obtener(uuid),
                           fn_cobro_registrar(uuid, text, text, numeric)
      from public, anon, authenticated;
    grant execute on function fn_crear_cobro(uuid, numeric, text), fn_cobro_obtener(uuid),
                              fn_cobro_registrar(uuid, text, text, numeric) to authenticated;
    grant execute on function fn_cobro_publico(text) to anon, authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

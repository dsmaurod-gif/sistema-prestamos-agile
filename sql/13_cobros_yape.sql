-- =====================================================================
-- 13_cobros_yape.sql  ·  Cobro con QR de Yape (requisito 4.1: medio de pago Yape)
-- Se ejecuta UNA vez en Supabase (SQL Editor), después de 02_funciones.sql. Es re-ejecutable.
--
-- Flujo: el trabajador crea un COBRO (monto fijado por el servidor) y muestra su QR; el cliente lo abre,
-- paga con Yape (celular + código de la app) mediante Mercado Pago, y la Edge Function `estado-cobro`
-- confirma el pago con Mercado Pago y llama a fn_cobro_registrar, que registra el pago con
-- fn_registrar_pago (la única vía de escritura de pagos).
--
-- Después de ejecutar este script, el integrador debe guardar el secreto compartido con la Edge Function
-- (el MISMO valor que el secreto COBRO_SECRET de Supabase). No va en este archivo:
--   insert into secretos (clave, valor) values ('cobro_secreto', '<valor>')
--   on conflict (clave) do update set valor = excluded.valor;
-- =====================================================================

-- ---------- Parámetros ----------
insert into parametros (clave, valor, nota) values
  ('yape_requiere_cobro', 'NO', 'SI = los pagos con Yape solo se registran desde un cobro con QR confirmado'),
  ('yape_monto_maximo',   '2000', 'Monto máximo por cobro con Yape (el límite de la app Yape es S/ 500, 900 o 2,000)'),
  ('cobro_minutos',       '15',  'Minutos de vigencia de un cobro con QR')
on conflict (clave) do nothing;

-- ---------- Tablas ----------
create table if not exists cobros (
  id             uuid primary key default gen_random_uuid(),
  numero         bigint generated always as identity unique,
  token          text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  prestamo_id    uuid not null references prestamos(id),
  trabajador_id  uuid not null references trabajadores(id),
  sede_id        int  not null references sedes(id),
  monto          numeric(12,2) not null check (monto > 0),
  medio          text not null default 'YAPE' check (medio = 'YAPE'),
  estado         text not null default 'PENDIENTE' check (estado in ('PENDIENTE','REGISTRADO','CANCELADO')),
  creado_en      timestamptz not null default now(),
  vence_en       timestamptz not null,
  pago_id        uuid unique references pagos(id),
  mp_payment_id  text unique,
  registrado_en  timestamptz
);
create index if not exists cobros_prestamo_idx on cobros (prestamo_id);

-- Secretos que el navegador nunca debe leer (ver nota de arriba).
create table if not exists secretos (
  clave text primary key,
  valor text not null
);

-- ---------- Crear un cobro (trabajador) ----------
create or replace function fn_crear_cobro(p_prestamo uuid, p_monto numeric)
returns table (id uuid, numero bigint, token text, monto numeric, vence_en timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  v_t trabajadores%rowtype := fn_sesion(); v_p prestamos%rowtype;
  v_total numeric; v_max numeric := fn_param_num('yape_monto_maximo');
  v_min int := coalesce(fn_param_num('cobro_minutos'), 15)::int;
begin
  if p_monto is null or p_monto <= 0 then raise exception 'El monto debe ser mayor a 0.'; end if;
  if p_monto <> round(p_monto, 2) then raise exception 'El monto debe tener como máximo 2 decimales.'; end if;
  if v_max is not null and p_monto > v_max then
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
    insert into cobros (prestamo_id, trabajador_id, sede_id, monto, vence_en)
    values (p_prestamo, v_t.id, v_t.sede_id, p_monto, now() + make_interval(mins => v_min))
    returning cobros.id, cobros.numero, cobros.token, cobros.monto, cobros.vence_en;
end $$;

-- ---------- Lo que ve el cliente al abrir el QR (sin sesión) ----------
-- Solo monto, estado, vigencia y el último intento de pago (para no cobrar dos veces); el token
-- (64 caracteres al azar) es lo que autoriza la consulta. El id del pago de Mercado Pago no da acceso a nada.
create or replace function fn_cobro_publico(p_token text)
returns table (id uuid, numero bigint, monto numeric, estado text, vence_en timestamptz, mp_payment_id text)
language sql stable security definer set search_path = public as $$
  select c.id, c.numero, c.monto,
         case when c.estado = 'PENDIENTE' and c.vence_en < now() then 'EXPIRADO' else c.estado end,
         c.vence_en, c.mp_payment_id
    from cobros c where c.token = p_token
$$;

-- ---------- Estado de un cobro (trabajador que lo creó, asesor o admin) ----------
create or replace function fn_cobro_obtener(p_cobro uuid)
returns table (id uuid, numero bigint, monto numeric, estado text, vence_en timestamptz, pago_id uuid, mp_payment_id text)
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
         c.vence_en, c.pago_id, c.mp_payment_id;
end $$;

-- ---------- Cancelar un cobro pendiente ----------
create or replace function fn_cobro_cancelar(p_cobro uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); c cobros%rowtype;
begin
  select * into c from cobros where id = p_cobro for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if c.trabajador_id <> v_t.id and v_t.rol not in ('ASESOR_GENERAL', 'ADMIN') then
    raise exception 'Este cobro lo creó otro trabajador.';
  end if;
  if c.estado <> 'PENDIENTE' then raise exception 'El cobro ya no está pendiente.'; end if;
  update cobros set estado = 'CANCELADO' where id = p_cobro;
end $$;

-- ---------- Asociar al cobro el pago creado en Mercado Pago ----------
-- Lo llama la Edge Function `pagar-cobro` (sin sesión: el cliente no es usuario) con el secreto compartido.
-- Mercado Pago es quien dice si ese pago fue aprobado; aquí solo se guarda a qué cobro pertenece.
create or replace function fn_cobro_asociar_pago(p_token text, p_secreto text, p_mp_payment_id text)
returns void language plpgsql security definer set search_path = public as $$
declare v_secreto text := (select valor from secretos where clave = 'cobro_secreto'); c cobros%rowtype;
begin
  if v_secreto is null or p_secreto is distinct from v_secreto then
    raise exception 'Confirmación de cobro no autorizada.';
  end if;
  select * into c from cobros where token = p_token for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if c.estado <> 'PENDIENTE' then raise exception 'El cobro ya no está pendiente.'; end if;
  update cobros set mp_payment_id = p_mp_payment_id where id = c.id;
end $$;

-- ---------- Registrar el pago de un cobro confirmado por Mercado Pago ----------
-- Solo la Edge Function `estado-cobro` conoce el secreto: un trabajador no puede confirmar un pago a mano.
-- El monto que aprobó Mercado Pago debe ser exactamente el del cobro. Es idempotente.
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
  v_pago := fn_registrar_pago(c.prestamo_id, c.monto, 'YAPE');
  perform set_config('app.cobro_ok', 'off', true);

  update cobros set estado = 'REGISTRADO', pago_id = v_pago, mp_payment_id = p_mp_payment_id,
                    registrado_en = now()
   where id = p_cobro;
  return v_pago;
end $$;

-- ---------- Permisos ----------
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table cobros, secretos from anon, authenticated;
    revoke all on function fn_crear_cobro(uuid, numeric), fn_cobro_publico(text), fn_cobro_obtener(uuid),
                           fn_cobro_cancelar(uuid), fn_cobro_registrar(uuid, text, text, numeric),
                           fn_cobro_asociar_pago(text, text, text)
      from public, anon, authenticated;
    grant execute on function fn_crear_cobro(uuid, numeric), fn_cobro_obtener(uuid), fn_cobro_cancelar(uuid),
                              fn_cobro_registrar(uuid, text, text, numeric) to authenticated;
    grant execute on function fn_cobro_publico(text), fn_cobro_asociar_pago(text, text, text) to anon, authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

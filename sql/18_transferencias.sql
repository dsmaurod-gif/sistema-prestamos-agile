-- =====================================================================
-- 18_transferencias.sql — Transferencia / depósito en agente: registro con voucher y confirmación
-- Ejecutar DESPUÉS de 16_pago_con_voucher.sql.
--
-- Proceso:
--   1. El cliente paga por su cuenta (agente o app del banco): es externo al sistema.
--   2. Un trabajador registra la transferencia: N.° de operación, fecha, monto y voucher (JPG/PNG/PDF,
--      obligatorio). El sistema valida el archivo y el número antes de aceptarla.
--   3. Queda PENDIENTE: todavía NO es un pago ni cambia la deuda del cliente.
--   4. Un asesor o administrador la confirma (REALIZADO) contra el estado de cuenta, o la rechaza con
--      un motivo. Al confirmar se registra el pago con la fecha del voucher (sin mora posterior a esa
--      fecha) y ya se puede emitir el comprobante, que incluye los datos y el voucher.
-- El voucher se guarda en la propia base (bytea, máx. voucher_max_kb), sin depender de otro servicio.
-- Los pagos con tarjeta de Mercado Pago (medio TRANSFERENCIA en /pagar) no pasan por aquí.
-- =====================================================================

insert into parametros (clave, valor, nota) values
  ('voucher_max_kb',         '3072', 'Tamaño máximo del voucher de una transferencia (KB)'),
  ('op_agente_min_digitos',  '6',    'N.° de operación de agente: mínimo de dígitos (heurística, solo sugiere el canal)'),
  ('op_agente_max_digitos',  '7',    'N.° de operación de agente: máximo de dígitos (más dígitos = app del banco)'),
  ('op_app_max_digitos',     '12',   'N.° de operación de la app del banco: máximo de dígitos')
on conflict (clave) do nothing;

create table if not exists transferencias (
  id               uuid primary key default gen_random_uuid(),
  prestamo_id      uuid not null references prestamos(id),
  sede_id          int  not null references sedes(id),                 -- sede del préstamo
  monto            numeric(12,2) not null check (monto > 0),
  fecha_operacion  date not null,                                      -- fecha que figura en el voucher
  referencia       text not null,                                      -- N.° de operación
  canal            text not null check (canal in ('AGENTE', 'APP_BANCO', 'OTRO')),
  canal_sugerido   text not null check (canal_sugerido in ('AGENTE', 'APP_BANCO', 'OTRO')),
  estado           text not null default 'PENDIENTE' check (estado in ('PENDIENTE', 'REALIZADO', 'RECHAZADO')),
  voucher          bytea not null,
  voucher_mime     text not null check (voucher_mime in ('image/jpeg', 'image/png', 'application/pdf')),
  voucher_sha256   text not null,
  registrado_por   uuid not null references trabajadores(id),
  registrado_en    timestamptz not null default now(),
  resuelto_por     uuid references trabajadores(id),
  resuelto_en      timestamptz,
  motivo_rechazo   text,
  pago_id          uuid references pagos(id)
);
create index if not exists ix_transferencias_estado on transferencias (estado, sede_id);
create index if not exists ix_transferencias_prestamo on transferencias (prestamo_id);
-- Un mismo N.° de operación o un mismo archivo no se registran dos veces (salvo si la anterior se rechazó)
create unique index if not exists ux_transferencias_referencia on transferencias (lower(referencia)) where estado <> 'RECHAZADO';
create unique index if not exists ux_transferencias_voucher on transferencias (voucher_sha256) where estado <> 'RECHAZADO';

-- Sin acceso directo a la tabla: todo pasa por las funciones de abajo
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table transferencias from anon, authenticated;
  end if;
end $$;

-- ---------- Canal probable según el N.° de operación (heurística, solo una sugerencia) ----------
-- Solo dígitos: pocos dígitos (6-7) suelen ser de un agente; más (8-12), de la app del banco.
-- Con letras o guiones no se puede saber. El trabajador siempre puede corregir el canal.
create or replace function fn_detectar_canal(p_referencia text) returns text
language plpgsql stable set search_path = public as $$
declare
  v_ref text := trim(coalesce(p_referencia, ''));
  v_min int := coalesce(fn_param_num('op_agente_min_digitos'), 6)::int;
  v_agente int := coalesce(fn_param_num('op_agente_max_digitos'), 7)::int;
  v_app int := coalesce(fn_param_num('op_app_max_digitos'), 12)::int;
begin
  if v_ref !~ '^[0-9]+$' then return 'OTRO'; end if;
  if length(v_ref) between v_min and v_agente then return 'AGENTE'; end if;
  if length(v_ref) between v_agente + 1 and v_app then return 'APP_BANCO'; end if;
  return 'OTRO';
end $$;

-- ---------- Validación del archivo del voucher ----------
-- Devuelve el contenido y su tipo real (por los primeros bytes, no por lo que diga el cliente).
create or replace function fn_validar_voucher(p_base64 text, out p_bytes bytea, out p_mime text)
language plpgsql immutable set search_path = public as $$
declare v_max int := coalesce(fn_param_num('voucher_max_kb'), 3072)::int;
begin
  if p_base64 is null or length(p_base64) < 100 then raise exception 'Adjunte el voucher (foto o PDF): es obligatorio.'; end if;
  begin
    p_bytes := decode(regexp_replace(p_base64, '\s', '', 'g'), 'base64');
  exception when others then
    raise exception 'El archivo del voucher no es válido.';
  end;
  if length(p_bytes) > v_max * 1024 then
    raise exception 'El voucher pesa más de % KB.', v_max;
  end if;
  if length(p_bytes) < 1024 then raise exception 'El voucher es demasiado pequeño para ser una imagen o un PDF real.'; end if;
  if substring(p_bytes from 1 for 3) = '\xffd8ff'::bytea then
    p_mime := 'image/jpeg';
    if substring(p_bytes from length(p_bytes) - 1 for 2) <> '\xffd9'::bytea then
      raise exception 'La imagen JPG está incompleta o dañada.';
    end if;
  elsif substring(p_bytes from 1 for 8) = '\x89504e470d0a1a0a'::bytea then
    p_mime := 'image/png';
    if position('\x49454e44'::bytea in substring(p_bytes from greatest(length(p_bytes) - 15, 1))) = 0 then
      raise exception 'La imagen PNG está incompleta o dañada.';
    end if;
  elsif substring(p_bytes from 1 for 5) = '\x255044462d'::bytea then
    p_mime := 'application/pdf';
    if position('\x2525454f46'::bytea in substring(p_bytes from greatest(length(p_bytes) - 1023, 1))) = 0 then
      raise exception 'El PDF está incompleto o dañado.';
    end if;
  else
    raise exception 'El voucher debe ser una imagen JPG o PNG, o un PDF.';
  end if;
end $$;

-- ---------- 1. Registrar la transferencia (queda PENDIENTE) ----------
create or replace function fn_registrar_transferencia(
  p_prestamo uuid, p_monto numeric, p_fecha_operacion date, p_referencia text, p_canal text,
  p_voucher_base64 text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_t trabajadores%rowtype := fn_sesion(); v_p prestamos%rowtype; v_hoy date := fn_fecha_hoy();
  v_ref text := trim(coalesce(p_referencia, ''));
  v_max int := coalesce(fn_param_num('dias_max_voucher'), 7)::int;
  v_bytes bytea; v_mime text; v_hash text; v_ult date; v_total numeric; v_id uuid;
begin
  if p_canal is null or p_canal not in ('AGENTE', 'APP_BANCO', 'OTRO') then
    raise exception 'Indique si el pago fue por agente o por la app del banco.';
  end if;
  if p_monto is null or p_monto <= 0 then raise exception 'El monto debe ser mayor a 0.'; end if;
  if p_monto <> round(p_monto, 2) then raise exception 'El monto debe tener como máximo 2 decimales.'; end if;
  if length(v_ref) < 4 or length(v_ref) > 40 then
    raise exception 'El número de operación debe tener entre 4 y 40 caracteres.';
  end if;
  if v_ref !~ '^[A-Za-z0-9-]+$' then
    raise exception 'El número de operación solo puede tener letras, números y guiones.';
  end if;
  if p_fecha_operacion is null then raise exception 'Ingrese la fecha del pago.'; end if;
  if p_fecha_operacion > v_hoy then raise exception 'La fecha del pago no puede ser futura.'; end if;
  if v_hoy - p_fecha_operacion > v_max then
    raise exception 'El voucher tiene más de % días: no se puede registrar.', v_max;
  end if;

  select * into v_p from prestamos where id = p_prestamo;
  if not found then raise exception 'Préstamo no encontrado.'; end if;
  if v_t.rol = 'ASESOR_SEDE' and v_p.sede_id <> v_t.sede_id then
    raise exception 'Solo puede registrar transferencias de préstamos de su sede.';
  end if;
  if v_p.estado <> 'VIGENTE' then raise exception 'El préstamo ya está cancelado.'; end if;
  if p_fecha_operacion < v_p.fecha_desembolso then raise exception 'La fecha del pago es anterior al desembolso del préstamo.'; end if;
  select max(fecha) into v_ult from pagos where prestamo_id = p_prestamo;
  if v_ult is not null and p_fecha_operacion < v_ult then
    raise exception 'La fecha del pago es anterior al último pago registrado de este préstamo (%).', to_char(v_ult, 'DD/MM/YYYY');
  end if;
  if exists (select 1 from clientes where id = v_p.cliente_id and estado = 'EXTRAJUDICIAL') then
    raise exception 'El cliente está en cobranza judicial (extrajudicial): no se permiten pagos.';
  end if;

  select sum(x.total_pendiente) into v_total from fn_cuotas_prestamo_a(p_prestamo, p_fecha_operacion) x where x.estado <> 'PAGADA';
  if p_monto > coalesce(v_total, 0) then
    raise exception 'El monto (S/ %) supera el total pendiente del préstamo a esa fecha (S/ %).',
      to_char(p_monto, 'FM999,990.00'), to_char(coalesce(v_total, 0), 'FM999,990.00');
  end if;

  select f.p_bytes, f.p_mime into v_bytes, v_mime from fn_validar_voucher(p_voucher_base64) f;
  v_hash := encode(sha256(v_bytes), 'hex');
  if exists (select 1 from transferencias where lower(referencia) = lower(v_ref) and estado <> 'RECHAZADO')
     or exists (select 1 from pagos where medio = 'TRANSFERENCIA' and lower(referencia) = lower(v_ref)) then
    raise exception 'Ya existe una transferencia registrada con el N.° de operación %.', v_ref;
  end if;
  if exists (select 1 from transferencias where voucher_sha256 = v_hash and estado <> 'RECHAZADO') then
    raise exception 'Este mismo voucher ya fue registrado en otra transferencia.';
  end if;

  insert into transferencias (prestamo_id, sede_id, monto, fecha_operacion, referencia, canal, canal_sugerido,
                              voucher, voucher_mime, voucher_sha256, registrado_por)
  values (p_prestamo, v_p.sede_id, p_monto, p_fecha_operacion, v_ref, p_canal, fn_detectar_canal(v_ref),
          v_bytes, v_mime, v_hash, v_t.id)
  returning id into v_id;
  return v_id;
end $$;

-- ---------- Lista (sin el archivo) ----------
create or replace function fn_listar_transferencias(p_estado text default null, p_sede int default null)
returns table (id uuid, prestamo_id uuid, estado text, monto numeric, fecha_operacion date, referencia text,
               canal text, canal_sugerido text, voucher_mime text, cliente text, dni text, sede text,
               registrado_por text, registrado_en timestamptz, resuelto_por text, resuelto_en timestamptz,
               motivo_rechazo text, pago_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion();
begin
  if p_estado is not null and p_estado not in ('PENDIENTE', 'REALIZADO', 'RECHAZADO') then
    raise exception 'Estado no válido.';
  end if;
  return query
  select x.id, x.prestamo_id, x.estado, x.monto, x.fecha_operacion, x.referencia, x.canal, x.canal_sugerido,
         x.voucher_mime, cl.apellidos || ' ' || cl.nombres, cl.dni::text, s.nombre::text,
         tr.nombre::text, x.registrado_en, tv.nombre::text, x.resuelto_en, x.motivo_rechazo, x.pago_id
    from transferencias x
    join prestamos p on p.id = x.prestamo_id
    join clientes cl on cl.id = p.cliente_id
    join sedes s on s.id = x.sede_id
    join trabajadores tr on tr.id = x.registrado_por
    left join trabajadores tv on tv.id = x.resuelto_por
   where (p_estado is null or x.estado = p_estado)
     and (case when v_t.rol = 'ASESOR_SEDE' then x.sede_id = v_t.sede_id else p_sede is null or x.sede_id = p_sede end)
   order by (x.estado = 'PENDIENTE') desc, x.registrado_en desc
   limit 300;
end $$;

-- ---------- Voucher (archivo) de una transferencia ----------
create or replace function fn_voucher_transferencia(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); x transferencias%rowtype;
begin
  select * into x from transferencias where id = p_id;
  if not found then raise exception 'Transferencia no encontrada.'; end if;
  if v_t.rol = 'ASESOR_SEDE' and x.sede_id <> v_t.sede_id then raise exception 'Transferencia de otra sede.'; end if;
  return jsonb_build_object('mime', x.voucher_mime, 'base64', encode(x.voucher, 'base64'));
end $$;

-- ---------- 2. Confirmar (PENDIENTE -> REALIZADO): registra el pago con la fecha del voucher ----------
create or replace function fn_confirmar_transferencia(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); x transferencias%rowtype; v_pago uuid;
begin
  if v_t.rol not in ('ASESOR_GENERAL', 'ADMIN') then
    raise exception 'Solo un asesor o un administrador puede confirmar una transferencia.';
  end if;
  select * into x from transferencias where id = p_id for update;
  if not found then raise exception 'Transferencia no encontrada.'; end if;
  if x.estado <> 'PENDIENTE' then raise exception 'La transferencia ya fue resuelta (%).', lower(x.estado); end if;
  perform set_config('app.transferencia_ok', 'on', true);
  v_pago := fn_registrar_pago(x.prestamo_id, x.monto, 'TRANSFERENCIA', x.fecha_operacion, x.referencia);
  perform set_config('app.transferencia_ok', 'off', true);
  update transferencias set estado = 'REALIZADO', resuelto_por = v_t.id, resuelto_en = now(), pago_id = v_pago
   where id = p_id;
  return v_pago;
end $$;

-- ---------- 3. Rechazar (PENDIENTE -> RECHAZADO) ----------
create or replace function fn_rechazar_transferencia(p_id uuid, p_motivo text) returns void
language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); x transferencias%rowtype; v_m text := trim(coalesce(p_motivo, ''));
begin
  if v_t.rol not in ('ASESOR_GENERAL', 'ADMIN') then
    raise exception 'Solo un asesor o un administrador puede rechazar una transferencia.';
  end if;
  if length(v_m) < 5 then raise exception 'Indique el motivo del rechazo (mínimo 5 caracteres).'; end if;
  select * into x from transferencias where id = p_id for update;
  if not found then raise exception 'Transferencia no encontrada.'; end if;
  if x.estado <> 'PENDIENTE' then raise exception 'La transferencia ya fue resuelta (%).', lower(x.estado); end if;
  update transferencias set estado = 'RECHAZADO', resuelto_por = v_t.id, resuelto_en = now(), motivo_rechazo = v_m
   where id = p_id;
end $$;

-- La tabla no es legible por el rol del usuario: este dato del comprobante sale por una función propia
create or replace function fn_transferencia_de_pago(p_pago uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', x.id, 'canal', x.canal, 'estado', x.estado, 'voucher_mime', x.voucher_mime)
    from transferencias x where x.pago_id = p_pago
$$;

-- ---------- Comprobante: indica la transferencia de origen (el archivo se pide aparte) ----------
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
    'cuotas', pg.cuotas, 'referencia', pg.referencia,
    'transferencia', fn_transferencia_de_pago(pg.id))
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
    revoke all on function fn_detectar_canal(text), fn_validar_voucher(text), fn_transferencia_de_pago(uuid),
      fn_registrar_transferencia(uuid, numeric, date, text, text, text),
      fn_listar_transferencias(text, int), fn_voucher_transferencia(uuid),
      fn_confirmar_transferencia(uuid), fn_rechazar_transferencia(uuid, text)
      from public, anon, authenticated;
    grant execute on function fn_transferencia_de_pago(uuid) to anon, authenticated;
    grant execute on function fn_detectar_canal(text), fn_registrar_transferencia(uuid, numeric, date, text, text, text),
      fn_listar_transferencias(text, int), fn_voucher_transferencia(uuid),
      fn_confirmar_transferencia(uuid), fn_rechazar_transferencia(uuid, text)
      to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

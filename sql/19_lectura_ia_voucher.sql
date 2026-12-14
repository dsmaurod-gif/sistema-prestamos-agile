-- =====================================================================
-- 19_lectura_ia_voucher.sql — Verificación del voucher con IA (Gemini) ANTES de registrar la transferencia
-- Ejecutar DESPUÉS de 18_transferencias.sql.
--
-- Cómo funciona (con `lectura_ia_voucher` = 'on'):
--   1. El trabajador llena monto, fecha y N.° de operación y adjunta el voucher. Aún no se puede registrar.
--   2. Pulsa «Verificar voucher»: la Edge Function `verificar-voucher` manda la imagen a Gemini, que lee monto,
--      fecha, N.° de operación y destinatario. La base los compara con lo que el trabajador ingresó y emite el
--      veredicto (VERIFICADO | REVISAR | SIN_VERIFICAR). Solo el servidor (service_role) puede guardarlo.
--   3. Solo con VERIFICADO se habilita «Registrar pago». La base lo exige: `fn_registrar_transferencia` rechaza el
--      registro si no hay una verificación VERIFICADA, reciente (30 min), sin usar y con exactamente los mismos
--      datos y el mismo archivo. Cambiar un dato o el archivo obliga a verificar de nuevo.
--   4. La transferencia queda PENDIENTE (verificada por IA). Con `ia_confirmacion_automatica` = 'on', hasta
--      `ia_monto_max_auto` soles se confirma sola (REALIZADO, con comprobante); si no, la confirma un asesor.
-- Todo está APAGADO por defecto. La IA solo lee una imagen y no sabe si el dinero llegó: por eso existe el tope de
-- monto, la marca «automática» y la posibilidad de que un asesor revise. Si Gemini no está disponible, se apaga
-- `lectura_ia_voucher` y el registro vuelve a ser el de siempre (confirmación manual).
-- =====================================================================

insert into parametros (clave, valor, nota) values
  ('lectura_ia_voucher',         'off', 'on = el voucher debe verificarse con IA antes de poder registrar la transferencia'),
  ('ia_confirmacion_automatica', 'off', 'on = confirma sola una transferencia VERIFICADA por la IA (hasta ia_monto_max_auto)'),
  ('ia_monto_max_auto',          '500', 'Monto máximo (S/) para confirmar automáticamente'),
  ('ia_confianza_min',           '0.85','Confianza mínima de la lectura (0 a 1) para dar VERIFICADO'),
  ('ia_destinatarios',           '',    'Nombres de las cuentas de la empresa que reciben el pago, separados por ; (ej. Diego Rodriguez;Prestamos Castillo)'),
  ('ia_verificaciones_hora',     '30',  'Máximo de verificaciones con IA por trabajador y hora (controla el gasto)')
on conflict (clave) do nothing;

alter table transferencias add column if not exists ia_veredicto text check (ia_veredicto in ('VERIFICADO', 'REVISAR', 'SIN_VERIFICAR'));
alter table transferencias add column if not exists ia_datos jsonb;
alter table transferencias add column if not exists ia_motivos jsonb not null default '[]'::jsonb;
alter table transferencias add column if not exists ia_en timestamptz;
alter table transferencias add column if not exists confirmada_auto boolean not null default false;

-- Cada verificación pedida desde la pantalla. Vale para UN registro con exactamente estos datos y este archivo.
create table if not exists voucher_verificaciones (
  id               uuid primary key default gen_random_uuid(),
  trabajador_id    uuid not null references trabajadores(id),
  prestamo_id      uuid not null references prestamos(id),
  voucher_sha256   text not null,
  monto            numeric(12,2) not null,
  fecha_operacion  date not null,
  referencia       text not null,
  veredicto        text check (veredicto in ('VERIFICADO', 'REVISAR', 'SIN_VERIFICAR')),   -- null = aún sin resolver
  motivos          jsonb not null default '[]'::jsonb,
  datos            jsonb,
  usada            boolean not null default false,
  creado_en        timestamptz not null default now(),
  resuelto_en      timestamptz
);
create index if not exists ix_voucher_verificaciones_uso on voucher_verificaciones (trabajador_id, creado_en desc);
create index if not exists ix_voucher_verificaciones_sha on voucher_verificaciones (voucher_sha256);

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table voucher_verificaciones from anon, authenticated;
  end if;
end $$;

-- ---------- Texto comparable: sin tildes, mayúsculas ni signos ----------
create or replace function fn_norm_nombre(p_texto text) returns text
language sql immutable set search_path = public as $$
  select trim(regexp_replace(regexp_replace(translate(lower(coalesce(p_texto, '')), 'áéíóúüñ', 'aeiouun'), '[^a-z0-9 ]', ' ', 'g'), '\s+', ' ', 'g'))
$$;

-- ¿El destinatario leído es una de las cuentas de la empresa? Yape muestra el nombre recortado («Yair Vau*») y la IA
-- puede equivocar una letra, así que se comparan las 2 primeras letras de cada palabra. null = no hay lista configurada.
create or replace function fn_destinatario_coincide(p_leido text, p_lista text) returns boolean
language plpgsql immutable set search_path = public as $$
declare t1 text[]; t2 text[]; v_nombre text; i int; ok boolean;
begin
  if trim(coalesce(p_lista, '')) = '' then return null; end if;
  t1 := string_to_array(fn_norm_nombre(p_leido), ' ');
  if coalesce(array_length(t1, 1), 0) = 0 or t1[1] = '' then return false; end if;
  foreach v_nombre in array string_to_array(p_lista, ';') loop
    t2 := string_to_array(fn_norm_nombre(v_nombre), ' ');
    if coalesce(array_length(t2, 1), 0) = 0 or t2[1] = '' then continue; end if;
    ok := array_length(t1, 1) <= array_length(t2, 1);
    if ok then
      for i in 1 .. array_length(t1, 1) loop
        if left(t1[i], least(length(t1[i]), length(t2[i]), 2)) <> left(t2[i], least(length(t1[i]), length(t2[i]), 2)) then
          ok := false; exit;
        end if;
      end loop;
    end if;
    if ok then return true; end if;
  end loop;
  return false;
end $$;

-- ---------- Compara lo que leyó la IA con lo que ingresó el trabajador ----------
-- p_datos: {es_comprobante, tipo, monto, fecha, numero_operacion, destinatario, senales_edicion[], confianza}
create or replace function fn_comparar_lectura(p_datos jsonb, p_monto numeric, p_fecha date, p_ref text) returns jsonb
language plpgsql stable set search_path = public as $$
declare
  v_m jsonb := '[]'::jsonb; v_monto numeric; v_fecha date; v_conf numeric; v_op text; v_lista text; v_coincide boolean;
  v_conf_min numeric := coalesce(fn_param_num('ia_confianza_min'), 0.85);
begin
  if coalesce((p_datos->>'es_comprobante')::boolean, false) is not true then
    v_m := v_m || to_jsonb('La imagen no parece un comprobante de pago.'::text);
  end if;

  v_monto := case when jsonb_typeof(p_datos->'monto') = 'number' then (p_datos->>'monto')::numeric end;
  if v_monto is null then
    v_m := v_m || to_jsonb('No se leyó el monto del voucher.'::text);
  elsif abs(v_monto - p_monto) >= 0.005 then
    v_m := v_m || to_jsonb(format('El monto del voucher (S/ %s) no coincide con el ingresado (S/ %s).',
                                   to_char(v_monto, 'FM999,990.00'), to_char(p_monto, 'FM999,990.00')));
  end if;

  begin v_fecha := (p_datos->>'fecha')::date; exception when others then v_fecha := null; end;
  if v_fecha is null then
    v_m := v_m || to_jsonb('No se leyó la fecha del voucher.'::text);
  elsif v_fecha <> p_fecha then
    v_m := v_m || to_jsonb(format('La fecha del voucher (%s) no coincide con la ingresada (%s).',
                                   to_char(v_fecha, 'DD/MM/YYYY'), to_char(p_fecha, 'DD/MM/YYYY')));
  end if;

  v_op := ltrim(lower(regexp_replace(coalesce(p_datos->>'numero_operacion', ''), '[^A-Za-z0-9]', '', 'g')), '0');
  if v_op = '' then
    v_m := v_m || to_jsonb('No se leyó el número de operación del voucher.'::text);
  elsif v_op <> ltrim(lower(regexp_replace(p_ref, '[^A-Za-z0-9]', '', 'g')), '0') then
    v_m := v_m || to_jsonb(format('El N.° de operación del voucher (%s) no coincide con el ingresado (%s).',
                                   p_datos->>'numero_operacion', p_ref));
  end if;

  v_lista := coalesce((select valor from parametros where clave = 'ia_destinatarios'), '');
  v_coincide := fn_destinatario_coincide(p_datos->>'destinatario', v_lista);
  if v_coincide is null then
    v_m := v_m || to_jsonb('No hay cuentas de la empresa configuradas: no se verificó el destinatario.'::text);
  elsif not v_coincide then
    v_m := v_m || to_jsonb(format('El destinatario del voucher (%s) no es una cuenta de la empresa.', coalesce(p_datos->>'destinatario', 'no se leyó')));
  end if;

  if jsonb_typeof(p_datos->'senales_edicion') = 'array' and jsonb_array_length(p_datos->'senales_edicion') > 0 then
    v_m := v_m || to_jsonb('La IA vio señales de edición: ' || left((p_datos->'senales_edicion')::text, 200));
  end if;

  v_conf := case when jsonb_typeof(p_datos->'confianza') = 'number' then (p_datos->>'confianza')::numeric else 0 end;
  if v_conf < v_conf_min then
    v_m := v_m || to_jsonb(format('Confianza de la lectura baja (%s).', round(v_conf, 2)));
  end if;

  return jsonb_build_object('veredicto', case when jsonb_array_length(v_m) = 0 then 'VERIFICADO' else 'REVISAR' end, 'motivos', v_m);
end $$;

-- ---------- Todas las reglas de una transferencia, sin guardar nada ----------
-- Las usan la verificación previa y el registro, así nunca se verifica algo que luego no se podría registrar.
create or replace function fn_validar_transferencia(
  p_prestamo uuid, p_monto numeric, p_fecha_operacion date, p_referencia text, p_voucher_base64 text,
  out p_sede int, out p_ref text, out p_bytes bytea, out p_mime text, out p_hash text)
language plpgsql security definer set search_path = public as $$
declare
  v_t trabajadores%rowtype := fn_sesion(); v_p prestamos%rowtype; v_hoy date := fn_fecha_hoy();
  v_max int := coalesce(fn_param_num('dias_max_voucher'), 7)::int;
  v_ult date; v_total numeric;
begin
  p_ref := trim(coalesce(p_referencia, ''));
  if p_monto is null or p_monto <= 0 then raise exception 'El monto debe ser mayor a 0.'; end if;
  if p_monto <> round(p_monto, 2) then raise exception 'El monto debe tener como máximo 2 decimales.'; end if;
  if length(p_ref) < 4 or length(p_ref) > 40 then
    raise exception 'El número de operación debe tener entre 4 y 40 caracteres.';
  end if;
  if p_ref !~ '^[A-Za-z0-9-]+$' then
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

  select f.p_bytes, f.p_mime into p_bytes, p_mime from fn_validar_voucher(p_voucher_base64) f;
  p_hash := encode(sha256(p_bytes), 'hex');
  if exists (select 1 from transferencias where lower(referencia) = lower(p_ref) and estado <> 'RECHAZADO')
     or exists (select 1 from pagos where medio = 'TRANSFERENCIA' and lower(referencia) = lower(p_ref)) then
    raise exception 'Ya existe una transferencia registrada con el N.° de operación %.', p_ref;
  end if;
  if exists (select 1 from transferencias where voucher_sha256 = p_hash and estado <> 'RECHAZADO') then
    raise exception 'Este mismo voucher ya fue registrado en otra transferencia.';
  end if;
  p_sede := v_p.sede_id;
end $$;

-- ---------- Configuración que necesita la pantalla ----------
create or replace function fn_config_lectura_ia() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion();
begin
  return jsonb_build_object(
    'activa', coalesce((select valor from parametros where clave = 'lectura_ia_voucher'), 'off') = 'on',
    'automatica', coalesce((select valor from parametros where clave = 'ia_confirmacion_automatica'), 'off') = 'on',
    'monto_max_auto', coalesce(fn_param_num('ia_monto_max_auto'), 0));
end $$;

-- ---------- 1. Pedir una verificación (sesión del trabajador) ----------
-- Valida las mismas reglas que el registro; deja una verificación sin resolver y devuelve su id y el tipo de archivo.
create or replace function fn_preparar_verificacion(
  p_prestamo uuid, p_monto numeric, p_fecha_operacion date, p_referencia text, p_voucher_base64 text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); v record; v_id uuid; v_limite int;
begin
  if coalesce((select valor from parametros where clave = 'lectura_ia_voucher'), 'off') <> 'on' then
    raise exception 'La verificación del voucher con IA no está activa.';
  end if;
  v_limite := coalesce(fn_param_num('ia_verificaciones_hora'), 30)::int;
  if (select count(*) from voucher_verificaciones where trabajador_id = v_t.id and creado_en > now() - interval '1 hour') >= v_limite then
    raise exception 'Superó el máximo de % verificaciones por hora. Intente más tarde.', v_limite;
  end if;
  select * into v from fn_validar_transferencia(p_prestamo, p_monto, p_fecha_operacion, p_referencia, p_voucher_base64);
  insert into voucher_verificaciones (trabajador_id, prestamo_id, voucher_sha256, monto, fecha_operacion, referencia)
  values (v_t.id, p_prestamo, v.p_hash, p_monto, p_fecha_operacion, v.p_ref)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'mime', v.p_mime);
end $$;

-- ---------- 2. Guardar lo leído y emitir el veredicto (SOLO el servidor) ----------
-- p_datos: lo que leyó la IA; p_error: texto si no se pudo leer (entonces p_datos se ignora).
create or replace function fn_resolver_verificacion(p_id uuid, p_datos jsonb, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x voucher_verificaciones%rowtype; v_r jsonb; v_datos jsonb;
begin
  select * into x from voucher_verificaciones where id = p_id for update;
  if not found then raise exception 'Verificación no encontrada.'; end if;
  if x.veredicto is not null then
    return jsonb_build_object('veredicto', x.veredicto, 'motivos', x.motivos, 'datos', x.datos);
  end if;

  if p_error is not null or p_datos is null or jsonb_typeof(p_datos) <> 'object' then
    v_r := jsonb_build_object('veredicto', 'SIN_VERIFICAR',
      'motivos', jsonb_build_array('No se pudo leer el voucher: ' || coalesce(left(p_error, 200), 'sin respuesta') || '.'));
    v_datos := null;
  else
    v_r := fn_comparar_lectura(p_datos, x.monto, x.fecha_operacion, x.referencia);
    v_datos := jsonb_build_object(
      'tipo', p_datos->'tipo', 'banco', p_datos->'banco', 'monto', p_datos->'monto', 'fecha', p_datos->'fecha',
      'hora', p_datos->'hora', 'numero_operacion', p_datos->'numero_operacion',
      'destinatario', p_datos->'destinatario', 'confianza', p_datos->'confianza');
  end if;
  update voucher_verificaciones set veredicto = v_r->>'veredicto', motivos = v_r->'motivos', datos = v_datos, resuelto_en = now()
   where id = p_id;
  return v_r || jsonb_build_object('datos', v_datos);
end $$;

-- ---------- 3. Registrar la transferencia (queda PENDIENTE); con la IA activa exige la verificación ----------
create or replace function fn_registrar_transferencia(
  p_prestamo uuid, p_monto numeric, p_fecha_operacion date, p_referencia text, p_canal text,
  p_voucher_base64 text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_t trabajadores%rowtype := fn_sesion(); v record; v_ver voucher_verificaciones%rowtype; v_id uuid;
  v_ia boolean := coalesce((select valor from parametros where clave = 'lectura_ia_voucher'), 'off') = 'on';
begin
  if p_canal is null or p_canal not in ('AGENTE', 'APP_BANCO', 'OTRO') then
    raise exception 'Indique si el pago fue por agente o por la app del banco.';
  end if;
  select * into v from fn_validar_transferencia(p_prestamo, p_monto, p_fecha_operacion, p_referencia, p_voucher_base64);

  if v_ia then
    select * into v_ver from voucher_verificaciones
     where trabajador_id = v_t.id and voucher_sha256 = v.p_hash and prestamo_id = p_prestamo
       and monto = p_monto and fecha_operacion = p_fecha_operacion and lower(referencia) = lower(v.p_ref)
       and veredicto = 'VERIFICADO' and not usada and creado_en > now() - interval '30 minutes'
     order by creado_en desc limit 1 for update;
    if not found then
      raise exception 'Verifique el voucher antes de registrar el pago: el registro se habilita cuando la IA lo valida.';
    end if;
    update voucher_verificaciones set usada = true where id = v_ver.id;
  end if;

  insert into transferencias (prestamo_id, sede_id, monto, fecha_operacion, referencia, canal, canal_sugerido,
                              voucher, voucher_mime, voucher_sha256, registrado_por,
                              ia_veredicto, ia_datos, ia_motivos, ia_en)
  values (p_prestamo, v.p_sede, p_monto, p_fecha_operacion, v.p_ref, p_canal, fn_detectar_canal(v.p_ref),
          v.p_bytes, v.p_mime, v.p_hash, v_t.id,
          case when v_ia then 'VERIFICADO' end, case when v_ia then v_ver.datos end, '[]'::jsonb, case when v_ia then now() end)
  returning id into v_id;
  return v_id;
end $$;

-- ---------- 4. Confirmación automática (con la sesión de quien registró) ----------
-- Solo actúa si la transferencia quedó VERIFICADA; si no, devuelve null y sigue PENDIENTE para un asesor.
create or replace function fn_confirmar_automatica(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); x transferencias%rowtype; v_pago uuid;
begin
  if coalesce((select valor from parametros where clave = 'ia_confirmacion_automatica'), 'off') <> 'on' then return null; end if;
  select * into x from transferencias where id = p_id for update;
  if not found then raise exception 'Transferencia no encontrada.'; end if;
  if v_t.rol = 'ASESOR_SEDE' and (x.sede_id <> v_t.sede_id or x.registrado_por <> v_t.id) then
    raise exception 'Transferencia de otra sede.';
  end if;
  if x.estado <> 'PENDIENTE' or x.ia_veredicto is distinct from 'VERIFICADO' then return null; end if;
  if x.monto > coalesce(fn_param_num('ia_monto_max_auto'), 0) then return null; end if;
  perform set_config('app.transferencia_ok', 'on', true);
  v_pago := fn_registrar_pago(x.prestamo_id, x.monto, 'TRANSFERENCIA', x.fecha_operacion, x.referencia);
  perform set_config('app.transferencia_ok', 'off', true);
  update transferencias set estado = 'REALIZADO', resuelto_por = v_t.id, resuelto_en = now(), pago_id = v_pago, confirmada_auto = true
   where id = p_id;
  return v_pago;
end $$;

-- ---------- Lista: ahora con el veredicto de la IA ----------
drop function if exists fn_listar_transferencias(text, int);
create or replace function fn_listar_transferencias(p_estado text default null, p_sede int default null)
returns table (id uuid, prestamo_id uuid, estado text, monto numeric, fecha_operacion date, referencia text,
               canal text, canal_sugerido text, voucher_mime text, cliente text, dni text, sede text,
               registrado_por text, registrado_en timestamptz, resuelto_por text, resuelto_en timestamptz,
               motivo_rechazo text, pago_id uuid,
               ia_veredicto text, ia_motivos jsonb, ia_datos jsonb, confirmada_auto boolean)
language plpgsql stable security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion();
begin
  if p_estado is not null and p_estado not in ('PENDIENTE', 'REALIZADO', 'RECHAZADO') then
    raise exception 'Estado no válido.';
  end if;
  return query
  select x.id, x.prestamo_id, x.estado, x.monto, x.fecha_operacion, x.referencia, x.canal, x.canal_sugerido,
         x.voucher_mime, cl.apellidos || ' ' || cl.nombres, cl.dni::text, s.nombre::text,
         tr.nombre::text, x.registrado_en, tv.nombre::text, x.resuelto_en, x.motivo_rechazo, x.pago_id,
         x.ia_veredicto, x.ia_motivos, x.ia_datos, x.confirmada_auto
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

-- El comprobante indica si el pago salió de una verificación automática
create or replace function fn_transferencia_de_pago(p_pago uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', x.id, 'canal', x.canal, 'estado', x.estado, 'voucher_mime', x.voucher_mime,
                            'verificado_ia', x.ia_veredicto = 'VERIFICADO', 'automatica', x.confirmada_auto)
    from transferencias x where x.pago_id = p_pago
$$;

-- ---------- Permisos ----------
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function fn_norm_nombre(text), fn_destinatario_coincide(text, text),
      fn_comparar_lectura(jsonb, numeric, date, text),
      fn_validar_transferencia(uuid, numeric, date, text, text),
      fn_config_lectura_ia(), fn_preparar_verificacion(uuid, numeric, date, text, text),
      fn_resolver_verificacion(uuid, jsonb, text), fn_registrar_transferencia(uuid, numeric, date, text, text, text),
      fn_confirmar_automatica(uuid), fn_listar_transferencias(text, int)
      from public, anon, authenticated;
    grant execute on function fn_config_lectura_ia(), fn_preparar_verificacion(uuid, numeric, date, text, text),
      fn_registrar_transferencia(uuid, numeric, date, text, text, text),
      fn_confirmar_automatica(uuid), fn_listar_transferencias(text, int) to authenticated;
    -- Solo el servidor (Edge Function con la llave de servicio) puede guardar el veredicto
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      grant execute on function fn_resolver_verificacion(uuid, jsonb, text) to service_role;
    end if;
  end if;
end $$;

notify pgrst, 'reload schema';

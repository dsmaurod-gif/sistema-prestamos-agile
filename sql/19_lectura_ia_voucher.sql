-- =====================================================================
-- 19_lectura_ia_voucher.sql — Lectura del voucher con IA (Gemini) y confirmación automática opcional
-- Ejecutar DESPUÉS de 18_transferencias.sql.
--
-- Cómo funciona:
--   1. Se registra la transferencia como siempre (queda PENDIENTE).
--   2. La Edge Function `leer-voucher` manda la imagen a Gemini y recibe monto, fecha, N.° de operación y
--      destinatario. Esos datos los guarda `fn_guardar_lectura_ia`, que SOLO puede llamar el servidor
--      (rol service_role): el navegador no puede inventar un «verificado».
--   3. La base compara lo leído con lo registrado y emite un veredicto:
--        VERIFICADO     todo coincide (monto, fecha, operación, destinatario) y no hay señales de edición
--        REVISAR        se leyó, pero hay diferencias o algo no se pudo comprobar: lo decide una persona
--        SIN_VERIFICAR  no se pudo leer (IA apagada, caída, PDF, error)
--   4. Si `ia_confirmacion_automatica` = 'on', un VERIFICADO de hasta `ia_monto_max_auto` soles se confirma
--      solo (REALIZADO, con comprobante). Todo lo demás sigue la confirmación manual.
-- Todo está APAGADO por defecto. La IA no ve el dinero: solo lee una imagen, y una imagen se puede editar.
-- Por eso la confirmación automática tiene tope de monto, marca «automática» y un asesor puede revisarla.
-- =====================================================================

insert into parametros (clave, valor, nota) values
  ('lectura_ia_voucher',         'off', 'on = lee el voucher con IA al registrar una transferencia'),
  ('ia_confirmacion_automatica', 'off', 'on = confirma sola una transferencia VERIFICADA por la IA (hasta ia_monto_max_auto)'),
  ('ia_monto_max_auto',          '500', 'Monto máximo (S/) para confirmar automáticamente'),
  ('ia_confianza_min',           '0.85','Confianza mínima de la lectura (0 a 1) para dar VERIFICADO'),
  ('ia_destinatarios',           '',    'Nombres de las cuentas de la empresa que reciben el pago, separados por ; (ej. Diego Rodriguez;Prestamos Castillo)')
on conflict (clave) do nothing;

alter table transferencias add column if not exists ia_veredicto text check (ia_veredicto in ('VERIFICADO', 'REVISAR', 'SIN_VERIFICAR'));
alter table transferencias add column if not exists ia_datos jsonb;
alter table transferencias add column if not exists ia_motivos jsonb not null default '[]'::jsonb;
alter table transferencias add column if not exists ia_en timestamptz;
alter table transferencias add column if not exists confirmada_auto boolean not null default false;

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

-- ---------- 1. Lo que necesita la Edge Function (con la sesión del trabajador) ----------
-- null = no hay nada que leer (IA apagada, ya leída, ya resuelta o es un PDF).
create or replace function fn_voucher_para_lectura(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); x transferencias%rowtype;
begin
  if coalesce((select valor from parametros where clave = 'lectura_ia_voucher'), 'off') <> 'on' then return null; end if;
  select * into x from transferencias where id = p_id;
  if not found then raise exception 'Transferencia no encontrada.'; end if;
  if v_t.rol = 'TRABAJADOR' and x.sede_id <> v_t.sede_id then raise exception 'Transferencia de otra sede.'; end if;
  if x.estado <> 'PENDIENTE' or x.ia_en is not null or x.voucher_mime = 'application/pdf' then return null; end if;
  return jsonb_build_object('mime', x.voucher_mime, 'base64', encode(x.voucher, 'base64'));
end $$;

-- ---------- 2. Guardar lo leído y emitir el veredicto (SOLO el servidor) ----------
-- p_datos: {es_comprobante, tipo, monto, fecha, numero_operacion, destinatario, senales_edicion[], confianza}
-- p_error: texto si no se pudo leer (entonces p_datos se ignora).
create or replace function fn_guardar_lectura_ia(p_id uuid, p_datos jsonb, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  x transferencias%rowtype; v_m jsonb := '[]'::jsonb; v_ver text;
  v_monto numeric; v_fecha date; v_conf numeric; v_op text; v_lista text; v_coincide boolean;
  v_conf_min numeric := coalesce(fn_param_num('ia_confianza_min'), 0.85);
begin
  select * into x from transferencias where id = p_id for update;
  if not found then raise exception 'Transferencia no encontrada.'; end if;
  if x.estado <> 'PENDIENTE' or x.ia_en is not null then
    return jsonb_build_object('veredicto', x.ia_veredicto, 'motivos', x.ia_motivos);
  end if;

  if p_error is not null or p_datos is null or jsonb_typeof(p_datos) <> 'object' then
    v_ver := 'SIN_VERIFICAR';
    v_m := jsonb_build_array('No se pudo leer el voucher automáticamente: ' || coalesce(left(p_error, 200), 'sin respuesta') || '.');
    update transferencias set ia_veredicto = v_ver, ia_motivos = v_m, ia_datos = null, ia_en = now() where id = p_id;
    return jsonb_build_object('veredicto', v_ver, 'motivos', v_m);
  end if;

  if coalesce((p_datos->>'es_comprobante')::boolean, false) is not true then
    v_m := v_m || to_jsonb('La imagen no parece un comprobante de pago.'::text);
  end if;

  v_monto := case when jsonb_typeof(p_datos->'monto') = 'number' then (p_datos->>'monto')::numeric end;
  if v_monto is null then
    v_m := v_m || to_jsonb('No se leyó el monto del voucher.'::text);
  elsif abs(v_monto - x.monto) >= 0.005 then
    v_m := v_m || to_jsonb(format('El monto del voucher (S/ %s) no coincide con el registrado (S/ %s).',
                                   to_char(v_monto, 'FM999,990.00'), to_char(x.monto, 'FM999,990.00')));
  end if;

  begin v_fecha := (p_datos->>'fecha')::date; exception when others then v_fecha := null; end;
  if v_fecha is null then
    v_m := v_m || to_jsonb('No se leyó la fecha del voucher.'::text);
  elsif v_fecha <> x.fecha_operacion then
    v_m := v_m || to_jsonb(format('La fecha del voucher (%s) no coincide con la registrada (%s).',
                                   to_char(v_fecha, 'DD/MM/YYYY'), to_char(x.fecha_operacion, 'DD/MM/YYYY')));
  end if;

  v_op := ltrim(lower(regexp_replace(coalesce(p_datos->>'numero_operacion', ''), '[^A-Za-z0-9]', '', 'g')), '0');
  if v_op = '' then
    v_m := v_m || to_jsonb('No se leyó el número de operación del voucher.'::text);
  elsif v_op <> ltrim(lower(regexp_replace(x.referencia, '[^A-Za-z0-9]', '', 'g')), '0') then
    v_m := v_m || to_jsonb(format('El N.° de operación del voucher (%s) no coincide con el registrado (%s).',
                                   p_datos->>'numero_operacion', x.referencia));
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

  v_ver := case when jsonb_array_length(v_m) = 0 then 'VERIFICADO' else 'REVISAR' end;
  update transferencias
     set ia_veredicto = v_ver, ia_motivos = v_m, ia_en = now(),
         ia_datos = jsonb_build_object(
           'tipo', p_datos->'tipo', 'banco', p_datos->'banco', 'monto', p_datos->'monto', 'fecha', p_datos->'fecha',
           'hora', p_datos->'hora', 'numero_operacion', p_datos->'numero_operacion',
           'destinatario', p_datos->'destinatario', 'confianza', p_datos->'confianza')
   where id = p_id;
  return jsonb_build_object('veredicto', v_ver, 'motivos', v_m);
end $$;

-- ---------- 3. Confirmación automática (con la sesión de quien registró) ----------
-- Solo actúa si el veredicto guardado por el servidor es VERIFICADO; si no, devuelve null y sigue PENDIENTE.
create or replace function fn_confirmar_automatica(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); x transferencias%rowtype; v_pago uuid;
begin
  if coalesce((select valor from parametros where clave = 'ia_confirmacion_automatica'), 'off') <> 'on' then return null; end if;
  select * into x from transferencias where id = p_id for update;
  if not found then raise exception 'Transferencia no encontrada.'; end if;
  if v_t.rol = 'TRABAJADOR' and x.sede_id <> v_t.sede_id then raise exception 'Transferencia de otra sede.'; end if;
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
     and (case when v_t.rol = 'TRABAJADOR' then x.sede_id = v_t.sede_id else p_sede is null or x.sede_id = p_sede end)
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
    revoke all on function fn_norm_nombre(text), fn_destinatario_coincide(text, text), fn_voucher_para_lectura(uuid),
      fn_guardar_lectura_ia(uuid, jsonb, text), fn_confirmar_automatica(uuid), fn_listar_transferencias(text, int)
      from public, anon, authenticated;
    grant execute on function fn_voucher_para_lectura(uuid), fn_confirmar_automatica(uuid),
      fn_listar_transferencias(text, int) to authenticated;
    -- Solo el servidor (Edge Function con la llave de servicio) puede guardar el veredicto
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      grant execute on function fn_guardar_lectura_ia(uuid, jsonb, text) to service_role;
    end if;
  end if;
end $$;

notify pgrst, 'reload schema';

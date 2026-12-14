-- =====================================================================
-- 20_transferencia_directa.sql — La transferencia se registra como pago al instante (sin bandeja ni estado pendiente)
-- Ejecutar DESPUÉS de 19_lectura_ia_voucher.sql.
--
-- Proceso:
--   1. El cliente paga por su cuenta (agente o app del banco): es externo al sistema.
--   2. El trabajador abre «Registrar pago», elige Transferencia, ingresa N.° de operación, fecha y monto y adjunta el
--      voucher (JPG, PNG o PDF, obligatorio).
--   3. Con lectura_ia_voucher = 'on', la IA debe verificar el voucher ANTES (sql/19): sin una verificación VERIFICADA,
--      reciente, sin usar y con los mismos datos y el mismo archivo, la base no registra el pago. Si la IA falla, no se
--      puede registrar (se usa otro medio de pago, o se apaga el parámetro). Con 'off' se registra sin verificar.
--   4. El pago queda REGISTRADO de inmediato (con la fecha del voucher: sin mora posterior) y se emite el comprobante
--      con los datos y el voucher. No hay estado pendiente ni confirmación posterior.
-- El voucher se guarda junto al pago (tabla transferencias) para el comprobante y para no repetir un N.° de operación
-- ni el mismo archivo. Los pagos con tarjeta de Mercado Pago (medio TRANSFERENCIA en /pagar) siguen su propio camino.
-- =====================================================================

-- Lo que había quedado pendiente o rechazado con el diseño anterior ya no existe
delete from transferencias where estado <> 'REALIZADO';

drop function if exists fn_confirmar_transferencia(uuid);
drop function if exists fn_rechazar_transferencia(uuid, text);
drop function if exists fn_listar_transferencias(text, int);
drop function if exists fn_confirmar_automatica(uuid);
drop function if exists fn_registrar_transferencia(uuid, numeric, date, text, text, text);

delete from parametros where clave in ('ia_confirmacion_automatica', 'ia_monto_max_auto');
alter table transferencias drop column if exists confirmada_auto;

-- ---------- fn_registrar_pago: una transferencia no entra sin voucher ----------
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
  -- Una transferencia solo entra con su voucher (fn_registrar_pago_transferencia) o por el cobro con tarjeta de Mercado Pago
  if p_medio = 'TRANSFERENCIA' and coalesce(current_setting('app.cobro_ok', true), '') <> 'on'
     and coalesce(current_setting('app.transferencia_ok', true), '') <> 'on' then
    raise exception 'Las transferencias se registran con su voucher: elija Transferencia en «Registrar pago» y adjunte el voucher.';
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
    -- Una transferencia con voucher ya midió los días en fn_validar_transferencia (sql/19)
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

-- ---------- Registrar el pago por transferencia (con la IA activa exige la verificación) ----------
create or replace function fn_registrar_pago_transferencia(
  p_prestamo uuid, p_monto numeric, p_fecha_operacion date, p_referencia text, p_canal text,
  p_voucher_base64 text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_t trabajadores%rowtype := fn_sesion(); v record; v_ver voucher_verificaciones%rowtype; v_pago uuid;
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

  -- Todo en una sola transacción: si el pago no procede (por ejemplo, deudas vencidas por cancelar), la verificación no se gasta
  perform set_config('app.transferencia_ok', 'on', true);
  v_pago := fn_registrar_pago(p_prestamo, p_monto, 'TRANSFERENCIA', p_fecha_operacion, v.p_ref);
  perform set_config('app.transferencia_ok', 'off', true);

  insert into transferencias (prestamo_id, sede_id, monto, fecha_operacion, referencia, canal, canal_sugerido, estado,
                              voucher, voucher_mime, voucher_sha256, registrado_por, resuelto_por, resuelto_en, pago_id,
                              ia_veredicto, ia_datos, ia_motivos, ia_en)
  values (p_prestamo, v.p_sede, p_monto, p_fecha_operacion, v.p_ref, p_canal, fn_detectar_canal(v.p_ref), 'REALIZADO',
          v.p_bytes, v.p_mime, v.p_hash, v_t.id, v_t.id, now(), v_pago,
          case when v_ia then 'VERIFICADO' end, case when v_ia then v_ver.datos end, '[]'::jsonb, case when v_ia then now() end);
  return v_pago;
end $$;

-- ---------- Configuración que necesita la pantalla ----------
-- ---------- Destinatario: por nombre (con variantes) o por número de cuenta / CCI ----------
insert into parametros (clave, valor, nota) values
  ('ia_cuentas', '', 'Números de cuenta y CCI de la empresa que reciben transferencias, separados por ; (el voucher puede mostrarlos completos o solo los últimos dígitos)')
on conflict (clave) do nothing;

-- Nombre: cada palabra leída debe coincidir (2 primeras letras) con una palabra distinta de algún nombre de la lista, en cualquier
-- orden. Así «Diego Rodriguez», «Rodriguez Diego» o «Diego M. Rod*» valen para «Diego Mauricio Rodriguez». Si el nombre
-- configurado tiene 2 o más palabras, lo leído debe tener al menos 2 (un nombre suelto como «Diego» no basta).
create or replace function fn_destinatario_coincide(p_leido text, p_lista text) returns boolean
language plpgsql immutable set search_path = public as $$
declare t1 text[]; t2 text[]; v_nombre text; i int; j int; ok boolean; usado boolean[]; hallado boolean;
begin
  if trim(coalesce(p_lista, '')) = '' then return null; end if;
  t1 := array_remove(string_to_array(fn_norm_nombre(p_leido), ' '), '');
  if coalesce(array_length(t1, 1), 0) = 0 then return false; end if;
  foreach v_nombre in array string_to_array(p_lista, ';') loop
    t2 := array_remove(string_to_array(fn_norm_nombre(v_nombre), ' '), '');
    if coalesce(array_length(t2, 1), 0) = 0 then continue; end if;
    if array_length(t1, 1) > array_length(t2, 1) then continue; end if;
    if array_length(t2, 1) >= 2 and array_length(t1, 1) < 2 then continue; end if;
    usado := array_fill(false, array[array_length(t2, 1)]);
    ok := true;
    for i in 1 .. array_length(t1, 1) loop
      hallado := false;
      for j in 1 .. array_length(t2, 1) loop
        if not usado[j] and left(t1[i], least(length(t1[i]), length(t2[j]), 2)) = left(t2[j], least(length(t1[i]), length(t2[j]), 2)) then
          usado[j] := true; hallado := true; exit;
        end if;
      end loop;
      if not hallado then ok := false; exit; end if;
    end loop;
    if ok then return true; end if;
  end loop;
  return false;
end $$;

-- Cuenta: lo leído (solo dígitos, mínimo 4) debe ser el final de alguna cuenta/CCI configurada (o ser igual).
-- null = no hay cuentas configuradas.
create or replace function fn_cuenta_coincide(p_leido text, p_lista text) returns boolean
language plpgsql immutable set search_path = public as $$
declare v_l text := regexp_replace(coalesce(p_leido, ''), '[^0-9]', '', 'g'); v_c text; v_e text;
begin
  if trim(coalesce(p_lista, '')) = '' then return null; end if;
  if length(v_l) < 4 then return false; end if;
  foreach v_e in array string_to_array(p_lista, ';') loop
    v_c := regexp_replace(v_e, '[^0-9]', '', 'g');
    if length(v_c) >= 4 and right(v_c, length(v_l)) = v_l then return true; end if;
  end loop;
  return false;
end $$;

create or replace function fn_comparar_lectura(p_datos jsonb, p_monto numeric, p_fecha date, p_ref text) returns jsonb
language plpgsql stable set search_path = public as $$
declare
  v_m jsonb := '[]'::jsonb; v_monto numeric; v_fecha date; v_conf numeric; v_op text; v_lista text; v_cuentas text; v_coincide boolean; v_cta boolean;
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
  v_cuentas := coalesce((select valor from parametros where clave = 'ia_cuentas'), '');
  v_coincide := fn_destinatario_coincide(p_datos->>'destinatario', v_lista);
  v_cta := fn_cuenta_coincide(p_datos->>'cuenta_destino', v_cuentas);
  if v_coincide is null and v_cta is null then
    v_m := v_m || to_jsonb('No hay cuentas ni nombres de la empresa configurados: no se verificó el destinatario.'::text);
  elsif not coalesce(v_coincide, false) and not coalesce(v_cta, false) then
    v_m := v_m || to_jsonb(format('El destinatario del voucher (%s) no es una cuenta de la empresa.',
      coalesce(p_datos->>'destinatario', p_datos->>'cuenta_destino', 'no se leyó')));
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

create or replace function fn_config_lectura_ia() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion();
begin
  return jsonb_build_object('activa', coalesce((select valor from parametros where clave = 'lectura_ia_voucher'), 'off') = 'on');
end $$;

-- El comprobante indica si el voucher fue verificado por la IA
create or replace function fn_transferencia_de_pago(p_pago uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', x.id, 'canal', x.canal, 'estado', x.estado, 'voucher_mime', x.voucher_mime,
                            'verificado_ia', x.ia_veredicto = 'VERIFICADO')
    from transferencias x where x.pago_id = p_pago
$$;

-- ---------- Permisos ----------
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function fn_cuenta_coincide(text, text) from public, anon, authenticated;
    revoke all on function fn_registrar_pago_transferencia(uuid, numeric, date, text, text, text), fn_config_lectura_ia()
      from public, anon, authenticated;
    grant execute on function fn_registrar_pago_transferencia(uuid, numeric, date, text, text, text), fn_config_lectura_ia()
      to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

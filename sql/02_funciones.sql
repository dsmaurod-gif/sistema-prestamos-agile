-- =====================================================================
-- 02_funciones.sql  ·  Reglas de negocio dentro de la base de datos
-- Ejecutar después de 01_schema.sql. Re-ejecutable (create or replace).
-- =====================================================================

-- Firmas que cambiaron en la v2 (permite volver a ejecutar este archivo sin errores)
drop function if exists fn_registrar_cliente(text,text,text,text,text,text,boolean,uuid);
drop function if exists fn_registrar_cliente(text,text,text,text,text,text,boolean,uuid,date);
drop function if exists fn_registrar_cliente(text,text,text,text,text,text,boolean,uuid,date,text,text);
drop function if exists fn_aprobar_prestamo(uuid,numeric,int,uuid);
drop function if exists fn_aprobar_prestamo(uuid,numeric,int,uuid,boolean);
drop function if exists fn_aprobar_prestamo(uuid,numeric,int,uuid,boolean,date);
drop function if exists fn_registrar_cliente(text,text,text,text,text,uuid,date);
drop function if exists fn_registrar_pago(uuid,numeric,text,uuid);
drop function if exists fn_reporte_sedes(date,date);
drop function if exists fn_reporte_morosos(int);

-- ---------- Utilitarios ----------
create or replace function fn_param_txt(p_clave text) returns text
language sql stable as $$ select valor from parametros where clave = p_clave $$;

create or replace function fn_param_num(p_clave text) returns numeric
language sql stable as $$ select valor::numeric from parametros where clave = p_clave $$;

-- Fecha "de hoy" del sistema (America/Lima). En modo demo puede simularse
-- con el parámetro 'fecha_referencia' (formato AAAA-MM-DD). Vacío = fecha real.
create or replace function fn_fecha_hoy() returns date
language sql stable as $$
  select coalesce(nullif(fn_param_txt('fecha_referencia'), '')::date,
                  (now() at time zone 'America/Lima')::date)
$$;

-- ---------- Sesión ----------
-- Trabajador activo de la sesión (JWT de Supabase Auth). Las funciones que escriben toman de aquí
-- quién opera y desde qué sede: el navegador no puede indicar otro trabajador.
create or replace function fn_sesion() returns trabajadores
language plpgsql stable security definer set search_path = public as $$
declare v_t trabajadores%rowtype;
begin
  select * into v_t from trabajadores where auth_user_id = auth.uid() and activo;
  if not found then raise exception 'Sesión no válida: inicia sesión con un trabajador activo.'; end if;
  return v_t;
end $$;

-- ---------- Cronograma (HU-08) ----------
-- CUOTA FIJA (sistema francés): todas las cuotas valen lo mismo; con cada pago baja el interés y sube el capital.
-- TEM = (1+TEA)^(dias/360)-1; cuota = M·TEM / (1-(1+TEM)^-n), redondeada a céntimos. El interés de cada mes se
-- cobra sobre el saldo; la última cuota absorbe los céntimos de redondeo (capital = saldo) y deja el saldo en 0.00.
drop function if exists fn_generar_cronograma(numeric,int,date,numeric,text,int);
create or replace function fn_generar_cronograma(p_monto numeric, p_plazo int, p_fecha_desembolso date)
returns table (numero int, fecha_vencimiento date, cuota numeric,
               capital numeric, interes numeric, saldo numeric)
language plpgsql stable as $$
declare
  v_dias  int     := fn_param_num('dias_entre_cuotas')::int;
  v_tem   numeric := power(1 + fn_param_num('tea'), v_dias / 360.0) - 1;
  v_fija  numeric;
  v_saldo numeric := p_monto;
  k int; v_int numeric; v_cap numeric;
begin
  if p_monto is null or p_monto <= 0 then
    raise exception 'El monto debe ser mayor a 0.';
  end if;
  if p_plazo is null or p_plazo < fn_param_num('plazo_min_meses') or p_plazo > fn_param_num('plazo_max_meses') then
    raise exception 'El plazo debe ser de % a % meses.', fn_param_num('plazo_min_meses'), fn_param_num('plazo_max_meses');
  end if;

  v_fija := case when v_tem = 0 then round(p_monto / p_plazo, 2)
                 else round(p_monto * v_tem / (1 - power(1 + v_tem, -p_plazo)), 2) end;

  for k in 1 .. p_plazo loop
    v_int := round(v_saldo * v_tem, 2);
    v_cap := case when k = p_plazo then v_saldo else greatest(least(v_fija - v_int, v_saldo), 0) end;
    v_saldo := v_saldo - v_cap;
    numero := k;
    fecha_vencimiento := p_fecha_desembolso + (v_dias * k);
    cuota := v_cap + v_int;  capital := v_cap;  interes := v_int;  saldo := v_saldo;
    return next;
  end loop;
end $$;

-- ---------- Capital vigente (tope por cliente) ----------
-- El cupo solo se libera al cancelar el préstamo completo: capital vigente = suma de montos de préstamos VIGENTE.
create or replace function fn_capital_vigente(p_cliente uuid) returns numeric
language sql stable as $$
  select coalesce(sum(p.monto), 0) from prestamos p where p.cliente_id = p_cliente and p.estado = 'VIGENTE'
$$;

-- ---------- Estados: Moroso / Extrajudicial (RN-18, RN-20) ----------
-- Se puede llamar para un cliente o para todos (p_cliente = null; tarea diaria).
create or replace function fn_actualizar_estados(p_cliente uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_hoy date := fn_fecha_hoy();
begin
  -- 0) Préstamo con todas sus cuotas pagadas -> CANCELADO (libera todo su cupo)
  update prestamos p set estado = 'CANCELADO'
   where p.estado = 'VIGENTE' and (p_cliente is null or p.cliente_id = p_cliente)
     and not exists (select 1 from cuotas c where c.prestamo_id = p.id and c.estado <> 'PAGADA');

  -- 1) Cuotas pendientes cuyo vencimiento ya pasó (el día de vencimiento aún es "al día")
  update cuotas c set estado = 'VENCIDA'
    from prestamos p
   where c.prestamo_id = p.id and p.estado = 'VIGENTE' and c.estado = 'PENDIENTE'
     and c.fecha_vencimiento < v_hoy
     and (p_cliente is null or p.cliente_id = p_cliente);

  -- 1b) Modo demostración: si la fecha simulada retrocede, una cuota vencida que aún no llega a su
  --     vencimiento y no tiene ningún abono ni mora consolidada vuelve a PENDIENTE. Una cuota con
  --     movimientos no se toca: los pagos registrados no se deshacen.
  update cuotas c set estado = 'PENDIENTE'
    from prestamos p
   where c.prestamo_id = p.id and p.estado = 'VIGENTE' and c.estado = 'VENCIDA'
     and c.fecha_vencimiento >= v_hoy
     and c.pagado = 0 and c.mora_acumulada = 0 and c.mora_pagada = 0
     and (p_cliente is null or p.cliente_id = p_cliente);

  -- 2) Al día -> Moroso (fecha_moroso = día siguiente al vencimiento más antiguo)
  update clientes cl set estado = 'MOROSO',
         fecha_moroso = (select min(c.fecha_vencimiento) + 1
                           from cuotas c join prestamos p on p.id = c.prestamo_id
                          where p.cliente_id = cl.id and p.estado = 'VIGENTE' and c.estado = 'VENCIDA')
   where cl.estado = 'AL_DIA'
     and (p_cliente is null or cl.id = p_cliente)
     and exists (select 1 from cuotas c join prestamos p on p.id = c.prestamo_id
                  where p.cliente_id = cl.id and p.estado = 'VIGENTE' and c.estado = 'VENCIDA');

  -- 2b) Moroso -> Al día: ya no tiene cuotas vencidas (regularizó toda su deuda)
  update clientes cl set estado = 'AL_DIA', fecha_moroso = null
   where cl.estado = 'MOROSO'
     and (p_cliente is null or cl.id = p_cliente)
     and not exists (select 1 from cuotas c join prestamos p on p.id = c.prestamo_id
                      where p.cliente_id = cl.id and c.estado = 'VENCIDA');

  -- 3) Moroso -> Extrajudicial: más de N días (365) sin ningún pago, contados desde
  --    el mayor entre la fecha en que pasó a moroso y su último pago (SUP-06)
  update clientes cl set estado = 'EXTRAJUDICIAL', fecha_extrajudicial = v_hoy
   where cl.estado = 'MOROSO'
     and (p_cliente is null or cl.id = p_cliente)
     and v_hoy - greatest(cl.fecha_moroso,
                          coalesce((select max(pg.fecha)
                                      from pagos pg join prestamos p on p.id = pg.prestamo_id
                                     where p.cliente_id = cl.id), cl.fecha_moroso))
         > fn_param_num('dias_extrajudicial')::int;
end $$;


-- ---------- Mora: 1% diario (requisito 3) ----------
-- Mora devengada de una cuota a la fecha p_hoy:
--   mora ya consolidada + 1% diario sobre el saldo pendiente de la cuota (cuota - pagado)
--   por cada día posterior al vencimiento, a la última consolidación y al congelamiento.
-- Al registrar un pago la mora se consolida hasta ese día; si es una amortización parcial de deuda
-- atrasada, mora_congelada_hasta = fin de mes: no corre mora nueva hasta el día 1 del mes siguiente,
-- y desde entonces se calcula sobre el saldo restante (el saldo ya refleja lo amortizado).
drop function if exists fn_mora(numeric,date,date);
create or replace function fn_mora_cuota(c cuotas, p_hoy date) returns numeric
language sql stable as $$
  select c.mora_acumulada
       + round((c.cuota - c.pagado) * fn_param_num('mora_diaria')
               * greatest(p_hoy - greatest(c.fecha_vencimiento,
                                           coalesce(c.mora_calculada_hasta, c.fecha_vencimiento),
                                           coalesce(c.mora_congelada_hasta, c.fecha_vencimiento)), 0), 2)
$$;

-- Cuotas de un préstamo con lo que falta pagar a la fecha del sistema (no modifica nada).
create or replace function fn_cuotas_prestamo(p_prestamo uuid)
returns table (id uuid, numero int, fecha_vencimiento date, cuota numeric, capital numeric,
               interes numeric, saldo numeric, estado text, fecha_pago date, pagado numeric,
               saldo_cuota numeric, mora numeric, mora_pagada numeric, mora_pendiente numeric,
               total_pendiente numeric, dias_atraso int, mora_congelada_hasta date)
language sql stable as $$
  select c.id, c.numero, c.fecha_vencimiento, c.cuota, c.capital, c.interes, c.saldo, c.estado, c.fecha_pago,
         c.pagado, c.cuota - c.pagado, m.mora, c.mora_pagada, m.mora - c.mora_pagada,
         c.cuota - c.pagado + m.mora - c.mora_pagada,
         case when c.estado = 'PAGADA' then 0 else greatest(fn_fecha_hoy() - c.fecha_vencimiento, 0) end,
         c.mora_congelada_hasta
    from cuotas c
    cross join lateral (select case when c.estado = 'PAGADA' then c.mora_pagada
                                    else fn_mora_cuota(c, fn_fecha_hoy()) end as mora) m
   where c.prestamo_id = p_prestamo
   order by c.numero
$$;

-- Deuda vencida de un cliente (sin actualizar estados; ver fn_deuda_cliente)
create or replace function fn_deuda_calc(p_cliente uuid)
returns table (cuotas_vencidas int, deuda_vencida numeric, mora numeric,
               total_a_regularizar numeric, dias_atraso int, vencimiento_mas_antiguo date)
language sql stable as $$
  select count(*)::int, coalesce(sum(x.saldo_cuota),0), coalesce(sum(x.mora_pendiente),0),
         coalesce(sum(x.total_pendiente),0), coalesce(max(x.dias_atraso),0)::int, min(x.fecha_vencimiento)
    from prestamos p cross join lateral fn_cuotas_prestamo(p.id) x
   where p.cliente_id = p_cliente and p.estado = 'VIGENTE' and x.estado = 'VENCIDA'
$$;

create or replace function fn_deuda_cliente(p_cliente uuid)
returns table (cuotas_vencidas int, deuda_vencida numeric, mora numeric,
               total_a_regularizar numeric, dias_atraso int, vencimiento_mas_antiguo date)
language plpgsql security definer set search_path = public as $$
begin
  perform fn_actualizar_estados(p_cliente);
  return query select * from fn_deuda_calc(p_cliente);
end $$;

-- ---------- Registrar cliente (HU-03, HU-04) ----------
drop function if exists fn_registrar_cliente(text,text,text,text,text,date);
create or replace function fn_registrar_cliente(
  p_dni text, p_nombres text, p_apellidos text, p_telefono text, p_direccion text, p_dni_caducidad date,
  p_verificado boolean default false, p_ruc text default null, p_razon_social text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); v_id uuid; v_existe uuid;
        v_ruc text := nullif(trim(p_ruc), '');
        v_rs  text := nullif(upper(regexp_replace(trim(coalesce(p_razon_social,'')), '\s+', ' ', 'g')), '');
begin

  if p_dni is null or p_dni !~ '^[0-9]{8}$' then
    raise exception 'El DNI debe tener exactamente 8 dígitos numéricos.';
  end if;
  if p_dni_caducidad is null then
    raise exception 'Debe indicar la fecha de caducidad del DNI.';
  end if;
  if p_dni_caducidad < fn_fecha_hoy() then
    raise exception 'El DNI no está vigente (caducó el %).', to_char(p_dni_caducidad, 'DD/MM/YYYY');
  end if;

  -- RUC opcional: el cliente se sigue identificando por DNI (el RUC no sustituye al DNI)
  if v_ruc is not null then
    if v_ruc !~ '^[0-9]{11}$' then
      raise exception 'El RUC debe tener exactamente 11 dígitos numéricos.';
    end if;
    if v_ruc !~ '^(10|20)' then
      raise exception 'El RUC debe empezar con 10 (persona natural) o 20 (persona jurídica).';
    end if;
    if v_rs is null then
      raise exception 'Con RUC debe indicar la razón social.';
    end if;
  elsif v_rs is not null then
    raise exception 'La razón social solo se registra junto con el RUC.';
  end if;

  select id into v_existe from clientes where dni = p_dni;
  if found then raise exception 'Ya existe un cliente registrado con el DNI %.', p_dni; end if;

  insert into clientes (dni, dni_caducidad, nombres, apellidos, telefono, direccion, nombre_verificado,
                        ruc, razon_social, sede_registro_id, creado_por)
  values (p_dni, p_dni_caducidad,
          upper(regexp_replace(trim(p_nombres),   '\s+', ' ', 'g')),
          upper(regexp_replace(trim(p_apellidos), '\s+', ' ', 'g')),
          trim(p_telefono), nullif(trim(p_direccion), ''), coalesce(p_verificado, false),
          v_ruc, v_rs, v_t.sede_id, v_t.id)
  returning id into v_id;

  return v_id;
end $$;

-- ---------- Evaluar solicitud + informe (HU-06) y aprobar (HU-07) ----------
-- fn_evaluar_prestamo no crea nada; fn_aprobar_prestamo la usa para revalidar antes de insertar.
-- p_fecha_desembolso: puede ser un día pasado (préstamo otorgado antes de registrarlo); nunca futuro.
drop function if exists fn_evaluar_prestamo(uuid,numeric,int);
create or replace function fn_evaluar_prestamo(p_cliente uuid, p_monto numeric, p_plazo int,
                                               p_fecha_desembolso date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_fecha date := coalesce(p_fecha_desembolso, fn_fecha_hoy());
  v_cl clientes%rowtype;
  v_tope numeric := fn_param_num('tope_capital');
  v_vig numeric; v_disp numeric;
  v_mot text[] := '{}';
  v_pmin int := fn_param_num('plazo_min_meses')::int;
  v_pmax int := fn_param_num('plazo_max_meses')::int;
  v_venc date; v_primera numeric; v_total numeric; v_int numeric; v_fecha1 date;
begin
  select * into v_cl from clientes where id = p_cliente;
  if not found then raise exception 'Cliente no encontrado.'; end if;

  perform fn_actualizar_estados(p_cliente);
  select * into v_cl from clientes where id = p_cliente;

  v_vig  := fn_capital_vigente(p_cliente);
  v_disp := greatest(v_tope - v_vig, 0);

  if v_cl.estado = 'MOROSO' then
    select min(c.fecha_vencimiento) into v_venc
      from cuotas c join prestamos p on p.id = c.prestamo_id
     where p.cliente_id = p_cliente and c.estado = 'VENCIDA';
    v_mot := v_mot || format('El cliente está MOROSO (cuota vencida el %s, %s días de atraso): no se otorgan nuevos préstamos aunque tenga saldo disponible.', to_char(v_venc, 'DD/MM/YYYY'), fn_fecha_hoy() - v_venc);
  elsif v_cl.estado = 'EXTRAJUDICIAL' then
    v_mot := v_mot || 'El cliente está EXTRAJUDICIAL: su cobranza fue derivada a una empresa externa y no accede a nuevos créditos.'::text;
  end if;

  if v_cl.dni_caducidad < fn_fecha_hoy() then
    v_mot := v_mot || format('El DNI del cliente no está vigente (caducó el %s).', to_char(v_cl.dni_caducidad, 'DD/MM/YYYY'));
  end if;

  if p_monto is null or p_monto <= 0 then
    v_mot := v_mot || 'El monto debe ser mayor a 0.'::text;
  elsif p_monto <> round(p_monto, 2) then
    v_mot := v_mot || 'El monto debe tener como máximo 2 decimales.'::text;
  elsif p_monto > v_disp then
    v_mot := v_mot || format('El monto (S/ %s) supera el disponible del cliente. Capital vigente: S/ %s; tope: S/ %s; monto máximo que podría solicitar: S/ %s.',
                             to_char(p_monto,'FM999,990.00'), to_char(v_vig,'FM999,990.00'),
                             to_char(v_tope,'FM999,990.00'), to_char(v_disp,'FM999,990.00'));
  end if;

  if p_plazo is null or p_plazo < v_pmin or p_plazo > v_pmax then
    v_mot := v_mot || format('El plazo debe ser un número entero de %s a %s meses.', v_pmin, v_pmax);
  end if;

  if v_fecha > fn_fecha_hoy() then
    v_mot := v_mot || format('La fecha de desembolso (%s) no puede ser futura.', to_char(v_fecha, 'DD/MM/YYYY'));
  elsif v_fecha < date '2000-01-01' then
    v_mot := v_mot || 'La fecha de desembolso no puede ser anterior al 01/01/2000.'::text;
  end if;

  if cardinality(v_mot) = 0 then
    select min(g.cuota) filter (where g.numero = 1), sum(g.cuota), sum(g.interes), min(g.fecha_vencimiento)
      into v_primera, v_total, v_int, v_fecha1
      from fn_generar_cronograma(p_monto, p_plazo, v_fecha) g;
  end if;

  return jsonb_build_object(
    'aprobable',        cardinality(v_mot) = 0,
    'motivos',          to_jsonb(v_mot),
    'estado_cliente',   v_cl.estado,
    'capital_vigente',  v_vig,
    'disponible',       v_disp,
    'monto_maximo',     case when v_cl.estado = 'AL_DIA' then v_disp else 0 end,
    'primera_cuota',    v_primera,
    'total_a_pagar',    v_total,
    'total_intereses',  v_int,
    'primer_vencimiento', v_fecha1);
end $$;


create or replace function fn_aprobar_prestamo(
  p_cliente uuid, p_monto numeric, p_plazo int, p_cliente_conforme boolean,
  p_fecha_desembolso date default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); v_eval jsonb; v_id uuid; v_fecha date := coalesce(p_fecha_desembolso, fn_fecha_hoy());
begin
  -- RN-26: una vez aprobado no hay vuelta atrás; el trabajador confirma solo con el cliente conforme y firmado
  if p_cliente_conforme is distinct from true then
    raise exception 'Debe confirmar que el cliente está conforme y firmó el contrato: una vez aprobado, el préstamo no puede anularse.';
  end if;

  perform 1 from clientes where id = p_cliente for update;
  if not found then raise exception 'Cliente no encontrado.'; end if;

  v_eval := fn_evaluar_prestamo(p_cliente, p_monto, p_plazo, v_fecha);
  if not (v_eval->>'aprobable')::boolean then
    raise exception 'Préstamo rechazado: %',
      (select string_agg(m, ' | ') from jsonb_array_elements_text(v_eval->'motivos') m);
  end if;

  insert into prestamos (cliente_id, sede_id, trabajador_id, monto, plazo_meses, tea, fecha_desembolso)
  values (p_cliente, v_t.sede_id, v_t.id, p_monto, p_plazo,
          fn_param_num('tea'), v_fecha)
  returning id into v_id;

  insert into cuotas (prestamo_id, numero, fecha_vencimiento, cuota, capital, interes, saldo)
  select v_id, g.numero, g.fecha_vencimiento, g.cuota, g.capital, g.interes, g.saldo
    from fn_generar_cronograma(p_monto, p_plazo, v_fecha) g;

  -- Con fecha pasada, las cuotas cuyo vencimiento ya pasó quedan VENCIDAS desde ahora
  perform fn_actualizar_estados(p_cliente);

  return v_id;
end $$;

-- ---------- Registrar pago (requisito 4) ----------
-- Aplica el monto a la deuda más antigua primero (prelación) y, dentro de cada cuota, a la mora,
-- luego al interés y luego al capital. PAGO_TOTAL si cubre lo exigible (todas las cuotas vencidas
-- con su mora o, si no hay vencidas, la próxima cuota); si no, AMORTIZACION.
create or replace function fn_registrar_pago(p_prestamo uuid, p_monto numeric, p_medio text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_t trabajadores%rowtype := fn_sesion(); v_p prestamos%rowtype; v_hoy date := fn_fecha_hoy();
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

  select * into v_p from prestamos where id = p_prestamo for update;
  if not found then raise exception 'Préstamo no encontrado.'; end if;
  if v_p.estado <> 'VIGENTE' then raise exception 'El préstamo ya está cancelado.'; end if;
  perform fn_actualizar_estados(v_p.cliente_id);
  -- Cobranza judicial: un cliente EXTRAJUDICIAL ya no puede pagar (se revisa después de actualizar estados)
  if exists (select 1 from clientes where id = v_p.cliente_id and estado = 'EXTRAJUDICIAL') then
    raise exception 'El cliente está en cobranza judicial (extrajudicial): no se permiten pagos.';
  end if;

  select sum(x.total_pendiente), bool_or(x.estado = 'VENCIDA') into v_total, v_habia_vencidas
    from fn_cuotas_prestamo(p_prestamo) x where x.estado <> 'PAGADA';
  if p_monto > v_total then
    raise exception 'El monto (S/ %) supera el total pendiente del préstamo (S/ %).',
      to_char(p_monto, 'FM999,990.00'), to_char(v_total, 'FM999,990.00');
  end if;
  if v_habia_vencidas then
    select sum(x.total_pendiente) into v_exigible from fn_cuotas_prestamo(p_prestamo) x where x.estado = 'VENCIDA';
  else
    select x.total_pendiente into v_exigible from fn_cuotas_prestamo(p_prestamo) x
     where x.estado <> 'PAGADA' order by x.numero limit 1;
  end if;

  for c in select * from cuotas where prestamo_id = p_prestamo and estado <> 'PAGADA' order by numero for update loop
    exit when v_resto <= 0;
    -- Consolida la mora devengada hasta hoy antes de aplicar el abono
    v_mora := fn_mora_cuota(c, v_hoy);
    if v_hoy > c.fecha_vencimiento then
      c.mora_acumulada := v_mora;
      c.mora_calculada_hasta := v_hoy;
    end if;
    a_mora := least(v_resto, v_mora - c.mora_pagada);               v_resto := v_resto - a_mora;
    a_int  := least(v_resto, greatest(c.interes - c.pagado, 0));    v_resto := v_resto - a_int;
    a_cap  := least(v_resto, c.cuota - c.pagado - greatest(c.interes - c.pagado, 0)); v_resto := v_resto - a_cap;

    c.mora_pagada := c.mora_pagada + a_mora;
    c.pagado := c.pagado + a_int + a_cap;
    if c.pagado = c.cuota and c.mora_pagada = c.mora_acumulada then
      c.estado := 'PAGADA';  c.fecha_pago := v_hoy;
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
    update cuotas set mora_congelada_hasta = (date_trunc('month', v_hoy) + interval '1 month - 1 day')::date
     where prestamo_id = p_prestamo and estado = 'VENCIDA';
  end if;

  select coalesce(sum(x.total_pendiente), 0) into v_saldo
    from fn_cuotas_prestamo(p_prestamo) x where x.estado <> 'PAGADA';

  insert into pagos (prestamo_id, trabajador_id, sede_id, fecha, tipo, medio, monto,
                     capital, interes, mora, saldo_pendiente, cuotas)
  values (p_prestamo, v_t.id, v_t.sede_id, v_hoy,
          case when p_monto >= v_exigible then 'PAGO_TOTAL' else 'AMORTIZACION' end,
          p_medio, p_monto, t_cap, t_int, t_mora, v_saldo, v_detalle)
  returning id into v_id;

  -- CANCELADO si ya no queda nada; MOROSO -> AL_DIA si ya no tiene cuotas vencidas
  perform fn_actualizar_estados(v_p.cliente_id);
  return v_id;
end $$;

-- Datos del comprobante de un pago (requisito 4.2), listo para imprimir.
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
    'cuotas', pg.cuotas)
    from pagos pg
    join prestamos p     on p.id = pg.prestamo_id
    join clientes cl     on cl.id = p.cliente_id
    join sedes s         on s.id = pg.sede_id
    join trabajadores t  on t.id = pg.trabajador_id
   where pg.id = p_pago
$$;

-- ---------- Protecciones (inmutabilidad) ----------
drop trigger if exists trg_cliente_inmutable on clientes;
-- ---------- Cartera operativa de /inicio por mes (requisitos 1 y 2 + navegación Anterior / Siguiente) ----------
-- Mes elegido (p_mes, cualquier día del mes; por defecto el actual). Dos bloques de préstamos VIGENTE de
-- clientes no EXTRAJUDICIAL:
--   MES:    préstamo sin cuotas vencidas con una cuota que vence en ese mes y sigue SIN PAGAR. Si la cuota del
--           mes ya está pagada (aunque fuera por adelantado) no hay nada que cobrar y no aparece: se ve en Pagados.
--           Se mira el préstamo, no el cliente: si el cliente es MOROSO por otro préstamo, este igual aparece.
--   MOROSO: con al menos una cuota VENCIDA a hoy; aparece en todos los meses.
-- Quedan fuera los CANCELADO, los judiciales y otras sedes.
-- Color: ROJO (moroso) > AMARILLO (vence hoy) > VERDE (resto de la semana lun-dom) > NEUTRO (resto del mes).
--        Amarillo y verde solo existen en el mes actual; en los demás meses todo es NEUTRO (vigente).
-- Los estados se calculan con la fecha de hoy, no con la del mes que se mira.
-- Sede: la del usuario por defecto; cualquier rol puede pedir otra (p_sede) o todas (p_todas).
drop function if exists fn_cartera_inicio(int, boolean);
create or replace function fn_cartera_inicio(p_sede int default null, p_todas boolean default false, p_mes date default null)
returns table (bloque text, color text, prestamo_id uuid, cliente_id uuid, dni text, nombres text,
               apellidos text, sede_id int, sede text, cuota_numero int, fecha_vencimiento date,
               dias_atraso int, monto_exigible numeric)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_t trabajadores%rowtype := fn_sesion();
  v_hoy date := fn_fecha_hoy();
  v_fin_semana date := (date_trunc('week', v_hoy) + interval '6 day')::date;
  v_ini date := date_trunc('month', coalesce(p_mes, v_hoy))::date;
  v_fin_mes date := (v_ini + interval '1 month - 1 day')::date;
  v_actual boolean := v_ini = date_trunc('month', v_hoy)::date;
  v_todas boolean := coalesce(p_todas, false);
  v_sede int := coalesce(p_sede, v_t.sede_id);
begin
  -- Cualquier asesor puede ver la cartera de su sede, de otra o de todas (p_sede / p_todas).
  perform fn_actualizar_estados();

  return query
  with pendientes as (
    select p.id as prestamo_id, p.cliente_id, cl.dni, cl.nombres, cl.apellidos,
           p.sede_id, s.nombre as sede, x.numero, x.fecha_vencimiento, x.estado, x.total_pendiente, x.dias_atraso
      from prestamos p
      join clientes cl on cl.id = p.cliente_id
      join sedes s on s.id = p.sede_id
      cross join lateral fn_cuotas_prestamo(p.id) x
     where p.estado = 'VIGENTE' and cl.estado <> 'EXTRAJUDICIAL' and x.estado <> 'PAGADA'
       and (v_todas or p.sede_id = v_sede)
  ), morosos as (
    select 'MOROSO'::text, 'ROJO'::text, prestamo_id, cliente_id, dni, nombres, apellidos, sede_id, sede,
           min(numero), min(fecha_vencimiento), max(dias_atraso), sum(total_pendiente)
      from pendientes where estado = 'VENCIDA'
     group by prestamo_id, cliente_id, dni, nombres, apellidos, sede_id, sede
  ), proximas as (
    select distinct on (prestamo_id) *
      from pendientes
     where prestamo_id not in (select m.prestamo_id from morosos m)
       and fecha_vencimiento between v_ini and v_fin_mes
     order by prestamo_id, numero
  )
  select r.bloque, r.color, r.prestamo_id, r.cliente_id, r.dni::text, r.nombres::text, r.apellidos::text,
         r.sede_id::int, r.sede::text, r.cuota_numero::int, r.fecha_vencimiento, r.dias_atraso::int,
         r.monto_exigible::numeric
    from (
    select 'MES'::text,
           case when not v_actual then 'NEUTRO'
                when fecha_vencimiento = v_hoy then 'AMARILLO'
                when fecha_vencimiento <= v_fin_semana then 'VERDE'
                else 'NEUTRO' end,
           prestamo_id, cliente_id, dni, nombres, apellidos, sede_id, sede,
           numero, fecha_vencimiento, 0, total_pendiente
      from proximas
    union all
    select * from morosos
  ) r (bloque, color, prestamo_id, cliente_id, dni, nombres, apellidos, sede_id, sede,
       cuota_numero, fecha_vencimiento, dias_atraso, monto_exigible)
  order by r.bloque, r.fecha_vencimiento, r.dias_atraso desc, r.apellidos;
end $$;

-- ---------- Historial /prestamos con filtros ("Ver más", requisito 1.4) ----------
-- Estado de cartera: PAGADO (préstamo CANCELADO), JUDICIAL (cliente EXTRAJUDICIAL),
-- MOROSO (alguna cuota VENCIDA) o VIGENTE. Fechas: por desembolso o por vencimiento de alguna cuota.
create or replace function fn_buscar_prestamos(
  p_cliente uuid default null, p_estado text default null, p_sede int default null,
  p_tipo_fecha text default 'DESEMBOLSO', p_desde date default null, p_hasta date default null,
  p_limite int default 200)
returns table (id uuid, cliente_id uuid, dni text, nombres text, apellidos text, sede_id int, sede text,
               monto numeric, plazo_meses int, fecha_desembolso date, estado text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform fn_sesion();
  if p_estado is not null and p_estado not in ('VIGENTE','MOROSO','PAGADO','JUDICIAL') then
    raise exception 'Estado no válido: use VIGENTE, MOROSO, PAGADO o JUDICIAL.';
  end if;
  if coalesce(p_tipo_fecha, 'DESEMBOLSO') not in ('DESEMBOLSO','VENCIMIENTO') then
    raise exception 'El tipo de fecha debe ser DESEMBOLSO o VENCIMIENTO.';
  end if;
  if p_desde > p_hasta then raise exception 'La fecha "desde" no puede ser posterior a "hasta".'; end if;
  perform fn_actualizar_estados();

  return query
  select p.id, p.cliente_id, cl.dni::text, cl.nombres::text, cl.apellidos::text, p.sede_id::int, s.nombre::text,
         p.monto, p.plazo_meses::int, p.fecha_desembolso, e.estado
    from prestamos p
    join clientes cl on cl.id = p.cliente_id
    join sedes s on s.id = p.sede_id
    cross join lateral (select case
        when p.estado = 'CANCELADO' then 'PAGADO'
        when cl.estado = 'EXTRAJUDICIAL' then 'JUDICIAL'
        when exists (select 1 from cuotas c where c.prestamo_id = p.id and c.estado = 'VENCIDA') then 'MOROSO'
        else 'VIGENTE' end as estado) e
   where (p_cliente is null or p.cliente_id = p_cliente)
     and (p_estado is null or e.estado = p_estado)
     and (p_sede is null or p.sede_id = p_sede)
     and (case when coalesce(p_tipo_fecha, 'DESEMBOLSO') = 'DESEMBOLSO'
               then (p_desde is null or p.fecha_desembolso >= p_desde)
                and (p_hasta is null or p.fecha_desembolso <= p_hasta)
               else exists (select 1 from cuotas c where c.prestamo_id = p.id
                               and (p_desde is null or c.fecha_vencimiento >= p_desde)
                               and (p_hasta is null or c.fecha_vencimiento <= p_hasta)) end)
   order by p.fecha_desembolso desc, p.creado_en desc
   limit greatest(coalesce(p_limite, 200), 1);
end $$;

-- Un cliente verificado en RENIEC no puede cambiar de nombre ni de DNI
create or replace function tg_cliente_inmutable() returns trigger language plpgsql as $$
begin
  if old.nombre_verificado and (new.nombres is distinct from old.nombres
        or new.apellidos is distinct from old.apellidos or new.dni is distinct from old.dni) then
    raise exception 'El nombre y el DNI de un cliente verificado no pueden modificarse.';
  end if;
  return new;
end $$;
drop trigger if exists trg_cliente_inmutable on clientes;
create trigger trg_cliente_inmutable before update on clientes
  for each row execute function tg_cliente_inmutable();

create or replace function tg_prestamo_inmutable() returns trigger language plpgsql as $$
begin
  if new.monto <> old.monto or new.plazo_meses <> old.plazo_meses or new.tea <> old.tea
     or new.fecha_desembolso <> old.fecha_desembolso
     or new.cliente_id <> old.cliente_id then
    raise exception 'Un préstamo aprobado no puede modificarse (monto, plazo, tasa o fechas).';
  end if;
  return new;
end $$;
drop trigger if exists trg_prestamo_inmutable on prestamos;
create trigger trg_prestamo_inmutable before update on prestamos
  for each row execute function tg_prestamo_inmutable();

create or replace function tg_cuota_inmutable() returns trigger language plpgsql as $$
begin
  if new.cuota <> old.cuota or new.capital <> old.capital or new.interes <> old.interes
     or new.saldo <> old.saldo or new.fecha_vencimiento <> old.fecha_vencimiento or new.numero <> old.numero then
    raise exception 'El cronograma de un préstamo aprobado no puede modificarse.';
  end if;
  return new;
end $$;
drop trigger if exists trg_cuota_inmutable on cuotas;
create trigger trg_cuota_inmutable before update on cuotas
  for each row execute function tg_cuota_inmutable();

drop trigger if exists trg_cliente_estado_bitacora on clientes;
drop function if exists tg_cliente_estado_bitacora();
drop function if exists fn_evaluar_prestamo_calc(uuid,numeric,int);
drop table if exists bitacora;
drop function if exists tg_bitacora_inmutable();

-- ---------- Modo demostración: fecha simulada (solo ADMIN) ----------
create or replace function fn_fijar_fecha_referencia(p_fecha text) returns text
language plpgsql security definer set search_path = public as $$
declare v_t trabajadores%rowtype := fn_sesion(); v_valor text := coalesce(trim(p_fecha), '');
begin
  if v_t.rol <> 'ADMIN' then raise exception 'Solo un administrador puede cambiar la fecha del sistema.'; end if;
  if v_valor <> '' then
    if v_valor !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'La fecha simulada debe tener el formato AAAA-MM-DD.'; end if;
    if v_valor::date not between date '2000-01-01' and date '2100-12-31' then
      raise exception 'La fecha simulada debe estar entre el 01/01/2000 y el 31/12/2100.';
    end if;
  end if;
  update parametros set valor = v_valor where clave = 'fecha_referencia';
  return v_valor;
end $$;

-- ---------- Permisos (Supabase: roles anon y authenticated) ----------
-- La llave pública viaja en el JavaScript del sitio: sin sesión (anon) no se accede a nada.
-- Con sesión (authenticated) se puede leer; toda escritura pasa por las funciones SECURITY DEFINER,
-- que validan las reglas y toman al trabajador de la sesión.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all tables    in schema public from anon, authenticated;
    revoke all on all sequences in schema public from anon, authenticated;
    revoke all on all functions in schema public from public, anon, authenticated;
    grant select on all tables in schema public to authenticated;
    -- Las funciones de solo lectura corren con los permisos de quien llama (sin escritura) y las que
    -- escriben validan la sesión: authenticated puede ejecutar todas.
    grant execute on all functions in schema public to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

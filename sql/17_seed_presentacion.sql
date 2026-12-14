-- =====================================================================
-- 17_seed_presentacion.sql  ·  Clientes y préstamos de demostración para la presentación del LUNES 14/12/2026
-- Se ejecuta en el SQL Editor de Supabase, después de 01-05 y 16_pago_con_voucher.sql (y de 13/14/15 si se usan).
--
-- Es ADITIVO y RE-EJECUTABLE: solo toca los clientes con DNI 8000xxxx (los suyos). No borra los datos reales
-- ni los de 04_seed_demo.sql (DNI 7000000x). Para quitarlos: ejecutar la sección «Limpieza» del inicio.
--
-- Todas las fechas están ancladas al lunes 14/12/2026 (no a «hoy»), así los colores y estados salen bien el
-- día de la presentación. Los pagos del historial se registran con las funciones REALES del sistema
-- (fn_registrar_pago) simulando la fecha de cada pago, por eso la mora, los congelamientos y los estados son
-- los que el sistema calcularía de verdad. Al terminar se restaura la fecha de referencia que había.
--
-- Qué se ve el lunes 14/12 en cada sede (semana = lunes 14 a domingo 20):
--   AMARILLO  cuota que vence HOY (14/12)            · VERDE  vence mar 15, jue 17 y dom 20 · NEUTRO  vence el 25/12
--   ROJO      moroso leve (10/12), moroso fuerte (3 cuotas vencidas con mora) y el del DOMINGO 13/12 (1 día de mora)
--   Pagados   préstamo cancelado y préstamo con la cuota de diciembre ya pagada por adelantado
--   «Siguiente» (enero): préstamo cuya primera cuota vence el 05/01   ·   Judicial: cliente extrajudicial
--   Casos especiales: amortización parcial con mora congelada (Piura), pago con voucher (Chiclayo), cliente con dos
--   préstamos (Trujillo) y moroso a punto de pasar a extrajudicial (Trujillo).
-- =====================================================================

-- ---------- Limpieza de una carga anterior (solo DNI 8000xxxx) ----------
do $$ begin
  if to_regclass('public.cobros') is not null then
    execute $q$delete from cobros where prestamo_id in (select p.id from prestamos p join clientes c on c.id = p.cliente_id where c.dni like '8000%')$q$;
  end if;
  if to_regclass('public.transferencias') is not null then
    execute $q$delete from transferencias where prestamo_id in (select p.id from prestamos p join clientes c on c.id = p.cliente_id where c.dni like '8000%')$q$;
  end if;
  delete from pagos where prestamo_id in (select p.id from prestamos p join clientes c on c.id = p.cliente_id where c.dni like '8000%');
  delete from prestamos where cliente_id in (select id from clientes where dni like '8000%');
  delete from clientes where dni like '8000%';
end $$;

-- ---------- Ayudantes temporales (se borran al final) ----------
-- Lo que se debía en esa fecha: todo lo vencido (con su mora) o, si no hay nada vencido, la próxima cuota.
create or replace function sp_exigible(p_prestamo uuid, p_fecha date) returns numeric
language sql stable as $$
  select coalesce(
    (select sum(x.total_pendiente) from fn_cuotas_prestamo_a(p_prestamo, p_fecha) x
      where x.estado <> 'PAGADA' and x.fecha_vencimiento < p_fecha),
    (select x.total_pendiente from fn_cuotas_prestamo_a(p_prestamo, p_fecha) x
      where x.estado <> 'PAGADA' order by x.numero limit 1))
$$;

-- Un pago del historial: simula la fecha del sistema, abre la sesión de la sede y usa fn_registrar_pago.
--   e = {f: fecha del registro, m: monto (vacío = lo exigible), medio, fv: fecha del voucher, ref: N.° de operación}
create or replace function sp_evento(p_prestamo uuid, p_ciudad text, e jsonb) returns void
language plpgsql as $$
declare
  v_t trabajadores%rowtype; v_f date := (e->>'f')::date; v_fv date := nullif(e->>'fv', '')::date;
  v_monto numeric := nullif(e->>'m', '')::numeric;
begin
  select t.* into v_t from trabajadores t join sedes s on s.id = t.sede_id
   where s.ciudad = p_ciudad and t.rol = 'TRABAJADOR';
  if v_t.auth_user_id is null then
    raise exception 'El trabajador de % no está vinculado a Auth: ejecute antes 05_vincular_auth.sql.', p_ciudad;
  end if;
  update parametros set valor = to_char(v_f, 'YYYY-MM-DD') where clave = 'fecha_referencia';
  perform set_config('request.jwt.claims', json_build_object('sub', v_t.auth_user_id)::text, true);
  perform set_config('request.jwt.claim.sub', v_t.auth_user_id::text, true);
  perform set_config('app.cobro_ok', 'on', true);   -- el historial no pasa por el QR aunque yape_requiere_cobro = SI
  perform fn_actualizar_estados(null);
  if v_monto is null then v_monto := sp_exigible(p_prestamo, coalesce(v_fv, v_f)); end if;
  perform fn_registrar_pago(p_prestamo, v_monto, e->>'medio', v_fv, e->>'ref');
end $$;

-- Crea el cliente (si no existe) y su préstamo, con el cronograma real, y reproduce sus pagos.
--   p_prox     días desde el 14/12 hasta la próxima cuota SIN PAGAR (negativo = ya venció)
--   p_pagadas  cuotas pagadas a tiempo antes (en los medios de p_medios, en orden)
--   p_extra    pagos adicionales (jsonb, ver sp_evento)
create or replace function sp_cargar(p_dni text, p_nombres text, p_apellidos text, p_ciudad text,
                                     p_monto numeric, p_plazo int, p_prox int, p_pagadas int,
                                     p_medios text[] default array['EFECTIVO'], p_extra jsonb default '[]',
                                     p_desembolso date default null)
returns uuid language plpgsql as $$
declare
  v_t trabajadores%rowtype; v_cli uuid; v_id uuid; r record; e jsonb;
  v_f date := coalesce(p_desembolso, date '2026-12-14' + p_prox - 30 * (p_pagadas + 1));
begin
  select t.* into v_t from trabajadores t join sedes s on s.id = t.sede_id
   where s.ciudad = p_ciudad and t.rol = 'TRABAJADOR';
  select id into v_cli from clientes where dni = p_dni;
  if v_cli is null then
    insert into clientes (dni, dni_caducidad, nombres, apellidos, telefono, sede_registro_id, creado_por)
    values (p_dni, date '2035-12-31', p_nombres, p_apellidos,
            '9' || lpad(((p_dni::bigint * 7919) % 100000000)::text, 8, '0'), v_t.sede_id, v_t.id)
    returning id into v_cli;
  end if;
  insert into prestamos (cliente_id, sede_id, trabajador_id, monto, plazo_meses, tea, fecha_desembolso)
  values (v_cli, v_t.sede_id, v_t.id, p_monto, p_plazo, fn_param_num('tea'), v_f)
  returning id into v_id;
  insert into cuotas (prestamo_id, numero, fecha_vencimiento, cuota, capital, interes, saldo)
  select v_id, g.numero, g.fecha_vencimiento, g.cuota, g.capital, g.interes, g.saldo
    from fn_generar_cronograma(p_monto, p_plazo, v_f) g;

  for r in
    select ev from (
      select jsonb_build_object('f', to_char(v_f + 30 * k, 'YYYY-MM-DD'),
                                'medio', p_medios[(k - 1) % array_length(p_medios, 1) + 1]) as ev,
             v_f + 30 * k as orden
        from generate_series(1, p_pagadas) k
      union all
      select x, (x->>'f')::date from jsonb_array_elements(p_extra) x
    ) t order by orden
  loop
    perform sp_evento(v_id, p_ciudad, r.ev);
  end loop;
  return v_id;
end $$;

-- ---------- Carga ----------
do $$
declare
  v_original text := coalesce((select valor from parametros where clave = 'fecha_referencia'), '');
  v_ciudades text[] := array['Chimbote', 'Trujillo', 'Chiclayo', 'Piura', 'Tumbes'];
  v_nom text[] := array['CARLOS','MARIA','JOSE','LUCIA','PEDRO','ROSA','MIGUEL','ELENA','JORGE','CARMEN','LUIS','ANA',
                        'DIEGO','SOFIA','RAUL','PATRICIA','VICTOR','GLADYS','ALEX','MILAGROS','HUGO','JULIA','CESAR',
                        'NORMA','ERIKA','FABIAN','YESENIA','MARCO','KARINA','ELVIS'];
  v_ape text[] := array['QUISPE','HUAMAN','FLORES','ROJAS','DIAZ','TORRES','VARGAS','CASTILLO','MENDOZA','GARCIA','RAMOS',
                        'CHAVEZ','SILVA','ALVAREZ','CRUZ','PAREDES','LEON','SANCHEZ','MORALES','VASQUEZ','RIOS','CORDOVA',
                        'NUÑEZ','ESPINOZA','CARRASCO'];
  v_n int := 0; v_ciudad text; k int; v_dni text; v_a1 int; v_a2 int; v_nombre text; v_apellido text;
begin
  -- Datos de la fila k de una sede: DNI correlativo y nombres que no se repiten
  create temp table sp_nombres (n int, dni text, nombres text, apellidos text) on commit drop;
  for k in 1 .. 80 loop
    v_a1 := (k * 3) % 25 + 1;  v_a2 := (k * 11 + 8) % 25 + 1;
    if v_a2 = v_a1 then v_a2 := v_a2 % 25 + 1; end if;
    insert into sp_nombres values (k, '8000' || lpad(k::text, 4, '0'), v_nom[(k * 7) % 30 + 1], v_ape[v_a1] || ' ' || v_ape[v_a2]);
  end loop;

  foreach v_ciudad in array v_ciudades loop
    -- Los 9 casos que cada sede tiene para mostrar los colores y los estados
    -- 1. AMARILLO: la cuota vence hoy (lunes 14/12)
    v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
    perform sp_cargar(v_dni, v_nombre, v_apellido, v_ciudad, 2000, 6, 0, 1, array['EFECTIVO']);
    -- 2. VERDE: vence mañana (martes 15)
    v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
    perform sp_cargar(v_dni, v_nombre, v_apellido, v_ciudad, 1500, 12, 1, 0);
    -- 3. VERDE: vence el jueves 17, con dos cuotas pagadas (una por Yape y una por transferencia)
    v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
    perform sp_cargar(v_dni, v_nombre, v_apellido, v_ciudad, 3000, 12, 3, 2, array['YAPE', 'TRANSFERENCIA']);
    -- 4. VERDE: vence el domingo 20 (último día de la semana)
    v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
    perform sp_cargar(v_dni, v_nombre, v_apellido, v_ciudad, 1200, 6, 6, 1, array['YAPE']);
    -- 5. NEUTRO: vence el 25/12, en una semana posterior de este mes
    v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
    perform sp_cargar(v_dni, v_nombre, v_apellido, v_ciudad, 2500, 9, 11, 1, array['TRANSFERENCIA']);
    -- 6. ROJO: moroso leve, la cuota venció el 10/12 (4 días de mora)
    v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
    perform sp_cargar(v_dni, v_nombre, v_apellido, v_ciudad, 1800, 6, -4, 1);
    -- 7. ROJO: moroso fuerte, 3 cuotas vencidas (30/09, 30/10 y 29/11) con la mora acumulada
    v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
    perform sp_cargar(v_dni, v_nombre, v_apellido, v_ciudad, 4000, 12, -75, 0);
    -- 8. PAGADO: préstamo cancelado (3 cuotas pagadas a tiempo en efectivo, Yape y transferencia)
    v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
    perform sp_cargar(v_dni, v_nombre, v_apellido, v_ciudad, 1000, 3, -24, 3, array['EFECTIVO', 'YAPE', 'TRANSFERENCIA']);
    -- 9. SIGUIENTE MES: primera cuota el 05/01 (se ve con «Siguiente» en /inicio y en el historial)
    v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
    perform sp_cargar(v_dni, v_nombre, v_apellido, v_ciudad, 1200, 6, 22, 0);
  end loop;

  -- ===== Casos especiales =====
  -- TRUJILLO · el caso del profesor: la cuota venció el DOMINGO 13/12. El lunes ya figura vencida (1 día de mora);
  -- si el cliente transfirió el domingo, se registra con la fecha del voucher (13/12) y no hay mora.
  v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
  perform sp_cargar(v_dni, v_nombre, v_apellido, 'Trujillo', 2000, 6, -1, 0);
  -- TRUJILLO · cliente con DOS préstamos: uno moroso (09/12) y otro que vence esta semana (miércoles 16)
  v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
  perform sp_cargar(v_dni, v_nombre, v_apellido, 'Trujillo', 1600, 6, -5, 1);
  perform sp_cargar(v_dni, v_nombre, v_apellido, 'Trujillo', 900, 3, 2, 0);
  -- TRUJILLO · moroso a punto de pasar a extrajudicial (358 días desde la mora; a los 365 pasa a judicial)
  v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
  perform sp_cargar(v_dni, v_nombre, v_apellido, 'Trujillo', 3500, 12, 0, 0, array['EFECTIVO'], '[]', date '2025-11-20');

  -- CHICLAYO · el mismo caso del domingo (cuota del 13/12) y otro cliente que YA lo resolvió: su cuota vencía el
  -- domingo 06/12, transfirió ese día y el lunes 07/12 se registró con el voucher (sin mora)
  v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
  perform sp_cargar(v_dni, v_nombre, v_apellido, 'Chiclayo', 2400, 6, -1, 0);
  v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
  perform sp_cargar(v_dni, v_nombre, v_apellido, 'Chiclayo', 2000, 6, 23, 0, array['EFECTIVO'],
    '[{"f":"2026-12-07","fv":"2026-12-06","medio":"TRANSFERENCIA","ref":"OP-04571238"}]', date '2026-11-06');

  -- PIURA · amortización parcial de una deuda atrasada (S/ 300 el 06/12): la mora queda congelada hasta el 31/12
  v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
  perform sp_cargar(v_dni, v_nombre, v_apellido, 'Piura', 3000, 12, -40, 0, array['EFECTIVO'],
    '[{"f":"2026-12-06","m":300,"medio":"EFECTIVO"}]');

  -- TUMBES · pagó por adelantado con Yape la cuota del 22/12: no aparece por cobrar, se ve en «Pagados»
  v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
  perform sp_cargar(v_dni, v_nombre, v_apellido, 'Tumbes', 2200, 6, 8, 1, array['EFECTIVO'],
    '[{"f":"2026-12-10","medio":"YAPE"}]');

  -- CHIMBOTE · cliente extrajudicial (cobranza judicial): más de un año sin pagar. No admite pagos
  v_n := v_n + 1; select dni, nombres, apellidos into v_dni, v_nombre, v_apellido from sp_nombres where n = v_n;
  perform sp_cargar(v_dni, v_nombre, v_apellido, 'Chimbote', 3000, 12, 0, 0, array['EFECTIVO'], '[]', date '2025-09-30');

  -- Transferencias PENDIENTES de confirmar (sql/18): el cliente pagó el domingo 13/12 y el trabajador registró el voucher
  -- el lunes. Una por sede, sobre la cuota que vence ese lunes; el asesor las confirma o rechaza desde /transferencias.
  if to_regprocedure('fn_registrar_transferencia(uuid,numeric,date,text,text,text)') is not null then
    declare
      r record; v_t trabajadores%rowtype; v_png bytea := decode('iVBORw0KGgoAAAANSUhEUgAAAUAAAAGkCAIAAADPJ2tpAAAFj0lEQVR4nO3TtxEYBhIEwQuC+edDrUloEILQ4pzzmcM7X1PVWx3AOjO3C0TN//0B8D8TMIQJGMLmvi4QJWAIEzCECRjC5r4sECVgCBMwhAkYwuY+LxAlYAgTMIQJGMLmPi0QJWAIEzCECRjC5j4uECVgCBMwhAkYwuY+LBAlYAgTMIQJGMLm3i8QJWAIEzCECRjC5t4tECVgCBMwhAkYwubeLhAlYAgTMIQJGMLm3iwQJWAIEzCECRjC5v5dIErAECZgCBMwhM29XiBKwBAmYAgTMITNvVogSsAQJmAIEzCEzb1cIErAECZgCBMwhM29WCBqvjGz7ARsFp6AzcITsFl4AjYLT8Bm4QnYLDwBm4UnYLPw5p4vECVgCJt7tkCUgCFMwBAmYAibe7pAlIAhTMAQJmAIm3uyQJSAIUzAECZgCJt7vECUgCFMwBAmYAibe7RAlIAhTMAQJmAIm3u4QJSAIUzAECZgCJt7sECUgCFMwBAmYAib+3uBKAFDmIAhTMAQNvfXAlEChjABQ5iAIWzuzwWiBAxhAoYwAUPY3B8LRAkYwgQMYQKGsLnfF4gSMIQJGMIEDGFzvy0QJWAIEzCECRjC5n5dIErAECZgCBMwhM39skCUgCFMwBAmYAib+3mBKAFDmIAhTMAQNvfTAlEChjABQ5iAIWzuxwWi5hszy07AZuEJ2Cw8AZuFJ2Cz8OZ+WCBKwBA29/0CUQKGMAFDmIAhbO67BaIEDGEChjABQ9jctwtECRjCBAxhAoawuV0gSsAQJmAIEzCEzX1dIErAECZgCBMwhM19WSBKwBAmYAgTMITNfV4gSsAQJmAIEzCEzX1aIErAECZgCBMwhM19XCBKwBAmYAgTMITNfVggSsAQJmAIEzCEzb1fIErAECZgCBMwhM29WyBKwBAmYAgTMITNvV0gSsAQJmAIEzCEzb1ZIErAECZgCBMwhM39u0CUgCFMwBAmYAibe71AlIAhTMAQJmAIm3u1QJSAIUzAECZgCJt7uUCUgCFMwBAmYAibe7FAlIAhTMAQJmAIm/tngSgBQ5iAIUzAEDb3fIEoAUOYgCFMwBA292yBKAFDmIAhTMAQNvd0gSgBQ5iAIUzAEDb3ZIEoAUOYgCFMwBA293iBKAFDmIAhTMAQNvdogSgBQ5iAIUzAEDb3cIEoAUOYgCFMwBA292CBKAFDmIAhTMAQNvf3AlEChjABQ5iAIWzurwWiBAxhAoYwAUPY3J8LRAkYwgQMYQKGsLk/FogSMIQJGMIEDGFzvy8QJWAIEzCECRjC5n5bIErAECZgCBMwhM39ukCUgCFMwBAmYAib+2WBKAFDmIAhTMAQNvfzAlEChjABQ5iAIWzupwWiBAxhAoYwAUPY3I8LRAkYwgQMYQKGsLkfFogSMIQJGMIEDGFz3y8QJWAIEzCECRjC5r5bIErAECZgCBMwhM19u0CUgCFMwBAmYAib2wWiBAxhAoYwAUPY3NcFogQMYQKGMAFD2NyXBaIEDGEChjABQ9jc5wWiBAxhAoYwAUPY3KcFogQMYQKGMAFD2NzHBaIEDGEChjABQ9jchwWiBAxhAoYwAUPY3PsFogQMYQKGMAFD2Ny7BaIEDGEChjABQ9jc2wWiBAxhAoYwAUPY3JsFogQMYQKGMAFD2Ny/C0QJGMIEDGEChrC51wtECRjCBAxhAoawuVcLRAkYwgQMYQKGsLmXC0QJGMIEDGEChrC5FwtECRjCBAxhAoawuX8WiBIwhAkYwgQMYXPPF4gSMIQJGMIEDGFzzxaIEjCECRjCBAxhc08XiBIwhAkYwgQMYXNPFogSMIQJGMIEDGFzjxeIEjCECRjCBAxhc48WiBIwhAkYwgQMYXMPF4gSMIQJGMIEDGFzDxaIEjCECRjCBAxh/wEixOnjTknhIwAAAABJRU5ErkJggg==', 'base64'); v_canal text; v_ref text;
      -- Si ya está activa la verificación con IA (sql/19), estas transferencias de ejemplo no la tienen: se suspende mientras se cargan
      v_ia text := coalesce((select valor from parametros where clave = 'lectura_ia_voucher'), 'off');
    begin
      update parametros set valor = 'off' where clave = 'lectura_ia_voucher';
      for r in
        select s.id as sede_id, s.ciudad, p.id as prestamo_id,
               (select x.total_pendiente from fn_cuotas_prestamo_a(p.id, date '2026-12-13') x where x.estado <> 'PAGADA' order by x.numero limit 1) as monto
          from prestamos p join clientes cl on cl.id = p.cliente_id join sedes s on s.id = p.sede_id
         where cl.dni like '8000%' and p.estado = 'VIGENTE' and exists (
           select 1 from cuotas q where q.prestamo_id = p.id and q.estado <> 'PAGADA' and q.fecha_vencimiento = date '2026-12-14')
         order by s.ciudad, cl.dni
      loop
        select t.* into v_t from trabajadores t where t.sede_id = r.sede_id and t.rol = 'TRABAJADOR';
        update parametros set valor = '2026-12-14' where clave = 'fecha_referencia';
        perform set_config('request.jwt.claims', json_build_object('sub', v_t.auth_user_id)::text, true);
        perform set_config('request.jwt.claim.sub', v_t.auth_user_id::text, true);
        -- Tumbes: un depósito en agente (7 dígitos); el resto, por la app del banco (8 dígitos)
        v_canal := case when r.ciudad = 'Tumbes' then 'AGENTE' else 'APP_BANCO' end;
        v_ref := case when r.ciudad = 'Tumbes' then '48' || lpad(r.sede_id::text, 5, '0') else '4829' || lpad(r.sede_id::text, 4, '0') end;
        perform fn_registrar_transferencia(r.prestamo_id, r.monto, date '2026-12-13', v_ref, v_canal,
                                           encode(v_png || int4send(r.sede_id), 'base64'));
      end loop;
      update parametros set valor = v_ia where clave = 'lectura_ia_voucher';
    end;
  end if;

  -- Estados al lunes 14/12 (moroso, extrajudicial, cancelado) y se devuelve la fecha de referencia que había
  update parametros set valor = '2026-12-14' where clave = 'fecha_referencia';
  perform fn_actualizar_estados(null);
  update parametros set valor = v_original where clave = 'fecha_referencia';
end $$;

drop function sp_cargar(text, text, text, text, numeric, int, int, int, text[], jsonb, date);
drop function sp_evento(uuid, text, jsonb);
drop function sp_exigible(uuid, date);

-- Resumen: clientes y préstamos cargados por sede
select s.ciudad as sede, count(distinct c.id) as clientes, count(p.id) as prestamos,
       count(*) filter (where p.estado = 'CANCELADO') as cancelados,
       count(distinct c.id) filter (where c.estado = 'MOROSO') as morosos,
       count(distinct c.id) filter (where c.estado = 'EXTRAJUDICIAL') as judiciales
  from clientes c
  join prestamos p on p.cliente_id = c.id
  join sedes s on s.id = p.sede_id
 where c.dni like '8000%'
 group by s.ciudad order by s.ciudad;

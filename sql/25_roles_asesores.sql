-- =====================================================================
-- 25_roles_asesores.sql  ·  Roles: ADMIN, ASESOR_GENERAL (todas las sedes) y ASESOR_SEDE (uno por sucursal)
-- Antes: ADMIN, ASESOR (veía todas las sedes) y TRABAJADOR (uno por sede, que ya se mostraba como "Asesor <Ciudad>").
-- Ahora los trabajadores pasan a ser asesores de sede (ASESOR_SEDE) y el antiguo ASESOR pasa a ser el asesor general.
--   - El asesor de sede solo ve la cartera de su sede en /inicio (sin selector de sede). Como siempre, /prestamos
--     (historial) consulta cualquier sede.
--   - El asesor general y el administrador ven todas las sedes y pueden filtrar por cualquiera, con los colores
--     de vencimiento de la sede elegida.
-- No cambia correos, contrasenas ni vinculos con Supabase Auth: los mismos usuarios siguen entrando igual.
-- Re-ejecutable. Se ejecuta UNA vez en Supabase (SQL Editor), despues de 24.
-- =====================================================================

-- 1) Roles de las fichas existentes
alter table trabajadores drop constraint if exists trabajadores_rol_check;
update trabajadores set rol = 'ASESOR_GENERAL' where rol = 'ASESOR';
update trabajadores set rol = 'ASESOR_SEDE'    where rol = 'TRABAJADOR';
alter table trabajadores alter column rol set default 'ASESOR_SEDE';
alter table trabajadores add constraint trabajadores_rol_check check (rol in ('ASESOR_SEDE','ASESOR_GENERAL','ADMIN'));
update trabajadores set nombre = 'Asesor General' where rol = 'ASESOR_GENERAL' and nombre = 'Asesor';

-- 2) Las funciones que preguntan por el rol pasan a usar los nombres nuevos (se reescribe su texto tal cual)
do $migracion$
declare
  f record;
  v_def text;
begin
  for f in
    select p.oid, pg_get_functiondef(p.oid) as def
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
       and (p.prosrc like '%''TRABAJADOR''%' or p.prosrc like '%''ASESOR''%')
  loop
    v_def := replace(replace(replace(f.def, '''TRABAJADOR''', '''@@SEDE@@'''), '''ASESOR''', '''ASESOR_GENERAL'''), '''@@SEDE@@''', '''ASESOR_SEDE''');
    execute v_def;
  end loop;
end
$migracion$;

-- 3) Cartera de /inicio: el administrador tambien puede elegir otra sede (antes solo el asesor)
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
  if v_t.rol not in ('ASESOR_GENERAL', 'ADMIN') and (v_todas or v_sede <> v_t.sede_id) then
    raise exception 'Solo el asesor general o el administrador pueden ver la cartera de otras sedes.';
  end if;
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
       and (fecha_vencimiento between v_ini and v_fin_mes
            -- Lo que vence en la semana de hoy (lun-dom) se cobra aunque la semana cruce al mes siguiente
            or (v_actual and fecha_vencimiento between v_hoy and v_fin_semana))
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

-- Comprobacion: deben verse 1 administrador, 1 asesor general y un asesor por sede
select rol, nombre, email from trabajadores order by rol, nombre;

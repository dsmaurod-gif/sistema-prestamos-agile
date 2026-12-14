-- =====================================================================
-- 26_dni_ruc.sql  ·  Consulta de DNI (RENIEC) y RUC (SUNAT) al registrar un cliente
-- Devuelve al cliente las columnas nombre_verificado, ruc y razon_social, el bloqueo de nombre/DNI de un cliente
-- verificado y la nueva firma de fn_registrar_cliente (los 3 parametros nuevos son opcionales).
-- Las consultas las hacen las Edge Functions consultar-dni y consultar-ruc (secret PERU_API_TOKEN):
--   npx supabase functions deploy consultar-dni consultar-ruc
-- No se pierde ningun dato. Re-ejecutable. Se ejecuta UNA vez en Supabase (SQL Editor), despues de 25.
-- =====================================================================
alter table clientes add column if not exists nombre_verificado boolean not null default false;
alter table clientes add column if not exists ruc text;
alter table clientes add column if not exists razon_social text;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'clientes'::regclass and conname = 'clientes_ruc_check') then
    alter table clientes add constraint clientes_ruc_check check (ruc ~ '^[0-9]{11}$');
  end if;
end $$;
create index if not exists ix_clientes_ruc on clientes (ruc) where ruc is not null;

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

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function fn_registrar_cliente(text,text,text,text,text,date,boolean,text,text) from public, anon;
    grant execute on function fn_registrar_cliente(text,text,text,text,text,date,boolean,text,text) to authenticated;
    grant select on clientes to authenticated;
  end if;
end $$;
notify pgrst, 'reload schema';

-- Comprobacion: debe listar las 3 columnas nuevas
select column_name from information_schema.columns where table_name = 'clientes' and column_name in ('nombre_verificado','ruc','razon_social');

-- =====================================================================
-- 24_lectura_pagos.sql  ·  El comprobante y "Pagos registrados" salen vacíos
-- Se ejecuta en Supabase (SQL Editor). Es re-ejecutable.
--
-- Si una tabla tiene la seguridad por filas (RLS) activada y ninguna política de lectura, las consultas no dan
-- error: devuelven vacío. fn_boleta y fn_comprobante leen con los permisos del trabajador, así que la boleta
-- no aparecía aunque el pago sí quedara guardado (fn_registrar_pago escribe como security definer).
-- Aquí se permite LEER a los trabajadores con sesión, lo mismo que ya les da el grant de sql/02. No activa ni
-- desactiva RLS, y no permite escribir: los pagos se siguen registrando solo por las funciones.
-- =====================================================================
do $$
declare t text;
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then return; end if;
  foreach t in array array['pagos', 'prestamos', 'clientes', 'sedes', 'trabajadores'] loop
    execute format('drop policy if exists lectura_trabajadores on public.%I', t);
    execute format('create policy lectura_trabajadores on public.%I for select to authenticated using (true)', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

notify pgrst, 'reload schema';

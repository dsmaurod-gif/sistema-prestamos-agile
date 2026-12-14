-- =====================================================================
-- 27_operacion_solo_digitos.sql  ·  N.° de operación de las transferencias: solo números, de 6 a 12 dígitos
-- Se ejecuta en Supabase (SQL Editor), DESPUÉS de 18, 19 y 20. Es re-ejecutable.
--
-- Solo revisa las transferencias NUEVAS: las ya registradas (aunque tengan letras) se conservan y se pueden
-- seguir consultando, confirmando o rechazando. No cambia el número que envía Mercado Pago en los cobros con QR.
-- =====================================================================
create or replace function fn_validar_numero_operacion() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.referencia !~ '^[0-9]{6,12}$' then
    raise exception 'El número de operación debe tener solo números, de 6 a 12 dígitos.';
  end if;
  return new;
end $$;

drop trigger if exists trg_transferencia_numero_operacion on transferencias;
create trigger trg_transferencia_numero_operacion
  before insert on transferencias
  for each row execute function fn_validar_numero_operacion();

notify pgrst, 'reload schema';

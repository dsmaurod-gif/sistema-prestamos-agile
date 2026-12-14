-- =====================================================================
-- 28_igv_en_cuota.sql  ·  EXPERIMENTO: el IGV se cobra encima del interés, dentro de la cuota
-- Se ejecuta después de 23_cuota_fija.sql y 15_boleta.sql. Es re-ejecutable.
--
-- Hoy (sin este script) el IGV solo existe en la boleta: se "saca" del interés y el cliente paga lo mismo.
-- Con este script el cliente paga el IGV: cada cuota = capital + interés + IGV (18 % del interés).
--
-- Cómo se calcula (sistema francés, cuota fija):
--   TEM          = (1+TEA)^(30/360) - 1                    (igual que antes)
--   TEM con IGV  = TEM × (1 + igv_tasa)                    => el cargo financiero de cada mes ya trae el IGV
--   cuota        = M·TEMi / (1-(1+TEMi)^-n)                => sigue siendo fija
--   cuotas.interes guarda interés + IGV (así el reparto de pagos, la mora y la boleta no cambian de forma):
--   la boleta ya separa ese monto en base gravada (÷ 1.18) e IGV.
--
-- Solo afecta a los préstamos NUEVOS: cada préstamo guarda en prestamos.igv_tasa la tasa con la que se creó
-- (0 = sin IGV en la cuota, como todos los anteriores). Para apagarlo:
--   update parametros set valor = 'NO' where clave = 'igv_en_cuota';
-- =====================================================================

insert into parametros (clave, valor, nota) values
  ('igv_tasa',     '0.18', 'IGV incluido en el interés'),
  ('igv_en_cuota', 'SI',   'SI = el IGV se cobra encima del interés en cada cuota (préstamos nuevos)')
on conflict (clave) do nothing;

alter table prestamos add column if not exists igv_tasa numeric(5,4) not null default 0
  check (igv_tasa >= 0 and igv_tasa < 1);
comment on column prestamos.igv_tasa is 'IGV cobrado sobre el interés de cada cuota (0 = sin IGV en la cuota).';

-- Tasa de IGV que se aplica a un préstamo que se crea hoy.
create or replace function fn_igv_vigente() returns numeric
language sql stable security definer set search_path = public as $$
  select case when upper(coalesce((select valor from parametros where clave = 'igv_en_cuota'), 'NO')) = 'SI'
              then coalesce((select valor::numeric from parametros where clave = 'igv_tasa'), 0)
              else 0 end
$$;
grant execute on function fn_igv_vigente() to authenticated;

-- Cronograma: mismo cálculo que 23_cuota_fija.sql, con el IGV dentro del cargo financiero.
-- p_igv: tasa de IGV del préstamo; si no se indica, la vigente hoy.
drop function if exists fn_generar_cronograma(numeric, int, date);
drop function if exists fn_generar_cronograma(numeric, int, date, numeric);
create or replace function fn_generar_cronograma(p_monto numeric, p_plazo int, p_fecha_desembolso date,
                                                 p_igv numeric default null)
returns table (numero int, fecha_vencimiento date, cuota numeric,
               capital numeric, interes numeric, saldo numeric)
language plpgsql stable as $$
declare
  v_dias  int     := fn_param_num('dias_entre_cuotas')::int;
  v_igv   numeric := coalesce(p_igv, fn_igv_vigente());
  v_tem   numeric := (power(1 + fn_param_num('tea'), v_dias / 360.0) - 1) * (1 + v_igv);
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
    v_int := round(v_saldo * v_tem, 2);                 -- interés + IGV del mes
    v_cap := case when k = p_plazo then v_saldo else greatest(least(v_fija - v_int, v_saldo), 0) end;
    v_saldo := v_saldo - v_cap;
    numero := k;
    fecha_vencimiento := p_fecha_desembolso + (v_dias * k);
    cuota := v_cap + v_int;  capital := v_cap;  interes := v_int;  saldo := v_saldo;
    return next;
  end loop;
end $$;

-- Cada préstamo nuevo queda marcado con la tasa de IGV con la que se generó su cronograma.
create or replace function fn_prestamo_igv() returns trigger
language plpgsql as $$
begin
  new.igv_tasa := fn_igv_vigente();
  return new;
end $$;

drop trigger if exists tg_prestamo_igv on prestamos;
create trigger tg_prestamo_igv before insert on prestamos
  for each row execute function fn_prestamo_igv();

notify pgrst, 'reload schema';

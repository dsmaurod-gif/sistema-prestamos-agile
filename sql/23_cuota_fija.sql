-- 23_cuota_fija.sql  ·  Cuotas iguales (cuota fija) en lugar de capital constante
-- Solo afecta a los préstamos NUEVOS: los ya otorgados conservan su cronograma. Se puede ejecutar más de una vez.
-- Requiere 02_funciones.sql.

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

notify pgrst, 'reload schema';

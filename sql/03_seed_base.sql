-- =====================================================================
-- 03_seed_base.sql  ·  Datos base: sedes, parámetros y trabajadores
-- Ejecutar después de 02_funciones.sql
-- =====================================================================

insert into sedes (nombre, ciudad) values
  ('Sede Chimbote', 'Chimbote'),
  ('Sede Trujillo', 'Trujillo'),
  ('Sede Chiclayo', 'Chiclayo'),
  ('Sede Piura',    'Piura'),
  ('Sede Tumbes',   'Tumbes');

insert into parametros (clave, valor, nota) values
  ('tea',               '0.30',              'Tasa efectiva anual (30%) - confirmada por el profesor'),
  ('tope_capital',      '10000',             'Tope de capital vigente por cliente (S/)'),
  ('plazo_min_meses',   '1',                 'Plazo mínimo'),
  ('plazo_max_meses',   '60',                'Plazo máximo (5 años)'),
  ('dias_entre_cuotas', '30',                'Vencimiento cada 30 días'),
  ('dias_extrajudicial','365',               'Días sin pagos como moroso para pasar a extrajudicial'),
  ('mora_diaria',       '0.01',              'Mora: 1% por día de atraso (confirmado)'),
  ('fecha_referencia',  '',                  'SOLO DEMO: fecha simulada AAAA-MM-DD. Vacío = fecha real');

-- Un asesor de sede (rol ASESOR_SEDE) por sede + un asesor general + un administrador (correos de ejemplo)
insert into trabajadores (sede_id, nombre, email, rol)
select s.id, 'Asesor ' || s.ciudad, 'trabajador.' || lower(s.ciudad) || '@prestamos.demo', 'ASESOR_SEDE'
  from sedes s;
insert into trabajadores (sede_id, nombre, email, rol)
select id, 'Administrador', 'admin@prestamos.demo', 'ADMIN' from sedes where ciudad = 'Trujillo';
insert into trabajadores (sede_id, nombre, email, rol)
select id, 'Asesor General', 'asesor@prestamos.demo', 'ASESOR_GENERAL' from sedes where ciudad = 'Trujillo';

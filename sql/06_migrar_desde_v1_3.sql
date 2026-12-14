-- =====================================================================
-- 06_migrar_desde_v1_3.sql  ·  Actualiza una base creada con la versión 1.3
-- (scripts 01, 02, 03, 08 y opcionalmente 04/04b/09/10 anteriores) al modelo actual.
--
-- Uso, en el SQL Editor de Supabase y UNA sola vez:
--   1. Este archivo (es una transacción: si algo falla, no cambia nada).
--   2. sql/02_funciones.sql  (reemplaza funciones, borra las retiradas y fija permisos).
--   3. Crear en Authentication el usuario asesor@prestamos.demo y ejecutar sql/05_vincular_auth.sql.
--
-- Se conservan sedes, trabajadores, clientes, préstamos y cuotas. Se pierden la bitácora
-- y los datos de RUC / verificación de identidad, que el sistema ya no usa.
-- =====================================================================
begin;

-- Funciones de los scripts de demo retirados (09)
drop function if exists sp_demo_reiniciar();
drop function if exists sp_demo_cliente(text,text,text,text);
drop function if exists sp_demo_prestamo(uuid,text,numeric,int,int,int);

-- Bitácora y triggers que dependían de columnas retiradas (02 los vuelve a crear sin ellas)
drop trigger if exists trg_cliente_estado_bitacora on clientes;
drop trigger if exists trg_cliente_inmutable on clientes;
drop trigger if exists trg_prestamo_inmutable on prestamos;
drop trigger if exists trg_cuota_inmutable on cuotas;
drop table if exists bitacora cascade;

-- Roles: ASESOR_SEDE (antes TRABAJADOR), ASESOR_GENERAL y ADMIN
alter table trabajadores drop constraint if exists trabajadores_rol_check;
update trabajadores set rol = 'ASESOR_SEDE' where rol = 'TRABAJADOR';
alter table trabajadores alter column rol set default 'ASESOR_SEDE';
alter table trabajadores add constraint trabajadores_rol_check
  check (rol in ('ASESOR_SEDE','ASESOR_GENERAL','ADMIN'));
insert into trabajadores (sede_id, nombre, email, rol)
select id, 'Asesor General', 'asesor@prestamos.demo', 'ASESOR_GENERAL' from sedes where ciudad = 'Trujillo'
on conflict (email) do nothing;

-- Clientes: solo DNI, sin RUC ni verificación externa
alter table clientes drop column if exists tipo_documento;
alter table clientes drop column if exists nombre_verificado;
alter table clientes drop column if exists ruc;
alter table clientes drop column if exists razon_social;

-- Préstamos: un solo método de cuota (capital constante)
alter table prestamos drop column if exists metodo_cuota;

-- Cuotas: seguimiento de pagos y mora. Antes no existían pagos parciales: una cuota PAGADA
-- se pagó completa (sin registro de su mora), las demás no tienen abonos.
alter table cuotas add column if not exists pagado               numeric(12,2) not null default 0;
alter table cuotas add column if not exists mora_acumulada       numeric(12,2) not null default 0;
alter table cuotas add column if not exists mora_calculada_hasta date;
alter table cuotas add column if not exists mora_pagada          numeric(12,2) not null default 0;
alter table cuotas add column if not exists mora_congelada_hasta date;
update cuotas set pagado = cuota where estado = 'PAGADA' and pagado = 0;
alter table cuotas drop constraint if exists cuotas_pagado_check;
alter table cuotas add constraint cuotas_pagado_check check (pagado >= 0 and pagado <= cuota);

-- Pagos (requisito 4)
create table if not exists pagos (
  id               uuid primary key default gen_random_uuid(),
  numero           bigint generated always as identity unique,
  prestamo_id      uuid not null references prestamos(id),
  trabajador_id    uuid not null references trabajadores(id),
  sede_id          int  not null references sedes(id),
  fecha            date not null,
  registrado_en    timestamptz not null default now(),
  tipo             text not null check (tipo in ('PAGO_TOTAL','AMORTIZACION')),
  medio            text not null check (medio in ('EFECTIVO','YAPE','TRANSFERENCIA')),
  monto            numeric(12,2) not null check (monto > 0),
  capital          numeric(12,2) not null,
  interes          numeric(12,2) not null,
  mora             numeric(12,2) not null,
  saldo_pendiente  numeric(12,2) not null,
  cuotas           jsonb not null,
  check (capital + interes + mora = monto)
);
create index if not exists ix_pagos_prestamo on pagos (prestamo_id);

-- Parámetros de opciones retiradas (mora simple, capital constante y cupo al cancelar quedan fijos)
delete from parametros where clave in ('metodo_cuota', 'mora_modalidad', 'liberacion_cupo');

commit;

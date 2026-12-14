-- =====================================================================
-- 01_schema.sql  ·  Sistema de Préstamos (MVP)  ·  PostgreSQL 13+
-- Tablas, restricciones e índices. Ejecutar primero.
-- Compatible con Supabase (SQL Editor) y con PostgreSQL normal.
-- =====================================================================

create table sedes (
  id      serial primary key,
  nombre  text not null unique,
  ciudad  text not null
);

create table trabajadores (
  id            uuid primary key default gen_random_uuid(),
  sede_id       int  not null references sedes(id),
  nombre        text not null,
  email         text not null unique,
  rol           text not null default 'ASESOR_SEDE' check (rol in ('ASESOR_SEDE','ASESOR_GENERAL','ADMIN')),
                                              -- ASESOR_SEDE: asesor de una sucursal (solo ve su sede). ASESOR_GENERAL y ADMIN ven todas las sedes.
  activo        boolean not null default true,
  auth_user_id  uuid,                         -- vínculo opcional con Supabase Auth
  creado_en     timestamptz not null default now()
);

-- Parámetros configurables (así, si el profesor aclara algo, no se toca código)
create table parametros (
  clave  text primary key,
  valor  text not null,
  nota   text
);

create table clientes (
  id                   uuid primary key default gen_random_uuid(),
  dni                  char(8) not null unique check (dni ~ '^[0-9]{8}$'),
  dni_caducidad        date not null,                    -- el DNI debe estar vigente
  nombres              text not null check (nombres  ~ '^[^0-9]+$' and length(trim(nombres))  > 0),
  apellidos            text not null check (apellidos ~ '^[^0-9]+$' and length(trim(apellidos)) > 0),
  telefono             text not null check (telefono ~ '^[0-9+ ]{7,15}$'),
  direccion            text,
  nombre_verificado    boolean not null default false,  -- true = nombres y apellidos traídos de RENIEC (quedan bloqueados)
  ruc                  text check (ruc ~ '^[0-9]{11}$'), -- opcional: RUC consultado en SUNAT (ACTIVO y HABIDO)
  razon_social         text,
  estado               text not null default 'AL_DIA' check (estado in ('AL_DIA','MOROSO','EXTRAJUDICIAL')),
  fecha_moroso         date,
  fecha_extrajudicial  date,
  sede_registro_id     int  not null references sedes(id),
  creado_por           uuid not null references trabajadores(id),
  creado_en            timestamptz not null default now()
);
create index ix_clientes_nombre on clientes (apellidos, nombres);
create index ix_clientes_estado on clientes (estado);
create index ix_clientes_ruc on clientes (ruc) where ruc is not null;

create table prestamos (
  id                uuid primary key default gen_random_uuid(),
  cliente_id        uuid not null references clientes(id),
  sede_id           int  not null references sedes(id),
  trabajador_id     uuid not null references trabajadores(id),
  monto             numeric(12,2) not null check (monto > 0 and monto <= 10000),   -- RN-05 (doble seguro)
  plazo_meses       int  not null check (plazo_meses between 1 and 60),            -- RN-08
  tea               numeric(6,4) not null,           -- 0.3000 = 30% TEA
  fecha_desembolso  date not null,
  estado            text not null default 'VIGENTE' check (estado in ('VIGENTE','CANCELADO')),   -- no existe anulación: el préstamo es irreversible
  creado_en         timestamptz not null default now()
);
create index ix_prestamos_cliente on prestamos (cliente_id);
create index ix_prestamos_sede    on prestamos (sede_id);

create table cuotas (
  id                 uuid primary key default gen_random_uuid(),
  prestamo_id        uuid not null references prestamos(id) on delete cascade,
  numero             int  not null check (numero >= 1),
  fecha_vencimiento  date not null,
  cuota              numeric(12,2) not null check (cuota  >= 0),
  capital            numeric(12,2) not null check (capital >= 0),
  interes            numeric(12,2) not null check (interes >= 0),
  saldo              numeric(12,2) not null,
  estado             text not null default 'PENDIENTE' check (estado in ('PENDIENTE','PAGADA','VENCIDA')),
  fecha_pago         date,                                   -- día en que quedó PAGADA
  -- Seguimiento de pagos y mora (requisitos 3 y 4)
  pagado                numeric(12,2) not null default 0,    -- abonado a interés + capital
  mora_acumulada        numeric(12,2) not null default 0,    -- mora devengada hasta mora_calculada_hasta
  mora_calculada_hasta  date,                                -- último día ya incluido en mora_acumulada
  mora_pagada           numeric(12,2) not null default 0,
  mora_congelada_hasta  date,                                -- sin mora nueva hasta este día (amortización)
  check (pagado >= 0 and pagado <= cuota),
  unique (prestamo_id, numero)
);
create index ix_cuotas_venc   on cuotas (fecha_vencimiento) where estado <> 'PAGADA';
create index ix_cuotas_estado on cuotas (estado);

-- Pagos (requisito 4): cada fila es un comprobante. numero = N.° de comprobante.
create table pagos (
  id               uuid primary key default gen_random_uuid(),
  numero           bigint generated always as identity unique,
  prestamo_id      uuid not null references prestamos(id),
  trabajador_id    uuid not null references trabajadores(id),
  sede_id          int  not null references sedes(id),
  fecha            date not null,                               -- fecha operativa del sistema
  registrado_en    timestamptz not null default now(),
  tipo             text not null check (tipo in ('PAGO_TOTAL','AMORTIZACION')),
  medio            text not null check (medio in ('EFECTIVO','YAPE','TRANSFERENCIA')),
  monto            numeric(12,2) not null check (monto > 0),
  capital          numeric(12,2) not null,
  interes          numeric(12,2) not null,
  mora             numeric(12,2) not null,
  saldo_pendiente  numeric(12,2) not null,                      -- lo que queda por pagar del préstamo
  cuotas           jsonb not null,                              -- [{numero, capital, interes, mora}]
  check (capital + interes + mora = monto)
);
create index ix_pagos_prestamo on pagos (prestamo_id);

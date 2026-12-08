# Contrato de la API (lo que el frontend puede llamar)

**Versión 2.1 · 08/12/2026** · Decisiones de negocio: `docs/04_requerimientos_funcionales_clarificados.md` §5

La base de datos tiene las **reglas de negocio**. El frontend **no las reimplementa**: llama a estas funciones con `supabase.rpc()` (siempre desde `frontend/src/app/services/`) y muestra lo que devuelven.
Los errores de regla llegan en `error.message` con texto listo para mostrar al usuario (en español).

> Si una función "no se encuentra" después de una actualización de la BD: `notify pgrst, 'reload schema';`

## 0. Cómo llamar

```js
const { data, error } = await supabase.rpc('fn_evaluar_prestamo', {
  p_cliente: clienteId, p_monto: 5000, p_plazo: 6,
});
if (error) { /* mostrar error.message */ }
```
Todos los parámetros van **con nombre** y con el prefijo `p_`.

## 1. Sesión, roles y permisos

1. Login: `supabase.auth.signInWithPassword({ email, password })`.
2. Ficha del trabajador: `trabajadores` filtrado por `auth_user_id = user.id` (`id, nombre, rol, sede_id, sedes(nombre)`).
3. **El trabajador y su sede salen siempre de la sesión** (`fn_sesion()` en la BD): ninguna función recibe `p_trabajador`.
4. Roles:
   | Rol | Puede |
   |---|---|
   | `TRABAJADOR` | Operar (clientes, préstamos, pagos). En `/inicio` ve **solo su sede** |
   | `ASESOR` | Lo mismo, y en `/inicio` puede ver la cartera de **otra sede o de todas** |
   | `ADMIN` | Lo mismo que el trabajador y además el modo demostración (fecha simulada) |
5. Permisos en Supabase: sin sesión (`anon`) no se lee ni se ejecuta nada. Con sesión (`authenticated`) se **leen** las tablas; toda **escritura** pasa por las funciones `SECURITY DEFINER`, que validan las reglas.

## 2. Funciones (RPC)

### `fn_registrar_cliente` → `uuid`
`p_dni` (8 dígitos), `p_nombres`, `p_apellidos` (se guardan en MAYÚSCULAS), `p_telefono` (7 a 15 dígitos), `p_direccion` (opcional), `p_dni_caducidad` (`'AAAA-MM-DD'`, no caducado). Errores: DNI mal formado, duplicado o no vigente.

### `fn_evaluar_prestamo` → `jsonb` (no crea nada)
`p_cliente`, `p_monto`, `p_plazo` (meses), `p_fecha_desembolso` (opcional; **puede ser un día pasado**, nunca futuro; sin valor = fecha del sistema).
```json
{ "aprobable": true, "motivos": [], "estado_cliente": "AL_DIA", "capital_vigente": 0.00,
  "disponible": 10000.00, "monto_maximo": 10000.00, "primera_cuota": 943.85,
  "total_a_pagar": 5386.82, "total_intereses": 386.82, "primer_vencimiento": "2026-11-18" }
```
Si `aprobable` es `false`, mostrar **todos** los `motivos`.

### `fn_aprobar_prestamo` → `uuid`
`p_cliente`, `p_monto`, `p_plazo`, `p_cliente_conforme` (debe ser `true`), `p_fecha_desembolso` (opcional, igual que arriba). Revalida las reglas y crea el préstamo con su cronograma (capital constante). No existe anulación.

### `fn_registrar_pago` → `uuid` (id del pago)
`p_prestamo`, `p_monto` (> 0, máx. 2 decimales, **sin mínimo**: S/ 0.01 es válido; no puede superar el total pendiente), `p_medio` (`EFECTIVO` | `YAPE` | `TRANSFERENCIA`).
- Se aplica a la **deuda más antigua** primero y, dentro de cada cuota, mora → interés → capital.
- Es `PAGO_TOTAL` si cubre lo exigible (todo lo vencido con su mora o, sin vencidas, la próxima cuota); si no, `AMORTIZACION`.
- Una amortización de deuda vencida **congela la mora hasta fin de mes**; desde el día 1 del mes siguiente vuelve a correr el 1% diario sobre el saldo restante.
- Guarda trabajador, sede, fecha operativa, medio y desglose; actualiza estados (`CANCELADO`, `MOROSO → AL_DIA`).

### `fn_comprobante(p_pago)` → `jsonb`
`id, numero, fecha, registrado_en, sede, trabajador, cliente{nombres, apellidos, dni}, prestamo{id, monto, plazo_meses, fecha_desembolso}, tipo, medio, monto, capital, interes, mora, saldo_pendiente, cancelado, cuotas[{numero, capital, interes, mora}]`.

### `fn_cuotas_prestamo(p_prestamo)` → tabla
Cronograma con lo calculado a la fecha del sistema: `pagado, saldo_cuota, mora, mora_pagada, mora_pendiente, total_pendiente, dias_atraso, mora_congelada_hasta`.

### `fn_cartera_inicio(p_sede int default null, p_todas boolean default false)` → tabla
Pantalla `/inicio`: `bloque (MES | MOROSO), color (ROJO | AMARILLO | VERDE | NEUTRO), prestamo_id, cliente_id, dni, nombres, apellidos, sede_id, sede, cuota_numero, fecha_vencimiento, dias_atraso, monto_exigible`.
- `MES`: préstamo vigente sin cuotas vencidas cuya próxima cuota vence en el mes actual (aunque el cliente sea moroso por otro préstamo). `MOROSO`: con al menos una cuota vencida.
- Excluye préstamos cancelados, clientes extrajudiciales, otras sedes y cuotas de meses futuros sin mora.
- Sin parámetros = sede del usuario. Solo el `ASESOR` puede pasar otra `p_sede` o `p_todas = true`.

### `fn_buscar_prestamos(...)` → tabla
Historial `/prestamos`. Parámetros opcionales: `p_cliente uuid`, `p_estado` (`VIGENTE` | `MOROSO` | `PAGADO` | `JUDICIAL`), `p_sede int`, `p_tipo_fecha` (`DESEMBOLSO` | `VENCIMIENTO`), `p_desde`, `p_hasta`, `p_limite` (200). Devuelve `id, cliente_id, dni, nombres, apellidos, sede_id, sede, monto, plazo_meses, fecha_desembolso, estado`.

### Otras
- `fn_deuda_cliente(p_cliente)` → `cuotas_vencidas, deuda_vencida, mora, total_a_regularizar, dias_atraso, vencimiento_mas_antiguo`.
- `fn_capital_vigente(p_cliente)` → capital vigente (tope 10,000).
- `fn_actualizar_estados(p_cliente default null)` → recalcula cuotas vencidas, Moroso, Al día y Extrajudicial (ya la llaman las demás funciones).
- `fn_fecha_hoy()` → fecha operativa (`America/Lima` o la simulada).
- `fn_fijar_fecha_referencia(p_fecha text)` → solo `ADMIN`; `''` vuelve a la fecha real.

## 3. Lectura de tablas (con `.from()`)

| Tabla | Campos principales |
|---|---|
| `clientes` | `id, dni, dni_caducidad, nombres, apellidos, telefono, direccion, estado (AL_DIA/MOROSO/EXTRAJUDICIAL), fecha_moroso, fecha_extrajudicial, sede_registro_id` |
| `prestamos` | `id, cliente_id, sede_id, trabajador_id, monto, plazo_meses, tea, fecha_desembolso, estado (VIGENTE/CANCELADO)` |
| `cuotas` | `id, prestamo_id, numero, fecha_vencimiento, cuota, capital, interes, saldo, estado (PENDIENTE/PAGADA/VENCIDA), fecha_pago, pagado, mora_acumulada, mora_pagada, mora_congelada_hasta` |
| `pagos` | `id, numero, prestamo_id, trabajador_id, sede_id, fecha, registrado_en, tipo, medio, monto, capital, interes, mora, saldo_pendiente, cuotas` |
| `sedes` | `id, nombre, ciudad` |

**Solo lectura** desde el frontend: las tablas no aceptan `insert`/`update`/`delete` del rol `authenticated`.

## 4. Reglas de presentación

- Montos: `S/ 1,234.50`. Fechas: `DD/MM/AAAA`.
- `/inicio`, por prioridad: **negro** (pago recién aplicado, unos segundos), **rojo** (moroso), **amarillo** (vence hoy), **verde** (vence el resto de la semana, lunes a domingo), **neutro** (resto del mes).
- Antes de aprobar: resumen (monto, plazo, cuota, total, primer vencimiento) + casilla de conformidad.

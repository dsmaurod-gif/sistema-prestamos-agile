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
   | `ASESOR_SEDE` | Asesor de una sucursal (uno por sede). Opera clientes, préstamos y pagos. En `/inicio` arranca en su sede y puede cambiar el filtro de sede |
   | `ASESOR_GENERAL` | Lo mismo, pero en `/inicio` arranca en **todas las sedes** |
   | `ADMIN` | Lo mismo que el asesor general y además el modo demostración (fecha simulada) |
5. Permisos en Supabase: sin sesión (`anon`) no se lee ni se ejecuta nada. Con sesión (`authenticated`) se **leen** las tablas; toda **escritura** pasa por las funciones `SECURITY DEFINER`, que validan las reglas.

## 2. Funciones (RPC)

### `fn_registrar_cliente` → `uuid`
`p_dni` (8 dígitos), `p_nombres`, `p_apellidos` (se guardan en MAYÚSCULAS), `p_telefono` (7 a 15 dígitos), `p_direccion` (opcional), `p_dni_caducidad` (`'AAAA-MM-DD'`, no caducado). Opcionales: `p_verificado` (`true` = nombres traídos de RENIEC; el nombre y el DNI de un cliente verificado ya no se pueden modificar), `p_ruc` (11 dígitos, empieza con 10 o 20) y `p_razon_social` (obligatoria con el RUC, y solo con el RUC). Errores: DNI mal formado, duplicado o no vigente; RUC inválido.

**Edge Functions de identidad** (secret `PERU_API_TOKEN`, proveedor decolecta): `consultar-dni` `{ dni }` → `{ existe, nombres, apellidos }` y `consultar-ruc` `{ ruc }` → `{ existe, ruc, razon_social, estado, condicion }`. Si el servicio no responde devuelven 502 y la pantalla ofrece el ingreso manual con confirmación (cliente no verificado). Solo se acepta un RUC ACTIVO y HABIDO.

### `fn_evaluar_prestamo` → `jsonb` (no crea nada)
`p_cliente`, `p_monto`, `p_plazo` (meses), `p_fecha_desembolso` (opcional; **puede ser un día pasado**, nunca futuro; sin valor = fecha del sistema).
```json
{ "aprobable": true, "motivos": [], "estado_cliente": "AL_DIA", "capital_vigente": 0.00,
  "disponible": 10000.00, "monto_maximo": 10000.00, "primera_cuota": 898.98,
  "total_a_pagar": 5386.82, "total_intereses": 386.82, "primer_vencimiento": "2026-11-18" }
```
Si `aprobable` es `false`, mostrar **todos** los `motivos`.

### `fn_aprobar_prestamo` → `uuid`
`p_cliente`, `p_monto`, `p_plazo`, `p_cliente_conforme` (debe ser `true`), `p_fecha_desembolso` (opcional, igual que arriba). Revalida las reglas y crea el préstamo con su cronograma (cuota fija: todas las cuotas iguales). No existe anulación.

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

### Cobro con QR de Yape (`sql/13_cobros_yape.sql`)
Flujo: el trabajador crea un cobro con monto fijo → el QR lleva `/pagar/{token}` → el cliente paga con su celular de Yape y el código de 6 dígitos de la app (Mercado Pago, sandbox con llaves `TEST-`) → la pantalla del trabajador consulta el estado y la Edge Function registra el pago con `fn_registrar_pago(..., 'YAPE')`. Si el script 13 no está aplicado, la interfaz conserva el registro manual de Yape.
- `fn_crear_cobro(p_prestamo, p_monto)` → `id, numero, token, monto, vence_en` (vigencia: parámetro `cobro_minutos`, 15; tope: `yape_monto_maximo`, 2000).
- `fn_cobro_publico(p_token)` → `id, numero, monto, estado, vence_en, mp_payment_id`. Sin sesión; es lo único que ve el cliente.
- `fn_cobro_cancelar(p_cobro)`. `fn_cobro_obtener`, `fn_cobro_asociar_pago` y `fn_cobro_registrar` las usan las Edge Functions (las dos últimas exigen el secreto compartido).
- Edge Function `pagar-cobro` (pública): `{token, celular, otp, email}` → `{estado: APROBADO|RECHAZADO|EN_PROCESO, mensaje}`. El monto sale siempre de la base de datos.
- Edge Function `estado-cobro` (sesión del trabajador): `{cobro}` → `{estado: PENDIENTE|REGISTRADO|CANCELADO|EXPIRADO, pago_id?, intento?, mensaje?}`. Confirma con Mercado Pago (aprobado, mismo cobro, método Yape, monto exacto) antes de registrar; es idempotente.
- Parámetro `yape_requiere_cobro`: `NO` (por defecto) permite también el Yape manual; `SI` exige el QR. La pantalla ya solo ofrece el QR para Yape; ponga `SI` para que la base de datos también lo exija.

### Detalle del pago y registro automático (`sql/21_detalle_cobro.sql`)
- `fn_detalle_pago(p_prestamo, p_monto)` → `{mora, interes, capital, cuotas: [{numero, completa, mora, interes, capital}]}`. Solo lectura y con sesión: reparte el monto como `fn_registrar_pago` (mora → interés → capital, la deuda más antigua primero) sin registrar nada. `completa` indica que el pago deja esa cuota pagada del todo. `null` si el monto no es mayor a 0.
- `fn_crear_cobro` guarda ese detalle en `cobros.detalle` y lo devuelve (`detalle`); `fn_cobro_publico` también lo devuelve, así el asesor y el cliente ven la misma cifra. El pago real lo sigue repartiendo `fn_registrar_pago`.
- `fn_cobro_registrar_servidor(p_token, p_secreto, p_mp_payment_id, p_mp_monto)` → id del pago. La llama `pagar-cobro` apenas Mercado Pago aprueba un pago de Yape (la función lo confirma antes con Mercado Pago: mismo cobro, método Yape, monto exacto). No exige la sesión del asesor: registra el pago a nombre del trabajador que creó el cobro, solo con el secreto compartido; es idempotente. Si falla, `pagar-cobro` no avisa error al cliente (ya pagó) y `estado-cobro` lo registra después.
### Boleta de demostración (`sql/15_boleta.sql`)
- `fn_boleta(p_pago)` → lo de `fn_comprobante` más `boleta {razon_social, nombre_comercial, ruc, direccion, serie, igv_porcentaje, op_gravada, igv, op_inafecta, importe_total}`. El interés lleva el IGV incluido, la mora es inafecta y el capital no forma parte del importe total.
- `fn_cobro_boleta(p_token)` → la misma boleta para quien pagó con QR (sin sesión), solo con el cobro `REGISTRADO` y durante 24 horas; si no, `null`.
- Parámetros: `empresa_razon_social`, `empresa_nombre_comercial`, `empresa_ruc`, `empresa_direccion`, `boleta_serie`, `igv_tasa`.
- Es solo el diseño: no se firma ni se envía a SUNAT.

### Cobro con tarjeta (`sql/14_cobros_tarjeta.sql`)
Mismo flujo que Yape, con el medio **Transferencia** (el pago se registra con `fn_registrar_pago(..., 'TRANSFERENCIA')`). El trabajador elige Transferencia y pulsa «Cobrar con tarjeta (QR)»; el cliente abre `/pagar/{token}` y paga en el formulario seguro de Mercado Pago (Card Payment Brick, con los colores del sistema). Los datos de la tarjeta nunca pasan por este sistema: el navegador solo entrega un token de un solo uso. Sin cuotas (`installments: 1`) y sin 3DS por ahora.
- `fn_crear_cobro(p_prestamo, p_monto, p_medio default 'YAPE')`: `p_medio` es `YAPE` o `TRANSFERENCIA`. El tope `yape_monto_maximo` solo aplica a Yape. `fn_cobro_publico` y `fn_cobro_obtener` devuelven además `medio`.
- Parámetro `cobro_tarjeta`: `SI` (por defecto) habilita el cobro con tarjeta; `NO` lo desactiva.
- Edge Function `pagar-cobro` con `{token, accion: 'configuracion'}` → `{publicKey, monto}` (la llave pública de Mercado Pago y el monto fijo, solo para un cobro de tarjeta pendiente).
- Edge Function `pagar-cobro` con `{token, email, tarjeta: {token, payment_method_id, issuer_id?, identificacion_tipo?, identificacion_numero?}}` → `{estado, mensaje}`. El monto sale de la base de datos; un cobro de Yape no se paga con tarjeta ni al revés.
- `estado-cobro` confirma un cobro de tarjeta si el pago está aprobado, es de ese cobro, es de tipo `credit_card` o `debit_card` y el monto es exacto.
- Despliegue: ejecutar primero el script 14 y luego `npx supabase functions deploy pagar-cobro estado-cobro`. El frontend nuevo sigue funcionando con la base anterior, solo para Yape.


- Secretos de las Edge Functions: `MP_ACCESS_TOKEN`, `MP_PUBLIC_KEY`, `COBRO_SECRET`; el mismo valor de `COBRO_SECRET` va en la fila `cobro_secreto` de la tabla `secretos`.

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

### Transferencia con voucher (`sql/18` a `sql/20`)
Se registra como **pago al instante**: no hay estado pendiente ni confirmación posterior.
- `fn_registrar_pago_transferencia(p_prestamo, p_monto, p_fecha_operacion, p_referencia, p_canal, p_voucher_base64)` → uuid (id del **pago**). Valida el voucher (JPG/PNG/PDF por contenido, ≤ `voucher_max_kb`), la fecha (no futura, ≤ `dias_max_voucher`), N.° de operación y voucher no repetidos, monto ≤ pendiente a esa fecha, y registra el pago con `fn_registrar_pago` con la fecha del voucher. Guarda el voucher en `transferencias` (estado `REALIZADO`). Un TRABAJADOR solo de su sede.
- `fn_registrar_pago` **no admite** el medio `TRANSFERENCIA` directo: solo por la función anterior o por el cobro con tarjeta de Mercado Pago (`app.cobro_ok`).
- `fn_voucher_transferencia(p_id)` → `{mime, base64}` (el comprobante lo muestra).
- `fn_detectar_canal(p_referencia)`: sugiere `AGENTE` (6-7 dígitos) o `APP_BANCO` (8-12); parámetros `op_*`.
- `fn_comprobante` incluye `transferencia {id, canal, estado, voucher_mime, verificado_ia}` cuando el pago viene de una transferencia.

### Verificación del voucher con IA, antes de registrar (`sql/19_lectura_ia_voucher.sql` + Edge Function `verificar-voucher`)
Todo apagado por defecto (parámetros en `parametros`): `lectura_ia_voucher`, `ia_confianza_min` (0.85), `ia_destinatarios` (nombres separados por `;`; compara las 2 primeras letras de cada palabra, en cualquier orden, y admite variantes sin segundo nombre), `ia_cuentas` (cuentas/CCI separados por `;`; el voucher debe coincidir en los últimos 4 dígitos o más; basta que coincida nombre o cuenta), `ia_verificaciones_hora` (30).
Con `lectura_ia_voucher` = `on` **no se puede registrar el pago por transferencia sin que la IA haya verificado el voucher**:
- `fn_config_lectura_ia()` → `{activa}` (la pantalla decide si pide la verificación).
- Edge Function `verificar-voucher` (POST `{prestamo_id, monto, fecha_operacion, referencia, voucher_base64}`, requiere sesión). Con la sesión del trabajador llama a `fn_preparar_verificacion` (mismas reglas que el registro; límite por hora), manda la imagen a Gemini (secreto `GEMINI_API_KEY`, opcional `GEMINI_MODEL`) y guarda el veredicto con `fn_resolver_verificacion`. Responde `{verificacion_id, veredicto, motivos, leido}`.
- `fn_resolver_verificacion(p_id, p_datos, p_error)`: **solo `service_role`** (el navegador no puede inventar un «verificado»). Compara lo leído con lo ingresado (monto, fecha, N.° de operación, destinatario por las 2 primeras letras de cada palabra, señales de edición, confianza) → `VERIFICADO` | `REVISAR` (con motivos) | `SIN_VERIFICAR` (la IA falló).
- `fn_registrar_pago_transferencia` exige una verificación `VERIFICADO`, de quien registra, de los últimos 30 min, sin usar y con **exactamente** los mismos datos y el mismo archivo; la consume (si el pago no procede, no se gasta). Sin ella responde «Verifique el voucher antes de registrar el pago…». Con la IA apagada se registra sin verificar.
- Sin revisión humana ni tope de monto. La IA solo lee una imagen: no sabe si el dinero llegó.

# Especificación Funcional Clarificada — Gestión de Cartera, Mora y Pagos

Documento de requerimientos funcionales alineado a la arquitectura, entidades, estados y flujos actuales del repositorio (`prestamos`, `cuotas`, `clientes`, `trabajadores`, `sedes`).

---

## Alineación previa con el modelo actual del sistema

Para evitar malentendidos al implementar, se toman los nombres y estados reales del proyecto:
- **Sesión y sucursal:** El usuario autenticado tiene una ficha en `trabajadores` con su `rol` (`ASESOR_SEDE`, `ASESOR_GENERAL` o `ADMIN`) y su sucursal asignada (`sede_id` / `sedes.nombre`).
- **Estados reales en el sistema:**
  - En `prestamos`: `VIGENTE` y `CANCELADO` (este último equivale a préstamo **pagado** en su totalidad).
  - En `cuotas`: `PENDIENTE`, `VENCIDA` y `PAGADA`.
  - En `clientes`: `AL_DIA`, `MOROSO` y `EXTRAJUDICIAL` (este último equivale a cartera **judicial** / cobranza externa).
- **Fecha vigente del sistema:** Todas las comparaciones de día, semana y mes actual usan la fecha operativa del sistema (`America/Lima`, respetando la `fecha_referencia` simulada cuando el Modo Demostración está activo).

---

## 1. Pantalla principal, distribución de tablas, filtros y acceso a "Ver más" / Historial

### 1.1 Carga inicial y filtro automático por sucursal
- Al ingresar a la pantalla principal (`/inicio`), el sistema debe filtrar automáticamente la información operativa por la **sucursal (`sede_id`) del usuario logueado**.
- Esta regla aplica de forma predeterminada al iniciar sesión para mostrar únicamente la cartera operativa de la sede activa.

### 1.2 Criterio de inclusión y exclusión en la vista principal
En la vista principal (`/inicio`) solo deben mostrarse préstamos en estado `VIGENTE` cuyos clientes no estén en `EXTRAJUDICIAL`, divididos en dos grupos:
1. **Préstamos vigentes del mes actual:** Préstamos `VIGENTE` (de clientes `AL_DIA`) cuya próxima cuota `PENDIENTE` vence dentro del **mes calendario actual**.
2. **Préstamos morosos:** Préstamos `VIGENTE` que tengan al menos una cuota en estado `VENCIDA` (clientes en estado `MOROSO`), sin importar el mes en que venció la cuota.

**Exclusiones estrictas de la vista principal:**
- Préstamos en estado `CANCELADO` (pagados totalmente), salvo durante el breve lapso visual temporal posterior al pago descrito en el punto 2.
- Préstamos pertenecientes a clientes en estado `EXTRAJUDICIAL` (judiciales).
- Préstamos cuya `sede_id` sea distinta a la del usuario logueado.
- Préstamos `VIGENTE` cuya próxima cuota `PENDIENTE` venza en un mes posterior al mes calendario actual y que no tengan cuotas `VENCIDA`.

### 1.3 Distribución en dos bloques paralelos
La sección operativa de la pantalla principal debe organizarse en **dos bloques o tablas paralelas** (en escritorio, una al lado de la otra; en pantallas pequeñas, apiladas):
- **Bloque izquierdo — Préstamos vigentes del mes:** Lista los préstamos con cuota por vencer en el mes calendario actual, ordenados por fecha de vencimiento más próxima.
- **Bloque derecho — Préstamos morosos:** Lista los préstamos con cuotas vencidas, ordenados por mayor antigüedad de vencimiento o días de atraso.

Cada fila debe mostrar como mínimo: datos del cliente (nombre y DNI), monto/cuota exigible, fecha de vencimiento (o días de atraso en morosos), indicador visual de color según vencimiento y acceso directo al detalle/registro de pago.

### 1.4 Definición arquitectónica del botón "Ver más" / Historial
Considerando la estructura actual de navegación del sistema, **el botón "Ver más" (o "Ver historial completo") debe redirigir a la ruta dedicada `/prestamos`** (la pantalla existente de listado general de préstamos), en lugar de desplegar una tercera tabla expandida dentro de `/inicio`.

**Justificación funcional:**
- La pantalla `/inicio` cumple el rol de tablero operativo diario enfocado en cobros del mes y morosidad de la sede actual.
- La ruta `/prestamos` ya está diseñada como vista de consulta amplia con panel lateral de filtros y modal de detalle del préstamo.
- Al ingresar a `/prestamos` mediante "Ver más", el usuario podrá consultar los registros excluidos de la vista principal (préstamos `CANCELADO`/pagados, cartera `EXTRAJUDICIAL`/judicial, préstamos de meses futuros y de **otras sucursales**) utilizando los filtros de búsqueda:
  - **Cliente:** búsqueda por DNI o nombre/apellidos.
  - **Estado:** filtro que permita distinguir vigentes, morosos, pagados (`CANCELADO`) y judiciales (`EXTRAJUDICIAL`).
  - **Sucursal (`sede_id`):** selector de sede específica o "Todas las sedes".
  - **Rango de fechas:** filtro por fecha de desembolso o vencimiento (desde / hasta).

---

## 2. Código de colores por vencimiento y estado temporal post-pago

### 2.1 Jerarquía visual de colores
Cada registro visible en las tablas de la pantalla principal debe mostrar un indicador de color evaluado según la siguiente **jerarquía estricta de prioridad** (de mayor a menor precedencia, evitando solapamientos dentro del mismo mes):

1. **Negro (Prioridad 1 — Estado transitorio post-pago):**
   - Se aplica únicamente cuando se acaba de completar en esa sesión el pago de la cuota exigible del mes o la cancelación total del préstamo/deuda atrasada.
2. **Rojo (Prioridad 2 — Moroso):**
   - Préstamos con al menos una cuota `VENCIDA` (fecha de vencimiento estrictamente anterior al día actual del sistema).
3. **Amarillo (Prioridad 3 — Vence hoy):**
   - Préstamos `VIGENTE` cuya próxima cuota `PENDIENTE` tiene `fecha_vencimiento` igual al **día actual**.
   - **Regla de desempate:** El color amarillo tiene prioridad sobre el verde; aunque el día actual pertenezca a la semana en curso, debe mostrarse en amarillo y nunca en verde.
4. **Verde (Prioridad 4 — Vence esta semana, excluyendo hoy):**
   - Préstamos `VIGENTE` cuya próxima cuota `PENDIENTE` vence dentro de los **días restantes de la semana calendario actual** (estrictamente posterior al día actual y hasta el fin de la semana en curso).
5. **Color neutro / estándar (Prioridad 5 — Resto del mes actual):**
   - Préstamos `VIGENTE` cuya próxima cuota `PENDIENTE` vence dentro del **mes calendario actual**, pero en una semana posterior a la semana en curso.

### 2.2 Comportamiento temporal del color negro al registrar un pago
- Al confirmarse un pago que regulariza la cuota del mes actual, liquida la deuda vencida o cancela por completo el préstamo (`CANCELADO`), el registro **no debe desaparecer de golpe** de la tabla principal.
- Como confirmación visual inmediata para el trabajador, la fila cambia a **color negro** (con etiqueta/estado visual de pago aplicado) y permanece visible en la tabla durante un **tiempo breve** (temporizador temporal de unos segundos mientras la vista siga abierta).
- Transcurrido ese tiempo breve (o si el usuario recarga la pantalla), el sistema **retira automáticamente** el registro de la vista principal de `/inicio`, quedando disponible únicamente para consulta en el historial (`/prestamos`).
- *Nota:* Si el cliente solo realizó una amortización parcial de una deuda atrasada (sin cubrir el total adeudado), el préstamo sigue teniendo saldo vencido pendiente, por lo que no pasa a negro ni se retira de la lista de morosos (solo se actualiza su saldo y se congela la mora según el punto 3).

---

## 3. Cálculo, congelamiento y reactivación de mora (1% diario)

### 3.1 Devengo diario de la mora
- Toda cuota en estado `VENCIDA` genera una mora del **1% diario** a partir del día calendario siguiente a su `fecha_vencimiento`.
- Mientras no exista un abono que reduzca o regularice la deuda vencida, la mora se acumula diariamente hasta la fecha operativa vigente del sistema.

### 3.2 Congelamiento por amortización parcial dentro del mes en curso
- Si el cliente realiza una **amortización parcial** sobre una deuda atrasada (paga una parte del total adeudado, pero queda saldo pendiente):
  1. El abono se descuenta de la deuda exigible (registrando el pago y reduciendo el saldo pendiente).
  2. **Se detiene (congela) el cálculo diario de nueva mora** desde el día de esa amortización hasta el **último día del mes calendario en curso**.
  3. Durante lo que reste de ese mes calendario, la mora acumulada hasta el momento del abono no seguirá incrementándose cada día.

### 3.3 Reactivación al cambio de mes
- Al iniciar el **siguiente mes calendario** (desde el día 1 del nuevo mes), el sistema verifica si el préstamo/cuota todavía mantiene saldo vencido pendiente de pago.
- Si existe saldo pendiente:
  - **Se reactiva el cobro diario de mora del 1%**.
  - El 1% diario del nuevo periodo se calcula **únicamente sobre el saldo pendiente restante** (descontando lo ya amortizado), y no sobre el monto original previo a la amortización.
- Si el cliente completa el pago total de lo vencido y su mora, la mora deja de generarse y el cliente pasa de `MOROSO` a `AL_DIA` (siempre que no tenga otras cuotas vencidas ni esté en estado `EXTRAJUDICIAL`).

---

## 4. Registro de pagos y emisión de comprobante

### 4.1 Flujo de registro de pago
- Desde el detalle de un préstamo (accesible tanto desde la pantalla principal `/inicio` como desde `/prestamos` o la ficha del cliente `/clientes/:id`), el trabajador puede registrar el pago de una cuota o deuda atrasada.
- **Orden de prelación:** No se permite pagar cuotas futuras mientras existan cuotas anteriores sin cancelar; los pagos se aplican comenzando por la deuda más antigua.
- **Modalidades de pago permitidas:**
  - **Pago total:** Cubre el íntegro de la cuota (o cuotas) seleccionada(s) más la mora acumulada correspondiente.
  - **Amortización parcial:** Permite ingresar un monto menor al total adeudado para reducir el saldo pendiente (aplicando la regla de congelamiento de mora si corresponde a deuda atrasada).
- **Medios de pago:** El trabajador debe seleccionar obligatoriamente uno de los siguientes medios de pago:
  - **Efectivo**
  - **Yape**
  - **Transferencia**
- **Validaciones:** El monto ingresado debe ser mayor a cero, no puede superar el total pendiente del préstamo/cuota exigible según las reglas del negocio, y toda operación debe registrar quién la realizó (`trabajador_id`), desde qué sucursal (`sede_id`), la fecha operativa del sistema, el medio de pago y el desglose aplicado.

### 4.2 Emisión y entrega de comprobante de pago
- Inmediatamente después de confirmar el pago exitosamente, el sistema debe **generar y presentar el comprobante de pago** en un formato listo para imprimir o descargar (análogo al visor de impresión del contrato ya existente) para su entrega al cliente.
- El comprobante debe incluir como mínimo:
  - Identificador o número único de operación/comprobante.
  - Fecha y hora del pago, sucursal (`sedes.nombre`) y trabajador que atendió.
  - Datos del cliente (nombres, apellidos y DNI).
  - Referencia del préstamo y número(s) de cuota(s) afectada(s).
  - Tipo de operación (**Pago total** o **Amortización**) y medio de pago (**Efectivo**, **Yape** o **Transferencia**).
  - Desglose del importe pagado (capital, interés y mora si corresponde), monto total recibido y **saldo pendiente restante** (o indicación de préstamo cancelado si se liquidó por completo).

---

## 5. Decisiones confirmadas (08/12/2026)

Puntos que la especificación no definía, confirmados por el equipo:

1. **Roles y sedes:** Todos los roles pueden elegir cualquier sede o "Todas las sedes" en `/inicio` (con los colores de vencimiento de la sede elegida); el `ASESOR_SEDE` (un asesor por sucursal) arranca en su sede y el `ASESOR_GENERAL` y el `ADMIN` en todas. Cualquier usuario consulta y cobra préstamos de cualquier sede desde `/prestamos` (punto 1.4). La restricción de `/inicio` se valida en la base de datos.
2. **Bloque del mes:** se evalúa por préstamo. Un préstamo sin cuotas vencidas cuya próxima cuota vence este mes aparece aunque su cliente esté `MOROSO` por otro préstamo.
3. **Préstamos con fecha pasada:** las cuotas que ya vencieron al registrarlo quedan `VENCIDA` y cobran mora desde el día siguiente a su vencimiento.
4. **Base de la mora:** 1% diario simple (no compuesto) sobre lo que falta pagar de la cuota (capital + interés).
5. **Semana calendario:** de lunes a domingo.
6. **Color negro:** dura 5 segundos y solo en la pantalla donde se registró el pago.
7. **Pago total:** cubre lo exigible hoy (todo lo vencido con su mora o, sin vencidas, la próxima cuota) o cancela el préstamo completo. No se eligen cuotas sueltas, porque el orden de prelación aplica siempre lo más antiguo primero.

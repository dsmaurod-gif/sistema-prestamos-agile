# Sistema de Gestión de Préstamos (MVP) — Agile Development

Sistema web para las 5 sedes (Chimbote, Trujillo, Chiclayo, Piura, Tumbes). Lo usan un administrador, un asesor general (todas las sedes) y un asesor por cada sede.

**Stack:** Angular 22 + Tailwind CSS 4 (frontend) · Supabase: PostgreSQL con las reglas de negocio en funciones PL/pgSQL, expuestas por PostgREST, y Supabase Auth.

## Pantallas

| Ruta | Qué hace |
|---|---|
| `/inicio` | Una sola tabla de préstamos con filtros. Sin filtros muestra la cartera de la sede (vigentes con una cuota por cobrar en el mes y morosos); con Anterior y Siguiente se navega por mes: cada mes muestra las cuotas que vencen en él (sin pagar) y los morosos de hoy, y en Pagados los préstamos sin deuda vencida con la cuota de ese mes pagada (un adelanto cuenta en el mes en que vencía la cuota); Judiciales muestra todos los clientes judiciales. El color del estado indica el vencimiento (amarillo hoy, verde esta semana, rojo moroso; solo en el mes actual) y se puede cobrar desde la fila. Los pagados, judiciales y otras sedes se ven al buscarlos. Un cliente judicial no admite pagos y un préstamo con cuotas vencidas avisa "Debes cancelar tus deudas". El asesor puede elegir otra sede o todas. "Ver más" lleva a `/prestamos` |
| `/prestamos` | Historial con filtros (cliente, estado vigente/moroso/pagado/judicial, sede, rango de fechas), detalle, registro de pagos con comprobante imprimible y contrato |
| `/prestamos/nuevo` | Evaluación y aprobación (admite fecha de desembolso pasada) |
| `/clientes`, `/clientes/:id` | Búsqueda, registro y ficha del cliente |
| `/demo` | Solo ADMIN: fecha simulada |

## Estructura

```
/docs       HU y criterios (03), especificación de cartera, mora y pagos (04), contrato de API
/sql        01_schema, 02_funciones, 03_seed_base, 04_seed_demo, 05_vincular_auth (en ese orden); 06 migra bases v1.3; 12 renombra a "Asesor X" a los trabajadores de una base ya desplegada
/scripts    Configuración del frontend y despliegue local (scripts/local)
/tests      db (integración con PGlite), api (permisos vía PostgREST), e2e (Gherkin + Playwright)
/frontend   Aplicación Angular
  src/app/core         Cliente de Supabase, tipos del contrato, guardias y formato
  src/app/services     Única capa que llama a Supabase
  src/app/pages        Una página por pantalla
  src/app/components   Layout, aviso, registro de pago, comprobante y contrato
```

## Base de datos (Supabase)

En una base nueva, ejecutar en el SQL Editor: `01_schema.sql`, `02_funciones.sql`, `03_seed_base.sql`, opcionalmente `04_seed_demo.sql` (datos de ejemplo) y, tras crear los usuarios en Authentication, `05_vincular_auth.sql`.
Usuarios previstos: `trabajador.<ciudad>@prestamos.demo` (asesor de cada sede), `asesor@prestamos.demo` (asesor general) y `admin@prestamos.demo`.

> **Base ya desplegada con la v1.3** (bitácora, RUC, sin tabla `pagos`): ejecutar una vez `06_migrar_desde_v1_3.sql`, luego `02_funciones.sql` y, tras crear el usuario del asesor, `05_vincular_auth.sql`. Conserva clientes, préstamos y cuotas.

> **Cobro con QR de Yape (opcional):** el integrador ejecuta `13_cobros_yape.sql` y inserta en la tabla `secretos` la fila `cobro_secreto` (un valor aleatorio). Luego, con la CLI de Supabase: `npx supabase secrets set MP_ACCESS_TOKEN=… MP_PUBLIC_KEY=… COBRO_SECRET=<el mismo valor>` y `npx supabase functions deploy pagar-cobro estado-cobro --project-ref <ref>`. Con llaves `TEST-` de Mercado Pago el dinero es simulado (celular `111111111`, código `123456` = aprobado). Para probarlo en local: `npx supabase functions serve --env-file <archivo ignorado por git>`. Detalle en `docs/CONTRATO_API.md`.

> **Cobro con tarjeta (opcional):** además, el integrador ejecuta `14_cobros_tarjeta.sql` (después del 13) y vuelve a desplegar `pagar-cobro` y `estado-cobro`. No necesita secretos nuevos. **Desde «Registrar pago» ya no se ofrece:** Transferencia se registra solo con voucher. El código del cobro con tarjeta se conserva sin uso en pantalla; `cobro_tarjeta = NO` lo desactiva del todo.

> **Boleta de demostración:** el integrador ejecuta `15_boleta.sql` (después del 14). Cada pago muestra un comprobante con el formato de boleta de venta electrónica, para imprimir o descargar en PDF. No se envía a SUNAT ni tiene valor tributario; los datos ficticios de la empresa se cambian en la tabla `parametros`. Sin el script, la app sigue mostrando el comprobante simple.

> **Pago con voucher:** el integrador ejecuta `16_pago_con_voucher.sql` (después del 15). Si el cliente pagó antes por transferencia o depósito (por ejemplo, la cuota vencía un domingo), el trabajador registra el pago con la fecha y el N.° de operación del voucher (máximo 7 días atrás, sin repetir operación). La mora se calcula solo hasta esa fecha y la boleta muestra el voucher.

> **Semana que cruza de mes:** el integrador ejecuta `22_cartera_semana.sql` (después del 02). En `/inicio`, en el mes actual, también aparecen en verde las cuotas que vencen en lo que resta de la semana (lunes a domingo) aunque caigan en el mes siguiente. Al ver otro mes no cambia nada.

> **Yape solo con QR, con detalle y registro automático:** el integrador ejecuta `21_detalle_cobro.sql` (después del 20) y vuelve a desplegar `pagar-cobro` (`npx supabase functions deploy pagar-cobro --project-ref <ref>`; requiere rol Administrador en Supabase). En «Registrar pago» el medio Yape ya no se registra a mano ni con voucher: solo con «Cobrar con QR de Yape», con el asesor presente. Antes de cobrar, y en la ventana del QR y en la página del cliente, se muestra de qué se compone el pago (mora, interés, capital y qué cuotas cubre; la base lo calcula con la misma regla que `fn_registrar_pago`). El pago se registra apenas Mercado Pago lo aprueba, aunque el asesor haya cerrado su pantalla (`fn_cobro_registrar_servidor`, solo con el secreto compartido); si eso falla, el cobro queda pendiente y la pantalla del asesor lo registra. Para que la base también exija el QR: `update parametros set valor = 'SI' where clave = 'yape_requiere_cobro';`.

> **Transferencia con voucher:** el integrador ejecuta `18_transferencias.sql` (después del 16), `19_lectura_ia_voucher.sql` y `20_transferencia_directa.sql`. El cliente paga por su cuenta (agente o app del banco); en «Registrar pago» → Transferencia, el trabajador ingresa N.° de operación, fecha, monto y el voucher (JPG, PNG o PDF, obligatorio). **El pago queda registrado al instante** (con la fecha del voucher: sin mora posterior) y se emite el comprobante con los datos y el voucher: no hay estado pendiente ni bandeja de confirmación. El sistema valida el archivo (tipo real, tamaño, que no esté dañado) y que no se repita el N.° de operación ni el mismo voucher; por los dígitos del número sugiere si fue en agente o en app (solo una sugerencia). Las transferencias solo entran por este camino (o por el cobro con tarjeta de Mercado Pago): `fn_registrar_pago` ya no admite el medio TRANSFERENCIA directo.
> **Verificación del voucher con IA, antes de registrar (opcional):** el integrador ejecuta `19_lectura_ia_voucher.sql` (y luego `20`; el `17` después de todos). Con la CLI de Supabase: `npx supabase secrets set GEMINI_API_KEY=…` y `npx supabase functions deploy verificar-voucher --project-ref <ref>`. Luego, en `parametros`: `ia_destinatarios` (nombres que reciben el pago, separados por `;`; se aceptan variantes: sin segundo nombre, otro orden o recortado) y/o `ia_cuentas` (números de cuenta y CCI separados por `;`; el voucher puede mostrarlos completos o solo con los últimos 4 dígitos o más). El voucher es válido si coincide el nombre **o** la cuenta y `lectura_ia_voucher` = `on`. Con eso, el botón de registrar el pago por transferencia **se habilita solo después de que Gemini verifique el voucher**: lee monto, fecha, N.° de operación y destinatario y la base los compara con lo ingresado (`VERIFICADO`, `REVISAR` con los motivos o `SIN_VERIFICAR`). La base de datos también lo exige, así que no se puede saltar. Si Gemini falla, no se puede registrar la transferencia (se usa otro medio de pago); si la caída es larga, `lectura_ia_voucher` = `off` registra las transferencias sin verificar. **No hay revisión humana ni tope de monto:** los controles son el destinatario obligatorio, las señales de edición, la confianza mínima y que no se repitan el N.° de operación ni el archivo. **Use la llave de pago de Gemini** (la gratuita permite a Google usar los vouchers): los vouchers llevan datos de terceros. Sondeo: `scripts/local/probar-gemini.mjs`.
>
> **N.° de operación solo numérico:** el integrador ejecuta `27_operacion_solo_digitos.sql` (después del 20). Las transferencias nuevas admiten solo números, de 6 a 12 dígitos.


> **Datos para la presentación:** `17_seed_presentacion.sql` agrega clientes y préstamos ficticios (DNI 8000xxxx) en las 5 sedes, pensados para la fecha simulada 14/12/2026. Se puede volver a ejecutar sin duplicar.

## Desarrollo

1. Copiar `.env.example` a `.env` (en la raíz) con la URL y la llave **pública** de Supabase.
2. `npm install` (raíz) y `npm --prefix frontend install`.
3. `npm --prefix frontend start` y abrir http://localhost:4200. Genera `frontend/src/environments/environment.ts` a partir del `.env` (no se sube a git).
4. Antes de un PR: `npm --prefix frontend run lint`, `npm --prefix frontend run build` y las pruebas.

### Entorno local sin Supabase ni Docker

`npm run local` levanta PostgreSQL embebido (puerto 54429), PostgREST (54422, se descarga a `.local/`) y una pasarela en http://127.0.0.1:54421 que emula Supabase Auth y la API REST. Carga los scripts y los datos de ejemplo; la contraseña de todos los usuarios es `Demo1234!`. Para usarlo con el frontend, en otra terminal (la llave pública la imprime `npm run local`):

```bash
SUPABASE_URL=http://127.0.0.1:54421 SUPABASE_PUBLISHABLE_KEY=<llave pública> npm --prefix frontend start
```

## Pruebas

| Comando | Tipo | Herramientas |
|---|---|---|
| `npm run test:db` | Integración de la BD: cronograma, estados, mora, préstamos, pagos, cartera, historial | Vitest + PGlite |
| `npm --prefix frontend test` | Unitarias del frontend | Vitest + jsdom (`@angular/build:unit-test`) |
| `npm run test:api` | Permisos reales a través de PostgREST (levanta el entorno local) | Vitest |
| `npm run test:e2e` | Comportamiento de usuario en el navegador (`tests/e2e/features/*.feature`, en español) | Playwright + playwright-bdd |

La primera vez: `npx playwright install chromium`.

### Contra Supabase real (Docker)

Para probar con los servicios reales de Supabase (Auth, PostgREST y PostgreSQL) en lugar del entorno emulado:

```bash
npx supabase start              # Supabase local en Docker (puertos 5532x, ver supabase/config.jsonc)
npm run supabase:preparar       # reinicia la base, ejecuta sql/01-05 y crea los usuarios en Auth
npm run test:api:supabase
npm run test:e2e:supabase
npx supabase stop               # al terminar
```

## Despliegue en Vercel

`frontend/vercel.json` define el comando, la carpeta (`dist/frontend/browser`) y la reescritura de rutas. En Vercel: Root Directory `frontend`, activar **Include source files outside of the Root Directory** (el `prebuild` usa `../scripts`), Node 22+, y las variables `SUPABASE_URL` y `SUPABASE_PUBLISHABLE_KEY` (solo la llave pública).

## Documentos

| Archivo | Para qué |
|---|---|
| `docs/03_entregable_requerimientos_hu_ca.md` | Historias de usuario y criterios de aceptación |
| `docs/04_requerimientos_funcionales_clarificados.md` | Cartera, colores, mora y pagos |
| `docs/02_plan_de_trabajo.md` | Reparto y calendario del equipo |
| `docs/CONTRATO_API.md` | Funciones de la base de datos y cómo llamarlas |
| `CONTRIBUTING.md` | Flujo de ramas, commits y PR |

> **Cuota fija (14/12/2026):** las cuotas de un préstamo son todas iguales (sistema francés; 5,000 a 6 meses = 6 cuotas de ≈ S/ 898.98; la última absorbe los céntimos de redondeo). Una base ya desplegada ejecuta `sql/23_cuota_fija.sql`: solo afecta a los préstamos nuevos, los ya otorgados conservan su cronograma. Para regenerar los datos de la presentación, volver a ejecutar `17_seed_presentacion.sql`.

> **Roles (14/12/2026):** `ADMIN`, `ASESOR_GENERAL` (todas las sedes) y `ASESOR_SEDE` (uno por sucursal; antes `TRABAJADOR`/`ASESOR`). Una base ya desplegada ejecuta `sql/25_roles_asesores.sql` una vez (no cambia correos ni contraseñas). Todos conservan el filtro de sede de `/inicio` (el asesor de sede arranca en la suya, el general y el administrador en todas) y ven los colores de la sede que elijan.

> **Consulta de DNI y RUC (14/12/2026):** al registrar un cliente se consulta el DNI en RENIEC (nombres y apellidos quedan bloqueados y el cliente figura como verificado) y, si se elige «DNI + RUC», el RUC en SUNAT (solo ACTIVO y HABIDO; se guarda la razón social). Si RENIEC no responde, los nombres se ingresan a mano con confirmación y el cliente queda como no verificado. El integrador ejecuta `sql/26_dni_ruc.sql` (después del 25) y despliega `npx supabase functions deploy consultar-dni consultar-ruc` (usa el secret `PERU_API_TOKEN`, que ya debe estar en Supabase).

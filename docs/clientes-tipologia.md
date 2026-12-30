# Tipología de clientes

Siigo sigue siendo la fuente de verdad de los clientes. La tipología se **deriva** de datos que ya existen (`siigo_customers.is_internal_order_customer` y `requires_invoice`); no hay tablas ni columnas nuevas.

| Tipo | Condición | Datos |
| --- | --- | --- |
| Interno | `internal.internal_orders = true` | Flujo de pedidos internos sin cambios; siempre factura. Solo se etiqueta «Interno». **Se gestiona solo en Siigo.** |
| Regular · factura | `internal.requires_invoice = true` | Datos fiscales completos de Siigo: tipo de persona, RFC, régimen fiscal, correo, dirección formal con códigos de ciudad. **Se gestiona solo en Siigo.** |
| Sin factura | `internal.requires_invoice = false` | Solo nombre, alias (`commercial_name`), teléfono y domicilio (texto libre en `address.street`, máximo 20 caracteres en Siigo). Se crea y edita en Pinturas. |

Un registro **solo-proveedor** no se clasifica (tipología `null`; conserva el formulario completo). La tipología se decide por los roles del registro, no por la ruta: un cliente + proveedor sin factura visto en `/proveedores/[id]` es «Sin factura» y abre el formulario básico (sin interruptor «Requiere factura»), así que no puede provocar el `409` del PUT. Contrapartida aceptada: ese registro deja de mostrar y editar sus datos fiscales (RFC, régimen, correo) desde `/proveedores`; si realmente factura, se gestiona en Siigo. El formulario básico solo recompone nombres y apellidos si se cambió el nombre. Código: `app/utils/customerTypology.ts`.

## Clientes con factura: gestión en Siigo

Decisión (2026-12-20, tras la sonda de «Límite de la calle»): Siigo recorta `address.street` a 20 caracteres, nunca devuelve `address.address` y PostgreSQL tampoco guarda el domicilio, así que cada PUT desde Pinturas sobrescribía el domicilio fiscal con la calle recortada. Los clientes con factura (`customerManagedInSiigo`: tipología `internal` o `invoice`) **se crean y editan solo en Siigo**; en Pinturas se traen con **Actualizar** (sincronización del catálogo).

- `PUT /api/siigo/customers/[id]` responde `409` con `data.code = 'siigo_managed'` («Los clientes con factura se editan en Siigo. Actualiza el catálogo para ver los cambios.») si el cliente local es interno o tiene `requires_invoice` o si el cuerpo trae `internal.requiresInvoice: true`. No llama a Siigo ni escribe en PostgreSQL. Sin fila local responde `409` con `data.code = 'not_synced'` («Actualiza el catálogo e inténtalo de nuevo.»; falla cerrado). La guarda solo aplica a registros con rol cliente (cliente o cliente + proveedor); un registro solo-proveedor (`isSupplierOnlyRoles`, `app/utils/customerTypology.ts`) no se bloquea.
- `POST /api/siigo/customers` responde `409 siigo_managed` («Los clientes con factura se crean en Siigo; usa Actualizar para traerlos.») con `billingMode: 'invoice'` y con el contrato anterior (sin `billingMode`) cuando el RFC no es genérico. El alta básica y el contrato anterior con RFC genérico no cambian.
- `CustomerCreateModal` ofrece solo el alta básica y una nota que remite a Siigo; ya no tiene «Requiere factura» ni campos fiscales.
- El detalle de un cliente con factura (se decide por los roles del registro, no por la ruta: un cliente + proveedor con factura también se bloquea visto desde `/proveedores/[id]`) oculta Editar, Desactivar/Activar y Archivar (todos usan el PUT) y muestra la alerta «Cliente administrado en Siigo» («Este cliente factura: se administra en Siigo. Edítalo, actívalo o archívalo allí y pulsa Actualizar aquí.»). Siguen disponibles los roles (`PATCH …/roles`) y «Requiere factura» (`PATCH …/invoice-requirement`), que tienen endpoints propios (desmarcar la bandera de un cliente que factura es solo de admin; ver «Limitaciones conocidas»). Código interno, notas y etiquetas de esos clientes quedan de solo lectura.
- Un registro solo-proveedor se sigue editando con el formulario completo, aunque tenga `requires_invoice`. Si activan «Requiere factura» en el PUT, siguen sujetos a la validación de datos fiscales (400 si faltan). El formulario completo no ofrece quitar «Requiere factura» a un no-admin cuando ya está activa (el PUT daría `403`): el interruptor queda deshabilitado con la nota «Solo un administrador puede dejar de requerir factura.» enlazada por `aria-describedby`, igual que en el detalle.
- Si el PUT responde `409` (`siigo_managed` o `not_synced`) mientras alguien edita, el detalle cierra el formulario y recarga el cliente para mostrar el aviso y los botones correctos.
- Los clientes sin factura se siguen creando y editando aquí, con el aviso del límite de 20 caracteres en el domicilio.

Efecto operativo: quien creaba o editaba clientes con factura en Pinturas debe hacerlo en Siigo y pulsar Actualizar.

Limitaciones conocidas del bloqueo:

- **Regla única del bloqueo duro: solo un administrador puede cambiar `requires_invoice` de `true` a `false`** (`canClearInvoiceRequirement`, `app/utils/roleAccess.ts`). Activar (false → true) y repetir el mismo valor no se bloquean para ningún rol de captura; un interno con la bandera en `false` puede activarla cualquier rol. Se aplica igual en servidor y UI:
  - `PATCH …/invoice-requirement` (conserva `ORDER_ENTRY_ROLES`): si el cuerpo es `requiresInvoice: false`, el valor local es `true` y el rol no es admin → `403` con `data.code = 'siigo_managed'` («Solo un administrador puede dejar de requerir factura a un cliente que factura; los clientes con factura se administran en Siigo.»). Vale también para registros solo-proveedor.
  - `PUT …/[id]` de un solo-proveedor con `requires_invoice` `true`: si el cuerpo trae `internal` (la bandera llega `false` por omisión en el esquema) y el rol no es admin → el mismo `403`. Sin `internal` en el cuerpo la bandera no se toca. Se eligió esta lectura (en vez de conservar el valor local) por ser la más simple y no depender del comportamiento de la capa de persistencia.
  - UI (`CustomerInvoiceRequirement.vue`): el interruptor queda deshabilitado para no-admin solo cuando el valor actual es `true`, con «Solo un administrador puede cambiarlo; se administra en Siigo.» (enlazado por `aria-describedby`). Al admin le advierte que desmarcarlo deja al cliente editable desde Pinturas y que **su domicilio volverá a recortarse a 20 caracteres** al guardar. Un `403 siigo_managed` recarga el cliente y restablece el interruptor; el aviso «Completa en Siigo: …» también lo restablece.
- **Los roles de un cliente que factura solo los cambia un administrador.** `PATCH …/roles` (`ORDER_LOGISTICS_ROLES`) lee la fila local tras validar el cuerpo; si tiene `requires_invoice` o `internal_orders` y el rol no es admin → `403 siigo_managed` («Los roles de un cliente que factura solo los cambia un administrador; se administra en Siigo.»). Evita fabricar la exención «solo-proveedor» (`{customer:false, supplier:true}` → PUT libre → restaurar). Sin fila local no bloquea (sigue el 404). La regla vive en `canChangeCustomerRoles(internal, role)` (`app/utils/customerTypology.ts`), compartida por `assertCanChangeRolesOfInvoicedCustomer` (servidor) y por la tarjeta de roles (UI): como depende de los flags y no de los roles del registro, también cubre a un solo-proveedor con `requires_invoice` (antes la UI lo dejaba editable y el servidor respondía `403`). La tarjeta queda de solo lectura para los no-admin con la nota «Solo un administrador puede cambiar los roles de un registro que factura.» (`aria-describedby`). Un `403 siigo_managed` al guardar roles recarga el cliente y restablece los interruptores.
- **La guarda decide con el estado local, no con Siigo (límite de diseño).** Se apoya en `internal_orders`/`requires_invoice` de PostgreSQL. Los clientes importados con la bandera en `false` se tratan como básicos hasta que alguien la active; el alta o la edición real con factura se hace en Siigo.
- **Proveedores: qué se bloquea y qué no.** Un solo-proveedor sigue editándose con el formulario completo (no se bloquea el PUT); solo se bloquean, por rol, el paso de `requires_invoice` de `true` a `false` y el cambio de roles, ambos reservados a un administrador.
- **Restablecer controles sin remontarlos.** `CustomerInvoiceRequirement` y `CustomerRolesCard` reciben `resetSignal` (número que la página incrementa); al cambiar descartan un interruptor movido y vuelven al valor real. Antes se remontaban con `:key`, lo que hacía perder el foco. El texto de bloqueo de la bandera dice «Solo un administrador puede dejar de requerir factura.» cuando el registro no se administra en Siigo (solo-proveedor); si se administra en Siigo conserva «…; se administra en Siigo.».
- **Carrera leer/escribir de la bandera (límite conocido, solo documentado).** El servidor lee `requires_invoice` y luego escribe sin transacción ni bloqueo: dos solicitudes simultáneas (p. ej. un admin y un no-admin sobre el mismo registro) pueden cruzarse y el control `403`/`409` decidir con un valor ya cambiado. La UI se recupera con el `403`/`409` (recarga y restablece), pero la persistencia no se modificó.
- **El alta básica con calle larga no se ha probado contra Siigo real.** La sonda solo probó el PUT. El domicilio del `POST` (donde solo viaja `address.address`/`street` según el payload de alta) podría recortarse o descartarse igual que en el PUT. Queda como verificación pendiente; el aviso de 20 caracteres del modal de alta tampoco existe todavía.

## Clientes sin factura en Siigo

Se crean igualmente en Siigo (los pedidos siguen re-consultando al cliente allí) con datos genéricos que el servidor deriva:

- Persona física con RFC genérico `XAXX010101000`.
- Correo sintético `xaxx010101000@sincorreo.mx`.
- Nombre → `[nombres, apellidos]` (`splitPhysicalName`); con una sola palabra el apellido es el marcador `.` (igual que el cliente «MOSTRADOR .»). La UI oculta el marcador, también en `siigoCustomerName` y en los snapshots de pedidos.
- **MOSTRADOR solo en ventas de mostrador:** el selector no lo ofrece en los demás flujos (salvo que el pedido ya lo use) y el servidor responde 422 al crear, o al cambiar a ese cliente, un pedido cuyo repartidor no sea Mostrador.
- **Ciudad por omisión:** Tijuana, B.C. (`Mx|02|004`, constante `BASIC_CUSTOMER_DEFAULT_CITY`). Siigo exige códigos de ciudad aunque el domicilio sea libre; el domicilio real queda en `address.street`.

## API

`POST /api/siigo/customers` (`parseCreateCustomerRequest`, `server/utils/customer-validation.ts`):

- `billingMode: 'basic'` → `{ name, commercialName?, phone?, domicilio, confirmDuplicate? }`. Cualquier dato fiscal enviado se ignora. Es idempotente (ver «Alta básica: duplicados y límite»).
- `billingMode: 'invoice'` → `409 siigo_managed` (los clientes con factura se crean en Siigo; ver «Clientes con factura: gestión en Siigo»).
- Sin `billingMode` → contrato anterior (compatibilidad): con RFC genérico entra al alta básica; con RFC real, `409 siigo_managed`.

La respuesta (POST y `PUT /api/siigo/customers/[id]`) incluye `internal` para que catálogo, pedido y detalle conozcan la tipología sin recargar.

### Alta básica: duplicados y límite

Con el RFC genérico `XAXX010101000` Siigo no rechaza duplicados, así que el alta básica los evita en el servidor (`siigo-customer-dedup.ts`, `siigo-customer-reservations.ts` y `createBasicSiigoCustomer` en `siigo-customer-sync.ts`). Pasan por este camino el modo `basic` **y** el contrato anterior (sin `billingMode`) cuando el RFC es genérico (`isGenericRfc`); `confirmDuplicate` se acepta en ambos.

- Compara contra `siigo_customers` activos, `is_customer = true` (nunca proveedores), con el mismo RFC genérico y `requires_invoice = false`, por **nombre normalizado**: `normalize(…, NFD)` + quitar marcas combinantes + mayúsculas + espacios colapsados + sin el marcador `.` (misma regla en JS y en SQL).
- **Coincidencia fuerte** (mismo nombre + mismo teléfono, comparado por dígitos) → `200` con el cliente existente y `existing: true`; no se llama a Siigo. La UI avisa «Ya existía; se usó el cliente existente» y el catálogo en memoria lo mueve al inicio sin duplicarlo.
- **Coincidencia débil** (solo el nombre, o falta el teléfono) → `409` con `data: { code: 'possible_duplicate', candidates: [{ id, name, commercialName, phone }] }`. Reenviar con `confirmDuplicate: true` crea el cliente de todos modos («Crear de todos modos»).
- **Nombre sin contenido comparable** (solo marcadores `.`) → `400` antes de reservar.
- **Límite por usuario:** 30 altas por hora (`created_by_email` sin distinguir mayúsculas + `requires_invoice = false` + `created_at` de la última hora). Al superarlo → `429` `data.code = 'rate_limited'`. Se comprueba dentro de la reserva y antes de buscar duplicados, así que un usuario que ya alcanzó el tope recibe 429 incluso al repetir un cliente existente. Al conteo de `siigo_customers` (índice `siigo_customers_created_by_hour_idx`) se suman las reservas en vuelo del usuario (`pending`/`posted` en la ventana, índice `siigo_customer_reservations_user_hour_idx`): el cliente de una `posted` todavía no está en `siigo_customers` y sin eso dos instancias con 29 altas guardadas podrían terminar en 31. Las `confirmed` no se suman (su cliente ya entró en la misma transacción).
- **Reserva (outbox):** ninguna conexión queda retenida mientras Siigo responde (el pool de producción es `max: 3`). Ver «Reservas del alta básica».
- **Intentos fallidos contra Siigo:** un POST que Siigo rechaza (4xx) o que no responde (timeout, red, 5xx) no suma al tope por hora (ese cuenta solo altas guardadas). Por eso se cuentan aparte, por usuario (correo sin distinguir mayúsculas), en memoria de la instancia: `BASIC_CREATE_FAILURE_LIMIT = 5` fallos en `BASIC_CREATE_FAILURE_WINDOW_MS = 10 min`. Al alcanzarlo → `429` `data: { code: 'failed_attempts', limit, retryAfterSeconds }`, **antes** de abrir ninguna transacción. Con varias instancias el límite efectivo es mayor, porque el conteo no se comparte. No cuentan: validación local (400), duplicados (409), `busy`, `rate_limited`, fallos posteriores al POST (ahí Siigo sí creó el cliente) ni los que no dependen de lo capturado: credenciales o permisos de Siigo (401/403), autenticación o configuración (502/503 sin marcar). Un alta nueva confirmada limpia la racha; reutilizar un cliente existente (`existing: true`) no. El mapa se poda por ventana y está acotado a 500 usuarios.
- **Resultado desconocido del POST:** si el POST expira, falla la red o Siigo responde 5xx, Siigo pudo crear el cliente y el dedup solo ve la base local, así que reintentar a ciegas lo duplica. La respuesta conserva el `statusCode` (`504` si fue timeout, `502` en los demás casos) con `data.code = 'siigo_unconfirmed'` y el mensaje «verifica en Siigo si ya se creó (búscalo por nombre); si existe, usa Actualizar para traerlo y no lo vuelvas a crear». El modal lo muestra como aviso (`warning`, «Siigo no confirmó el alta») y no como «No se pudo crear el cliente», porque el cliente pudo haberse creado. `siigoRequest` marca esos errores (`isSiigoOutcomeUnknown`, `server/utils/siigo-errors.ts`) sin cambiar su `statusCode`, mensaje ni `data`. Un rechazo 4xx conserva el mensaje ya depurado de Siigo y devuelve `data: { code: 'siigo_rejected' }` (nunca la respuesta cruda de Siigo): es seguro reintentar tras corregir. Un 401/403 de Siigo (credenciales o permisos) sale como `502` «Avisa al administrador» para no confundirlo con una sesión caducada de Pinturas.
- **Respuesta ilegible tras el POST/PUT:** si `normalizeSiigoCustomer` falla después de que Siigo respondió, es `502` con `data: { siigoCustomerId?, synchronization: 'pending' }` y «concilia por ID»; ya no incluye la respuesta cruda de Siigo.
- **Conciliación pendiente:** si Siigo ya creó el cliente y el guardado local falla (expiración `P2028`, conexión perdida, fallo del `COMMIT`), la respuesta es `500` con `data: { siigoCustomerId, synchronization: 'pending' }`. La reserva queda `posted` y el siguiente intento la termina (ver abajo). Un fallo anterior al POST no usa ese mensaje.

### Reservas del alta básica (outbox)

Tabla `siigo_customer_creation_reservations` (migración `*_siigo_customer_creation_reservations.sql`, modelo `SiigoCustomerCreationReservation`). Resuelve los tres residuales anteriores: el POST dentro de una transacción de hasta 15 s, la carrera entre instancias de Vercel y el cliente huérfano que se conciliaba a mano.

1. **Transacción corta:** inserta la reserva `pending`, comprueba el tope por hora y busca duplicados. Todo ocurre **después** de reservar, para que otra alta no se cuele entre la comprobación y el POST. Un rechazo revierte también la reserva.
2. **POST a Siigo sin transacción.** Al responder, la reserva pasa a `posted` con el ID de Siigo.
3. **Transacción corta:** reserva `confirmed` + cliente en `siigo_customers`.

| Estado | Significado | Qué ve quien intenta la misma alta |
| --- | --- | --- |
| `pending` vigente | El alta está en curso | `429 busy` (mismo usuario) o `409 busy` (mismo nombre, otro usuario) |
| `pending` vencida (5 min) | La instancia murió durante el alta; no se sabe si Siigo creó el cliente | Una vez, `409 siigo_unconfirmed` con el nombre («verifica en Siigo»); la reserva pasa a `failed` y el siguiente intento ya puede crear |
| `posted` | Siigo creó el cliente y falta guardarlo aquí | Se concilia sola (ver abajo) |
| `confirmed` | Guardado | Duplicado normal: `existing: true` o `409 possible_duplicate` |
| `released` | No se creó nada en Siigo (rechazo, error previo al POST o cliente reutilizado) | Alta normal |
| `failed` | Siigo no confirmó el resultado, o la reserva venció | Alta normal; el aviso ya se dio |

- **Unicidad (índices únicos parciales, solo en SQL):** `siigo_customer_reservations_open_name` (`name_key` en `pending` y `posted`) y `siigo_customer_reservations_open_user` (`user_email` en `pending`). Sustituyen al semáforo por instancia y a `pg_try_advisory_xact_lock`. El de nombre incluye `posted` porque hasta `confirmed` el cliente no está en `siigo_customers` y la búsqueda de duplicados no lo ve. El de usuario no lo incluye: una conciliación pendiente no impide crear otros clientes.
- **Conciliación:** no hay ruta aparte. Repetir el alta (`POST /api/siigo/customers`) con ese nombre lee el cliente por su ID en Siigo (GET, nunca otro POST), lo guarda a nombre de quien lo creó y confirma la reserva. Si es el mismo usuario con el mismo teléfono, recibe ese cliente (`existing: true`); si no, decide la búsqueda de duplicados. Si «Actualizar» ya lo trajo, solo se cierra la reserva, sin pisar sus datos internos. El código interno lo decide quien reintentó: si el capturado chocaba con otro cliente, corregirlo en el formulario desbloquea la reserva (y el rechazo sale como `409` claro, no como 500). Si ya no existe en Siigo (`404`), se libera la reserva y se avisa una vez (`409` `siigo_unconfirmed`: «ya no existe en Siigo»); el siguiente intento la crea de nuevo, sin reenviar el POST en la misma solicitud. Si Siigo no responde, sigue pendiente (`500`).
- **UI:** `CustomerCreateModal` muestra «El cliente ya está en Siigo, falta guardarlo aquí» con el botón **Terminar de guardar**, que reenvía los mismos datos. Sin ID que conciliar usa el aviso «Siigo no confirmó el alta».
- **Privacidad:** `input` guarda lo capturado sin el domicilio. RLS activo, sin políticas y sin permisos para `anon`/`authenticated`.
- **Reservas abiertas (consulta de soporte):** `SELECT id, name_key, user_email, state, siigo_customer_id, created_at FROM siigo_customer_creation_reservations WHERE state IN ('pending', 'posted') ORDER BY created_at;`
- **Pruebas:** `tests/unit/siigo-customer-reservations.test.ts` y, contra el Supabase local, `CUSTOMER_RESERVATIONS_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres bun run test:customer-reservations-db`.
- **Despliegue:** el código nuevo necesita la tabla. Si se publica antes de que termine `db-migrate`, las altas básicas fallan (sin llamar a Siigo) hasta que exista.
- **Rollback:** 1) revertir el código; 2) `DROP INDEX IF EXISTS siigo_customer_reservations_open_name; DROP INDEX IF EXISTS siigo_customer_reservations_open_user; DROP TABLE IF EXISTS siigo_customer_creation_reservations;`. El código anterior funciona con o sin la tabla, pero el nuevo no: el `DROP` va después del revert. Antes, revisa las reservas `posted` (se traen con Actualizar). Sin efecto sobre `siigo_customers`.

**Residual que sigue:** cuando el POST expira o falla la red, la reserva se libera y se pide verificar en Siigo; si el usuario reintenta sin verificar, puede duplicar el cliente.

### Índices de `siigo_customers` para el alta básica

Migración `20261221214522_siigo_customers_alta_basica_indices.sql`:

- `siigo_customers_basic_name_idx`: índice parcial `(rfc_id, <nombre normalizado>) WHERE is_customer = true AND requires_invoice = false`. La expresión es `BASIC_NAME_SQL_EXPRESSION` (`server/utils/siigo-customer-dedup.ts`), idéntica carácter por carácter a la de la migración (lo verifica `tests/unit/siigo-customer-dedup.test.ts`). `findBasicDuplicate` la inyecta como literal fijo —nunca como parámetro enlazado— para que coincida también en plan genérico.
- `siigo_customers_created_by_hour_idx`: `(lower(created_by_email), created_at)`. `countRecentBasicCreations` usa `lower(created_by_email) = lower($1)` (antes `ILIKE` de Prisma, que no usa un btree).
- Prisma no expresa índices de expresión ni parciales: viven solo en SQL (comentario `///` en `SiigoCustomer`; `bun run db:drift` sin diferencias).
- El código funciona igual sin los índices (solo más lento), así que no hay orden obligatorio entre migración y despliegue. No cambia el contrato CVR↔Carolina.
- **Rollback:** `DROP INDEX IF EXISTS siigo_customers_basic_name_idx; DROP INDEX IF EXISTS siigo_customers_created_by_hour_idx;` (también comentado en la migración). Sin efecto sobre datos ni código.

Evidencia (Supabase local de Pinturas, 50 049 filas en `siigo_customers`; 50 000 sintéticas, ya borradas; `EXPLAIN (ANALYZE)` con `PREPARE`, tiempo de ejecución):

| Consulta | Sin índices | Con índices |
| --- | --- | --- |
| Duplicados por nombre, parámetros enlazados (plan específico) | 74.7 ms, `Seq Scan` | 0.31 ms, `Bitmap Index Scan` en `siigo_customers_basic_name_idx` |
| Duplicados por nombre, `plan_cache_mode = force_generic_plan` | 71.5 ms, `Index Scan` en `siigo_customers_rfc_id_idx` + filtro | 0.11 ms, `Index Scan` en `siigo_customers_basic_name_idx` |
| Conteo horario, parámetros enlazados | 7.6 ms, `Seq Scan` | 0.06 ms, `Index Scan` en `siigo_customers_created_by_hour_idx` |
| Conteo horario, plan genérico | 3.9 ms, `Seq Scan` | 0.02 ms, `Bitmap Index Scan` en `siigo_customers_created_by_hour_idx` |

Cada índice pesa ~2.4 MB con 50 000 filas.

Notas de operación:

- `upper()` y `normalize()` dependen del motor de la base: tras actualizar PostgreSQL o su biblioteca de locale, ejecuta `REINDEX INDEX siigo_customers_basic_name_idx` para que el índice no quede desactualizado.
- La normalización SQL quita solo las marcas combinantes U+0300–U+036F (acentos latinos); las marcas de otros alfabetos no se quitan (JS con `\p{M}` sí). No cambia el comportamiento previo, que usaba el mismo rango.
- El conteo horario compara `lower(created_by_email) = lower($1)`. Antes Prisma usaba `ILIKE`, donde `_` y `%` del correo actuaban como comodines; ahora la comparación es exacta sin distinguir mayúsculas.
- La migración fija `lock_timeout = 10 s`: si una alta abierta retiene la tabla, falla y se relanza `db-migrate` a mano.

## Activar «Requiere factura» en un cliente sin factura

Los datos fiscales ya no se capturan en Pinturas. En el detalle, si faltan datos fiscales (`missingInvoiceFiscalFields`: RFC real, régimen, correo real, código postal y los de `missingSiigoCustomerFields`), el interruptor no abre ningún formulario: avisa «Completa en Siigo: …, pulsa Actualizar y vuelve a activarlo». Cuando el cliente (ya actualizado desde Siigo) tiene todos los datos, el interruptor usa `PATCH …/invoice-requirement`, que valida contra Siigo y guarda `requires_invoice = true`. Un `PUT` con `internal.requiresInvoice: true` se rechaza (`409 siigo_managed`).

Limitación: Siigo no permite cambiar el tipo de persona de un cliente existente, así que un cliente sin factura (persona física) no puede convertirse en persona moral; en ese caso se crea uno nuevo con factura en Siigo.

## Límite de la calle (`address.street`) en Siigo Nube

**Conclusión (sonda real del 2026-12-20): el límite de 20 caracteres sigue vigente y no hay dónde guardar el domicilio completo.** Se mantiene `SIIGO_UPDATE_STREET_MAX_LENGTH = 20` (`app/utils/siigoStreet.ts`) y el abreviado de `siigoStreetForPublicApi`.

Sonda: `node scripts/probe-siigo-customer-street.mjs --yes` (solo escribe sobre el cliente autorizado «RAFAEL AMED VALENZUELA GONZALEZ»; busca por nombre exacto y se detiene si hay 0 o más de 1 coincidencia; respalda el GET completo fuera del repo; restaura y verifica por GET en un `finally`). Cuerpo del PUT generado con el `buildSiigoCustomerUpdatePayload` real, cambiando solo la calle.

| Variante del PUT | Calle enviada | Respuesta | GET posterior |
| --- | --- | --- | --- |
| Cuerpo del builder (`address` completo + `street` abreviado) | 20, 21, 40, 100, 256 | `200` | `street` = lo abreviado (≤ 20); **`address.address` no se devuelve** |
| `street` completo (sin abreviar) | 20 | `200` | `street` de 20 |
| `street` completo (sin abreviar) | 21, 40, 100, 256 | `400 length_max`: «The field street only allows a maximum length of 20 characters» | sin cambios |
| Solo `address.address` (sin `street`, como el alta) | 20, 40, 256 | `200` | `street` queda **vacío**: `address.address` se descarta |

Consecuencias:

- `address.address` es ignorado por Siigo en PUT (se acepta, no se guarda ni se devuelve). Se sigue enviando porque el contrato lo documenta y no estorba, pero **no conserva nada**.
- PostgreSQL tampoco guarda el domicilio (`customerPayloadWithoutAddress`): la calle abreviada de Siigo es lo único que existe. El comentario anterior «PostgreSQL mantiene siempre el valor completo» era incorrecto.
- Un domicilio de más de 20 caracteres se **abrevia de forma irreversible** al guardar. Lo que se pudo hacer sin migración:
  - `CustomerEditForm` avisa antes de guardar («Siigo Nube solo guarda 20 caracteres… se guardará «X»») en Domicilio (cliente sin factura) y en Calle (formulario completo, que usan los proveedores), solo si el usuario cambió el texto: vista previa de lo que quedará en Siigo, sin bloquear el guardado ni abreviar de forma asistida (`data-testid="street-limit-warning"`). Los clientes con factura ya no se editan en Pinturas (ver arriba), que era donde más se perdía el domicilio.
  - Editar sin tocar el domicilio reenvía la calle vigente de Siigo (ya ≤ 20); `siigoStreetForPublicApi` es idempotente sobre ella, así que no se acorta más ni se pierde nada adicional.
  - `normalizeAddress` devuelve el valor más largo entre `street` y `address` (antes preguntaba primero por `street`, el truncado) por si Siigo empezara a devolver ambos.
- **Seguimiento (requiere migración y plan de rollback, fuera de este cambio):** para conservar el domicilio completo hay que guardarlo aparte (p. ej. columna en `siigo_customers` o campo `internal.notes`) y mostrarlo desde ahí.

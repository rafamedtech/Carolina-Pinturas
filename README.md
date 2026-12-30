# Carolina Pinturas — panel Siigo

Panel interno construido con Nuxt UI. Siigo México sigue siendo la fuente de
productos y clientes. Los productos se consultan desde PostgreSQL y se sincronizan
con Siigo al pulsar Actualizar, al validar una factura o al crearlos/modificarlos.
Los pedidos internos y sus snapshots históricos se guardan mediante Prisma.

## Incluido en esta primera base

- Acceso con Supabase Auth para los tres roles: `admin`, `mostrador` y `vendedor`.
- Sesiones SSR renovables mediante cookies, sin exponer credenciales de Siigo al navegador.
- Navegación responsive para inicio, productos, clientes y ventas.
- Rutas de servidor protegidas para leer productos desde PostgreSQL y clientes desde Siigo.
- Pedidos internos persistidos en PostgreSQL con partidas, totales e historial completo (estados, ediciones, partidas, pagos, cobros, factura y crédito).
- Snapshot completo del cliente y de cada producto usado en el pedido, incluyendo el payload JSON original de Siigo.
- Resumen y tablas sin datos simulados: cuando Siigo no está configurado, la interfaz muestra un estado de conexión explícito.
- Pantalla de configuración exclusiva para administradores.

## Estructura de listados

Los módulos configuran `ListLayout` para compartir buscador, fechas, filtros,
pestañas, Nuevo, tabla, spinner de carga y paginación con Nuxt UI.
Consulta [la guía de composición](docs/listados.md) para adaptar un módulo nuevo.

## Estructura

Mapas de rutas, páginas, modelos e integraciones (incluidas las tablas que lee CVR): [`docs/CODEMAPS/`](docs/CODEMAPS/).

## Configuración local

```bash
cp .env.example .env
bun install
bun run db:start
bun run dev
```

Completa `.env` antes de iniciar. No subas este archivo ni copies secretos en el código.

### Base de datos local

La instancia local de Supabase usa puertos `55320`–`55329` para no interferir
con otros proyectos Supabase que utilicen los puertos predeterminados.

```bash
bun run db:start
bun run db:reset
bun run db:generate
```

Las migraciones viven en `supabase/migrations` y son la fuente de verdad del
esquema SQL. `prisma/schema.prisma` define el modelo usado por la aplicación.
No uses `prisma migrate dev` en este proyecto; crea las migraciones con
`supabase migration new <nombre>` y comprueba que ambos esquemas coincidan:

```bash
bun run db:validate
bun run db:drift
bun run db:lint
```

Supabase Studio queda disponible en `http://127.0.0.1:55323`.

### Entorno local aislado

Perfil opcional para trabajar sin ningún servicio real: Auth, base y Storage
locales, datos ficticios parecidos a producción y un simulador de Siigo. No
modifica tu `.env`. La app corre en `http://localhost:3001` para convivir con
CVR (3000).

```bash
bun run db:start        # Supabase local en 55320–55329
bun run db:reset:local  # verifica la instancia local, aplica migraciones + seed y limpia el simulador
bun run siigo:local     # simulador de Siigo en 127.0.0.1:55328 (otra terminal)
bun run dev:local       # genera .env.local-stack y arranca Nuxt en :3001
```

Desde la raíz del workspace, `node scripts/local.mjs up` arranca todo junto
(Pinturas, CVR y simulador).

- `scripts/local-stack-env.mjs` toma URL y claves de `supabase status -o env`.
  Falla si la instancia no está en `127.0.0.1`/`localhost` con puertos
  `55320`–`55329`, o si el shell ya exporta credenciales de Siigo, URLs de
  Supabase o `DATABASE_URL`/`DIRECT_URL`.
- `.env.local-stack` se regenera en cada `bun run dev:local` y está ignorado
  por git (`.env.*`).
- `db:reset:local` borra los datos de la base local. Úsalo solo contra esta
  instancia desechable. Para conservar datos antes:
  `supabase db dump --local --data-only -f <archivo>`.

#### Simulador de Siigo

`scripts/siigo-local.mjs` (Node, sin dependencias nuevas) responde la parte de
la API de Siigo México que usa la app, con credenciales ficticias
(`simulador@example.test`) que `.env.local-stack` ya trae:

- `POST /auth`, clientes y productos (`GET` lista y detalle, `POST`, `PUT`).
  Lee clientes y productos de la base local (`raw_payload` del seed) y guarda
  las altas y cambios en `.local/siigo-local.json` (ignorado por git), como si
  vivieran en Siigo. `bun run siigo:local:reset` los borra.
- Catálogos fijos: grupos de inventario, impuestos (IVA 16 % y 0 %), listas
  de precios (venta y mayoreo), tipos de documento, formas de pago, centros de
  costo, usuarios y bodegas.
- **Nunca crea documentos fiscales.** Cualquier escritura en facturas,
  recibos, notas o comprobantes responde `403` («Simulador: sin documentos
  fiscales»), y `NUXT_SIIGO_INVOICE_WRITES_ENABLED`/
  `NUXT_SIIGO_FISCAL_WRITES_ENABLED` siguen en `false`.
- Solo escucha en `127.0.0.1` y solo lee una base que pase las mismas
  validaciones de `local-stack-env.mjs`.

Sin el simulador encendido, las pantallas que consultan Siigo muestran el error
de conexión; el resto de la app funciona.

#### Pruebas E2E

Playwright (Chromium de escritorio) prueba los flujos de dinero e inventario
contra el entorno local ya arriba. No arranca servidores ni reinicia bases.

```bash
bunx playwright install chromium   # una sola vez
node scripts/local.mjs up               # desde la raíz del workspace
bun run test:e2e                           # o: bun run test:e2e cobro reporte
```

| Archivo (`e2e/`) | Comprueba |
| --- | --- |
| `pedido` | Total, IVA y reserva; doble clic crea un pedido; con Siigo caído no se guarda |
| `cobro-parcial` | Saldo tras dos abonos; rechaza cobrar de más; `requestId` repetido no duplica |
| `anulacion` | Anular restaura saldo; mostrador recibe 403; cancelar libera la reserva |
| `compra-inventario` | Recepción parcial y total; no se recibe de más; mostrador sin costos |
| `reporte-consolidado` | `/reportes` de CVR: ventas sin IVA y cobros con IVA, y su reversión |

- Solo acepta `localhost`/`127.0.0.1` en los puertos 3001, 3000 y 55328, y
  comprueba que cada uno sea la app esperada con Supabase local. Si otro
  proyecto ocupa `localhost:3000`, levanta CVR en IPv4
  (`bun run dev:local --host 127.0.0.1 --port 3000`) y usa
  `E2E_CVR_URL=http://127.0.0.1:3000`.
- Comparan antes y después, así que se pueden repetir sin `--reset`. Cancelan
  sus pedidos; las compras de prueba quedan y suben existencias (5 de `ESM-NE-4`
  y 4 de `THI-ST-1`). La venta de mostrador de `pedido` descuenta 1 de `ESM-NE-4`,
  que la cancelación no devuelve, y crea el cliente `MOSTRADOR` si no existe.
- Corren de una en una. No uses el entorno local mientras tanto: otra venta o
  recepción cambia las existencias y el reporte que comparan.
- Los precios y el IVA de `ESM-NE-4` y `THI-ST-1` deben ser los del seed.
- El simulador se puede «caer» con `PUT /_simulador/estado`
  `{ "caido": true }` (503 en `/auth` y `/v1/*`); las pruebas lo restauran.
- Trazas y capturas solo al fallar, en `test-results/` (ignorado por git).
  No corren en CI.

#### Capa compartida local (`NUXT_SHARED_LOCAL`)

Para probar un cambio de `@rafamedtech/nuxt-shared` sin publicar ni empaquetar:

```bash
cd ../nuxt-shared && bun run dev          # recompila utils/ en dist/ al guardar
NUXT_SHARED_LOCAL=1 bun run dev:local     # en esta app, otra terminal
```

`scripts/nuxt-shared-layer.mjs` cambia `extends` a `../nuxt-shared` (o a la ruta que indique la
variable) y apunta `@rafamedtech/nuxt-shared/utils` y `/siigo-mexico-locations` a su `dist/`.
Enlaza `@nuxt/ui` de la app dentro de `nuxt-shared/node_modules` (la capa solo importa sus tipos);
el paquete publicado lo resuelve en el `node_modules` de la app. Con `CI`, `VERCEL` o `NODE_ENV=production` la configuración falla: los
builds siempre usan la versión exacta de `package.json`. Antes del PR, prueba el `.tgz` y publica
como indica `nuxt-shared/README.md`.

#### Datos del seed

`supabase/seed.sql` crea solo datos inventados con la forma de producción:

- Almacenes `1 Almacén principal`, `2 Mostrador`, `3 Igualaciones` y
  `4 Carro ventas`, inventario activado y Mostrador como almacén de los
  pedidos nuevos.
- 30 productos (pinturas, solventes, automotriz y complementos) con precio de
  venta, mayoreo, IVA 16 % y existencias.
- 12 clientes y proveedores (incluye «Público en general» y consumo interno).
- 120 pedidos de los últimos 60 días en varios estados, con pagos, y 14
  gastos. Las fechas son relativas al día del reset.
- Un usuario por rol en el Auth local, todos con la contraseña
  `LocalDev-2026!`:

| Correo | Rol |
| --- | --- |
| `admin@example.test` | admin |
| `vendedor@example.test` | vendedor |
| `mostrador@example.test` | mostrador |
| `repartidor@example.test` | repartidor |
| `igualaciones@example.test` | igualaciones |
| `consulta@example.test` | consulta |

Los pedidos históricos no tienen movimientos de inventario (los saldos son
fijos); los pedidos que crees en local sí los generan.

Los pedidos, pagos, gastos e inventario del seed cubren las tablas que lee
CVRTRANSPORT (`tests/contracts/cvr-carolina.json`), así que el reporte
consolidado de CVR puede apuntar a esta instancia para pruebas cruzadas.

Con `bun run dev` y tu `.env` se usa el Auth configurado ahí. Los usuarios del
seed solo existen en el Auth local.

Precauciones:

- El seed aborta si `auth.users` ya tiene usuarios que no son `@example.test`.
  Aun así, nunca lo apliques a un proyecto alojado: no uses
  `supabase db reset --linked` ni `supabase db push --include-seed`.
- Supabase CLI publica los puertos en todas las interfaces (`0.0.0.0`), y la
  base usa `postgres/postgres`. Con el stack encendido, cualquiera en tu red
  podría entrar con los usuarios de prueba. Úsalo solo en redes de confianza y
  ejecuta `bun run db:stop` al terminar.
- Los comandos de Prisma (`db:generate`, `db:validate`, `db:drift`) leen
  `DATABASE_URL`/`DIRECT_URL` de `.env`, no de `.env.local-stack`.

### Supabase MCP local

Codex y Claude Code pueden consultar los metadatos de la base local mediante el
alias `carolina-local`. Está registrado solo en este repo, en `.mcp.json` y
`.codex/config.toml`, con la URL `http://127.0.0.1:55321/mcp?features=database`.
Esa URL es la que reporta `supabase status` como `MCP_URL`. No uses entradas
globales ni el MCP alojado de Supabase.

- Herramientas permitidas: `list_tables` y `list_migrations` (historial de
  `supabase/migrations`). Muestran esquema y número de filas, no su contenido.
- El endpoint local no pide autenticación y **ignora `read_only=true`**: sigue
  ofreciendo `execute_sql` y `apply_migration`. Por eso hay tres barreras en
  los clientes:
  - `enabled_tools` en Codex.
  - `permissions.allow/deny` en `.claude/settings.json`.
  - El hook `.claude/scripts/mcp-carolina-guard.mjs` en ambos clientes
    (`.claude/settings.json` y `.codex/hooks.json`), que rechaza cualquier
    otra herramienta.
  `tests/unit/mcp-carolina-guard.test.ts` comprueba las tres sin ejecutar
  escrituras.
- Para SQL o migraciones usa los scripts del repo, nunca el MCP.
- Codex pide confiar en el hook de `.codex/hooks.json` la primera vez, y
  Claude Code pide aprobar los servidores de `.mcp.json`. Ambos son por repo.
- Las barreras solo cubren el alias `carolina-local`. Otro alias hacia la misma
  URL, un `curl` o el CLI de Supabase no pasan por ellas. No los uses para
  consultar el MCP.
- Supabase CLI publica los puertos en `0.0.0.0`. Con el stack encendido,
  cualquier equipo de tu red puede llamar al MCP sin autenticación, incluido
  `execute_sql`. Ya podía conectarse a la base en `55322` con
  `postgres/postgres`, así que el MCP no añade acceso nuevo. Usa el stack solo
  en redes de confianza y apágalo al terminar. Para limitar todos los
  contenedores a localhost, puedes poner `"ip": "127.0.0.1"` en Docker Desktop
  → Settings → Docker Engine. Afecta a todos tus proyectos.
- Solo funciona con el stack encendido (`bun run db:start`). Para pausarlo,
  ejecuta `bun run db:stop`: el alias queda sin conexión. Para desactivarlo en
  Codex, usa `codex mcp` o quita la sección; en Claude Code, usa `/mcp`.
- Abre el cliente **en esta carpeta** (`CVR/siigo-pinturas`), no en la raíz
  del workspace `CVR`: desde la raíz no se cargan `.mcp.json` ni `.codex/`.
  Codex además solo carga `.codex/` si el proyecto es confiable
  (`[projects."<ruta>/CVR/siigo-pinturas"] trust_level = "trusted"` en
  `~/.codex/config.toml`).
- Verificación (07/12/2026, Codex y Claude Code): solo aparecen
  `list_tables` (39 tablas) y `list_migrations` (38 migraciones);
  `list_extensions` no está disponible porque cada cliente la filtra antes
  de llamar al servidor. En otro proyecto, `carolina-local` no aparece.
- Para comprobar que no aparece en otros repos, abre `/mcp` (Claude Code) o
  `codex mcp list` en otra carpeta: no debe listar `carolina-local`.

### Usuarios de la aplicación

La autenticación usa Supabase Auth con correo y contraseña. El registro público
permanece deshabilitado: crea usuarios desde Authentication > Users en Supabase.
Cada usuario genera un registro en `public.app_users` con rol `vendedor`; ajusta
su nombre, rol (`admin`, `mostrador` o `vendedor`) y estado desde Table Editor.

Configura estas variables públicas localmente y en Vercel:

```env
NUXT_PUBLIC_SITE_URL=http://localhost:3000
NUXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NUXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

La publishable key puede usarse en el navegador. Nunca configures una llave
`sb_secret_` o `service_role` como variable `NUXT_PUBLIC_*`.

Para recuperación de contraseña en producción configura un servidor SMTP en
Authentication > Email. El servicio de correo predeterminado de Supabase es
únicamente para pruebas y tiene restricciones de destinatarios y frecuencia.

En Authentication > URL Configuration usa la URL pública como Site URL y
autoriza `/auth/callback`, `http://localhost:3000/**` y las URLs de Preview que
se vayan a probar.

### Conexión Siigo

Configura estas variables únicamente en `.env` y en Vercel:

- `NUXT_SIIGO_API_URL`
- `NUXT_SIIGO_USERNAME`
- `NUXT_SIIGO_ACCESS_KEY`
- `NUXT_SIIGO_APPLICATION_ID` (por defecto `CarolinaPinturas`)

La aplicación usa el contrato de Siigo API México: `https://api.siigo.mx`, OAuth con `username` y `access_key`, y el encabezado `SiigoAPI-Application-Id`. Este último debe ser el nombre alfanumérico sin espacios que identifica la integración; `CarolinaPinturas` queda definido como valor inicial. El token se obtiene solo desde el servidor y se mantiene en memoria durante su vigencia. Nunca se expone la llave, el usuario ni el token al cliente.

Siigo México no expone un recurso de pedidos. Crear o cambiar un pedido solo
modifica PostgreSQL; no crea facturas, notas de venta ni remisiones en Siigo.
Al guardar un pedido, el servidor consulta el cliente en Siigo y los productos
en PostgreSQL; no confía en datos enviados por el navegador. Al pulsar Facturar
se validan en Siigo y se sincronizan localmente los productos del pedido, y se
revalidan antes de enviar la factura.

### Modelo de pedidos

- Estados iniciales: borrador, ingresado, confirmado, surtido, en espera, en
  camino, entregado y cancelado. El estado fiscal (sin facturar / facturado) se
  deriva de la factura de Siigo asociada, no del estado del pedido.
- Cada cambio de estado registra fecha, usuario, rol y una nota opcional.
- `siigo_products` conserva las columnas consultables del producto; sus precios,
  impuestos, almacenes y componentes se normalizan en tablas relacionadas.
- `raw_payload` conserva íntegra la respuesta de Siigo para tolerar campos
  futuros sin perder datos.
- Las partidas guardan además código, nombre, unidad, precio, impuestos y el
  payload del producto tal como existían al crear el pedido.

## Permisos actuales

| Rol | Acceso previsto |
| --- | --- |
| Administrador | Configuración, consultas y futuras operaciones de catálogo/ventas. |
| Mostrador | Consulta de inventario/clientes y futuras cotizaciones, facturas y cobros. |
| Vendedor | Consulta de catálogo/clientes y futuras altas de clientes/cotizaciones. |

Las operaciones que creen, modifiquen o anulen documentos fiscales permanecen deshabilitadas hasta contar con el contrato validado y un entorno de prueba seguro.

## Verificación

```bash
bun run db:validate
bun run lint
bun run check
bun run build
```

La revisión visual de la adaptación está documentada en [`design-qa.md`](./design-qa.md).

### Pruebas opcionales (fuera de CI)

Nueve pruebas necesitan servicios locales y no corren en `bun run test` ni en CI: cuatro suites con PostgreSQL
real (`tests/integration/`) y cinco archivos E2E (`e2e/`). **Que CI esté en verde no dice nada de ellas.** Si un
cambio toca su flujo y no las ejecutaste, dilo en el PR.

Nunca las apuntes a una base alojada. Las suites no leen `DATABASE_URL`, y ninguna usa credenciales reales de Siigo. El
Supabase local (`55322`) es el mismo para todos los checkouts y worktrees: antes de usarlo, comprueba con
`node scripts/local.mjs status` (raíz del workspace) que ningún otro hilo lo esté ocupando.

**Suites con PostgreSQL.** Cada una exige su propia variable:

| Comando | Variable | Base que exige | Guarda | Qué deja |
| --- | --- | --- | --- | --- |
| `test:inventory-db` | `INVENTORY_TEST_DATABASE_URL` | PostgreSQL local con permiso `CREATE DATABASE` | Host local, cualquier puerto | Nada: crea y elimina `inventory_test_*` |
| `test:purchases-db` | `PURCHASE_TEST_DATABASE_URL` | Contenedor desechable con las migraciones ([`docs/compras.md`](docs/compras.md)) | Host local y puerto `55439` | Nada: borra sus registros |
| `test:receivables-db` | `RECEIVABLES_TEST_DATABASE_URL` | Base local con las migraciones ([`docs/cobranza.md`](docs/cobranza.md)) | Host local, cualquier puerto | Sus filas de `audit_events`, que no se pueden borrar |
| `test:customer-reservations-db` | `CUSTOMER_RESERVATIONS_TEST_DATABASE_URL` | Supabase local de Pinturas ([`docs/clientes-tipologia.md`](docs/clientes-tipologia.md)) | Host local y puerto `55322` | Nada: borra lo creado en la corrida |

- **Sin la variable, la suite se omite y el comando termina con código 0** (`Tests N skipped`). Solo cuenta como
  ejecutada si la salida dice `passed`.
- Con un host o puerto no permitido, falla antes de conectarse.
- La guarda de `inventory` y `receivables` acepta cualquier puerto de `127.0.0.1`/`localhost`: un túnel hacia una base
  alojada la pasaría. No las ejecutes con un túnel abierto.
- Si se interrumpen, la limpieza no corre. `inventory` puede dejar una base `inventory_test_*`; las demás, sus registros.

**E2E.** Los cinco archivos (`pedido`, `cobro-parcial`, `anulacion`, `compra-inventario` y `reporte-consolidado`)
exigen lo mismo, aunque ejecutes uno solo: Chromium de Playwright y Pinturas (`3001`), CVR (`3000`) y el simulador de
Siigo (`55328`) arriba, ambas apps con Supabase local y su seed. Aquí nada se omite: si falta un servicio, la corrida
se cancela con `E2E cancelado: …` y código distinto de 0. Comandos, cobertura y datos que dejan:
[«Pruebas E2E»](#pruebas-e2e).

## Despliegue en Vercel

1. Vincula la carpeta local con el proyecto de Supabase y aplica las migraciones:

   ```bash
   supabase login
   supabase link --project-ref <project-ref>
   supabase db push
   ```

2. En Vercel configura `NUXT_PUBLIC_SITE_URL`, las dos variables
   `NUXT_PUBLIC_SUPABASE_*`, todas las `NUXT_SIIGO_*`, `DATABASE_URL` y
   `DIRECT_URL`.
3. Usa en `DATABASE_URL` la conexión Transaction Pooler de Supabase (puerto
   `6543`). Usa en `DIRECT_URL` la conexión directa o Session Pooler (puerto
   `5432`) para comandos de esquema.
4. No expongas ninguna URL de PostgreSQL como variable `NUXT_PUBLIC_*`.
5. `vercel.json` fija las funciones en `pdx1` (Oregón), junto a la base de
   Supabase (`us-west-2`). Si la base cambia de región, actualiza ese valor.
   También fija la instalación con `bunx bun@1.5.0 install --frozen-lockfile`:
   Vercel usa por defecto una versión de Bun 1 sin precisar, y Bun 1.3 no lee
   este `bun.lock`. Al subir de versión de Bun, cámbiala también ahí.
6. La instalación de `@rafamedtech/nuxt-shared` necesita el token de GitHub
   Packages: agrega en Vercel la variable `NUXT_SHARED_READ_TOKEN` (Sensitive,
   en Preview y Production); la lee `[install.scopes]` de `bunfig.toml`.
7. Usa el dominio propio una vez que la vista previa haya validado el inicio de
   sesión, la creación de pedidos y los cambios de estado.

## Inventario interno y almacenes

El módulo `/inventario` lleva existencias exclusivamente en PostgreSQL. Reutiliza
los productos del catálogo local, pero sus almacenes, saldos y configuración de
control son independientes de las cantidades y de `stock_control` en Siigo.
Las operaciones del módulo no llaman a Siigo ni crean documentos fiscales.
Los flujos existentes de catálogo, compras y ventas conservan sus integraciones
actuales; únicamente sus efectos sobre inventario se registran localmente.

Las consultas existentes del catálogo de productos guardan también sus datos
generales en PostgreSQL, incluso si aún no se han usado en pedidos o compras.
Así quedan disponibles en el buscador local de inventario. Para preparar por
primera vez el catálogo completo, abre Productos y usa Actualizar. Se conservan las
configuraciones internas y los saldos; las cantidades de Siigo no se importan al
inventario. Los servicios, productos inactivos y productos sin control interno
no son seleccionables en conteos.

Para comenzar, un administrador crea los almacenes, revisa los productos con
control interno y carga existencias mediante saldos iniciales o conteos físicos.
Después activa el módulo desde Inventario. No se copian existencias de Siigo ni
se reconstruyen documentos históricos. Los pedidos creados antes de activar
conservan su operación histórica. Las nuevas recepciones de compra requieren un
almacén y agregan existencias incluso si la orden de compra es anterior al corte.

### Entregas, devoluciones y traspasos

- **Disponibilidad:** un pedido confirmado, surtido o en camino reserva sus unidades;
  se rechaza si no hay disponibilidad. Cotizaciones y pedidos ingresados no reservan.
- **Salida:** se registra una sola vez al marcar el pedido como entregado. Mientras
  está en camino la mercancía sigue en la existencia del almacén, reservada, y no se
  pueden cambiar productos, cantidades ni almacén.
- **Entrega fallida:** pasar a En espera conserva la reserva y cancelar la libera.
  Ninguna agrega salidas. Los pedidos que ya tenían salida antes de este criterio la
  conservan y no vuelven a descontar.
- **Cancelar después de entregar:** la salida se conserva. Lo que regrese físicamente
  se registra con «Registrar devolución» desde el pedido entregado o cancelado
  (admin y mostrador), limitado a lo pendiente de devolver.
- **Traspasos:** un movimiento con una línea de origen y otra de destino; se aplica o
  se rechaza completo.
- **Conteos:** no se aplican si algún producto contado está en un pedido en camino
  desde ese almacén. Confirma o detén la entrega, actualiza la base y vuelve a contar.
- **Historial:** kardex, movimientos y reservas incluyen productos inactivos.

### Consumo de los talleres de CVR

Las refacciones e insumos que toma un taller se capturan aquí como pedido interno: un
cliente marcado como interno y el folio de la orden de CVR en **Remisión** (por ejemplo,
el número que muestra `/ordenes` en CVR). La salida sigue las reglas anteriores. CVR no
escribe en esta base y la remisión es texto libre: no se valida contra las órdenes de CVR.

Confirmar un pedido nuevo reserva existencias; surtirlo consume la reserva y
registra una salida. Las ventas de mostrador guardadas como entregadas descuentan
inmediatamente. No se permiten faltantes ni saldos negativos. Cancelar libera
reservas; las unidades ya surtidas regresan solamente mediante una devolución
física vinculada al movimiento, que puede ser parcial. Cada pedido usa un almacén;
cada recepción de compra puede usar un almacén distinto.

Admin configura almacenes, control por producto, mínimos, activación, saldos
iniciales, reversiones y aprobación de ajustes. Mostrador captura movimientos,
traspasos, devoluciones y conteos. Vendedor consulta existencias, reservas y
kardex. Los roles repartidor e igualaciones mantienen sus permisos de pedidos.
Los conteos nuevos empiezan vacíos: se buscan y agregan los productos que se van
a contar, uno por uno. En borrador se pueden quitar partidas; solo los productos
seleccionados se ajustan al aplicar el conteo.
Los conteos deben guardarse, enviarse y aprobarse; si cambió un saldo, se actualiza
la base y se vuelven a contar las partidas afectadas. Un movimiento aplicado no se
edita ni elimina: una corrección genera un movimiento inverso auditable.

Las consultas y mutaciones están bajo `/api/inventory`; las cantidades del módulo
se transportan como cadenas decimales, con hasta seis decimales. Las tablas tienen
RLS y acceso directo revocado para clientes de Supabase. El saldo se concilia con
el kardex y las reservas activas. Se trabaja en la unidad del producto, sin costeo,
valoración, lotes, caducidades, ubicaciones, conversiones, despiece de kits o surtido
parcial de pedidos.

### Pruebas de inventario con PostgreSQL real

```bash
bun run db:start
INVENTORY_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres bun run test:inventory-db
```

Esta suite requiere una conexión **local** con permiso de crear bases: crea una
base temporal con nombre `inventory_test_*`, aplica el esquema y las restricciones,
ejecuta las pruebas y elimina esa base al terminar. No toma `DATABASE_URL`, no usa
credenciales de Siigo y no modifica los datos de la aplicación. Cubre concurrencia,
idempotencia, recepción/anulación, reservas, surtido, devoluciones, traspasos,
conteos, permisos y reconstrucción del saldo desde el kardex.

### Administración de acceso

En **Configuración → Usuarios y permisos**, el administrador puede cambiar el perfil de cada usuario registrado en Supabase y habilitar o deshabilitar su acceso. Los perfiles disponibles son Mostrador, Vendedor, Repartidor, Igualaciones y Solo consulta; la descripción de cada perfil aparece al seleccionarlo. Los administradores conservan todos los permisos y no se pueden modificar ni desactivar desde esta pantalla. No se permite asignar nuevos administradores desde la API de permisos.

El perfil `consulta` puede leer los módulos de negocio, incluidos reportes, compras y valoración del inventario, sin crear, modificar, eliminar, imprimir tickets con registro de impresión ni ejecutar sincronizaciones explícitas. No accede a la administración de usuarios. Cada petición vuelve a leer el perfil activo de PostgreSQL, por lo que las restricciones no dependen de metadatos editables ni de renovar el JWT. Las tablas internas mantienen RLS y no conceden escritura directa a `anon`/`authenticated`.

La migración `20261109234602_add_consulta_user_role.sql` agrega el rol y asigna a `consulta@cvrtransportinc.com` el perfil Solo consulta cuando existe en `auth.users`. Debe acompañar al despliegue de esta versión; las versiones anteriores no reconocen este rol.

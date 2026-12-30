# Compras internas

Módulo `/compras`. El administrador crea, confirma y cancela órdenes y registra facturas y abonos. Mostrador consulta las compras sin importes y registra recepciones (CVR-02; matriz en `docs/permisos.md`). Siigo aporta el catálogo y la validación vigente de proveedores y productos. Órdenes, recepciones, facturas del proveedor, abonos e historial permanecen en PostgreSQL. Las recepciones suman existencias en el inventario interno (`inventory.receiveInventory`), no en Siigo.

## Puesta en servicio

Aplicar `supabase/migrations/20260916211107_add_purchases.sql` mediante el procedimiento habitual de migraciones **antes** de desplegar el nuevo servidor. Regenerar Prisma (`bun run db:generate`). La migración es aditiva; no transforma gastos históricos. Migración aplicada y verificada en el proyecto Supabase de producción `xirmbnxgaflcnqlzagqc` durante la activación autorizada.

Las siete tablas nuevas tienen RLS y carecen de permisos para `anon` y `authenticated`. El acceso pasa por las rutas servidor, que consultan el rol interno. Los gastos derivados solo aparecen para administradores, incluidos conteos, sumas SQL y dashboard.

Para persistir IVA, aplicar también `supabase/migrations/20261012231526_purchase_order_vat.sql` y regenerar Prisma antes de ejecutar el servidor actualizado. Migración aplicada en producción `xirmbnxgaflcnqlzagqc` el 12/10/2026 por solicitud del usuario.

## Operación

1. Crear borrador con proveedor Supplier activo, productos vigentes y costos unitarios antes de impuestos. El formulario permite seleccionar IVA de 0%, 8% o 16%. La orden guarda subtotal, tasa e importe de IVA y total con IVA; estos valores se conservan al editar y confirmar y se muestran en detalle e impresión. El servidor calcula los importes a partir de las partidas, con redondeo a dos decimales. Guardar cambios antes de confirmar; confirmar congela proveedor y partidas. Las órdenes anteriores conservan sus costos y total originales, con IVA registrado en 0%; no se infiere el impuesto histórico.
2. Registrar recepciones completas o parciales en un almacén activo. La recepción, su movimiento de inventario, el saldo del almacén y el costo vigente se guardan en la misma transacción; si algo falla no queda nada a medias. No se puede recibir más de lo pendiente por partida.
3. Capturar cada factura del proveedor con folio, importe real y vencimiento. Puede registrarse antes de recibir mercancía. La aplicación muestra diferencias entre importe ordenado y facturado.
4. Registrar abonos contra facturas vigentes. Desde la factura de la orden se abona esa factura; desde **Cuentas por pagar → Registrar abono** un solo pago al proveedor se reparte entre varias de sus facturas en la misma moneda (sugerido de la que vence primero, editable por factura). La fecha del abono no puede ser posterior a hoy (es dinero que ya salió) ni anterior a la fecha de ninguna de las facturas que paga. Cada abono genera **un solo gasto** por el total pagado, con su tipo de cambio a MXN; registrar la factura no genera gasto. En CVR ese gasto es un solo movimiento de tesorería.
5. Para corregir, anular abono con motivo: elimina su gasto vinculado, anula el abono completo en todas las facturas que pagó, conserva el historial y restaura saldos. No se editan gastos vinculados desde Gastos. Facturas sin pagos vigentes pueden editarse o anularse. Recepciones anuladas dejan de contar como recibidas.

### Cuentas por pagar (CVR-07)

- **Facturas de apertura**: facturas abiertas al 31/12/2026 sin orden de compra (saldo inicial; la tesorería arranca el 01/01/2027). Se capturan con proveedor, moneda, folio, fecha anterior al 01/01/2027, vencimiento y saldo pendiente. Aparecen en cuentas por pagar como «Saldo inicial», se abonan igual que las demás y solo se anulan sin abonos vigentes. No cuentan como compras del periodo en Reportes.
- **Estados de cuenta** (`/compras/estados-de-cuenta`): el proveedor envía su estado de cuenta en PDF. Se registra fecha de corte, moneda y saldo reportado; después cada factura y abono del sistema hasta esa fecha se marca «coincide» o «diferencia» (con importe del PDF y nota), y las partidas que solo aparecen en el PDF se agregan aparte (positivo = cargo, negativo = abono). La **diferencia sin explicar** = saldo del proveedor − saldo del sistema − partidas extra − diferencias de importe; debe quedar en cero. La conciliación no cambia saldos ni gastos; se puede exportar a CSV, imprimir o anular.

Una factura vigente no puede repetir folio para el mismo proveedor (comparación sin distinguir mayúsculas). La cancelación de orden exige que no queden recepciones ni facturas vigentes. Fechas usan la zona horaria del proyecto y selector reutilizable Nuxt UI.

Desde el detalle, **Duplicar** abre una nueva compra con proveedor, moneda, IVA, notas y partidas (cantidades y costos) de la orden guardada, con fecha de hoy. Permite revisar y editar antes de guardar un nuevo borrador con folio propio. No copia recepciones, facturas, pagos ni historial; guardar valida nuevamente los catálogos vigentes.

## API y concurrencia

- `GET /api/purchases`: listado con `search` (proveedor), `dateFrom`, `dateTo`, `status`.
- `GET /api/purchases/:id`: detalle, saldos e historial.
- `POST /api/purchases`: `{ requestId, draft }`.
- `POST /api/purchases/:id/actions`: `{ requestId, version, command }`; esquemas en `shared/schemas/purchase.ts`.
- `GET /api/purchases/payables`: facturas vigentes de órdenes confirmadas y de apertura, con abonos aplicados (`paymentTotal`, `shared`).
- `POST /api/purchases/payments` `{ requestId, providerId, currencyCode, date, method, exchangeRate, applications[] }` (máx. 50 facturas) y `POST /api/purchases/payments/:id/void` `{ reason }`. Idempotente por `requestId` (`purchase_payments.request_id`); reutilizarlo con otros datos produce conflicto.
- `POST /api/purchases/opening-invoices` y `POST /api/purchases/opening-invoices/:id/void`.
- `GET|POST /api/purchases/statements`, `GET /api/purchases/statements/:id`, `POST /api/purchases/statements/:id/actions` `{ version, command }` (`check`, `uncheck`, `addExtra`, `voidExtra`, `void`). Todas solo admin (consulta lee).
- `GET /api/purchases/items`: historial por partida de órdenes confirmadas (liquidadas y vencidas incluidas; sin borradores ni canceladas), con filtros `productId`, `providerId`, `dateFrom`, `dateTo`, `page` y `page_size` (25 por defecto, máximo 100). `options=false` omite las opciones de los filtros (exportación CSV). Cada fila trae costo unitario, moneda, cantidad, recibido, pendiente e `isLatest` (partida de la compra confirmada más reciente del producto, sin importar filtros). Con `productId` devuelve `latest` (última compra y costo). Solo admin y `consulta` en lectura, porque muestra costos. Página: `/compras/historial`.

Un abono bloquea primero sus órdenes (en orden fijo) y después al proveedor; facturas de apertura y folios también bloquean al proveedor. Saldos se calculan con `purchase_payment_applications` vigentes. Todas las escrituras sobre una orden adquieren el mismo bloqueo transaccional mediante actualización condicional de versión. Repetir una solicitud idéntica devuelve el estado actual; reutilizar su UUID con datos distintos produce conflicto. En una recepción, reenviar el mismo `requestId` (doble clic o reintento de red; `usePurchaseAction` conserva el UUID mientras el comando y la versión no cambian) agrega cero unidades, y otra solicitud con la versión anterior se rechaza sin tocar el almacén. Consultas Siigo ocurren antes de abrir la transacción. No existen llamadas de escritura a Siigo.

## Validación

- `bun run test`: pruebas unitarias, autorización y regresiones del proyecto.
- `INVENTORY_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres bun run test:inventory-db`: crea y elimina una base temporal en el PostgreSQL local. Incluye los escenarios de CVR-04: 4 de 10 recibidas (saldo +4, 6 pendientes), reintento idéntico y versión obsoleta (+0), recepción fallida sin cambios y filtros e indicador de última compra del historial.
- `PURCHASE_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55439/postgres bun run test:purchases-db`: 11 escenarios, con Siigo simulado. Usa una base desechable en el puerto 55439; el runner rechaza destinos fuera de localhost y elimina sus registros de prueba. Para prepararla, inicia PostgreSQL con `docker run -d --rm --name pinturas-compras-pg -p 127.0.0.1:55439:5432 -e POSTGRES_PASSWORD=postgres public.ecr.aws/supabase/postgres:17.6.1.141`. Antes de aplicar las migraciones, crea como `supabase_admin` las tablas mínimas `storage.buckets` (`id`, `name`, `public`, `file_size_limit bigint`, `allowed_mime_types text[]`) y `storage.objects` (`id`, `bucket_id`, `name`, `owner`, `metadata`), ambas propiedad de `postgres`. Aplica en orden todos los archivos `supabase/migrations/*.sql` con `psql -v ON_ERROR_STOP=1`. La prueba no lee `DATABASE_URL` ni credenciales Siigo. Al terminar, detén solo el contenedor desechable `pinturas-compras-pg`.
- `bun run lint`, `bun run check`, `bun run db:validate`, `bun run build`.

Verificado en Chrome del usuario con copia temporal aislada y PostgreSQL local: crear/confirmar orden, recepción parcial, factura, abono, gasto vinculado, bloqueo de edición, cuentas por pagar agrupadas, anulación y diseño de impresión. Los reemplazos de autenticación y catálogo de esa copia temporal no forman parte del repositorio.

### Costo vigente por producto

El saldo inicial y los conteos aplicados antes de activar el inventario permiten capturar el costo unitario con impuestos y su moneda (MXN o USD), con hasta seis decimales. Es un costo por producto: debe coincidir al cargar el mismo producto en varios almacenes. Se conserva por separado como costo inicial.

Al registrar una recepción, el costo vigente se obtiene de la última recepción no anulada de una orden confirmada que contenga ese producto. Se ordenan por fecha de recepción, fecha de registro e identificador; por eso cargar una recepción con fecha anterior no sustituye una más reciente. Borradores, confirmaciones, facturas, pagos, devoluciones y movimientos manuales posteriores no cambian el costo. La actualización ocurre en la misma transacción que la recepción, incluso antes de activar el inventario.

Anular una recepción recalcula el costo a partir de las recepciones vigentes; sin ellas, restaura el costo inicial. Se guarda y muestra la moneda original, sin conversión. La migración recupera costos de recepciones existentes; los productos sin compras recibidas ni costo inicial permanecen sin costo, pues no se infiere del precio de venta.

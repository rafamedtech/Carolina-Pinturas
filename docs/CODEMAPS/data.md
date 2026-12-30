<!-- Generado: 2026-12-21 | commit: 2e99ab8 | archivos: prisma/schema.prisma + 47 migraciones -->
# Datos — siigo-pinturas

PostgreSQL (Supabase). **Fuente de verdad del esquema: `supabase/migrations/*.sql`** (`supabase migration new`). `prisma/schema.prisma` refleja el modelo; validar con `bun run db:validate` y `bun run db:drift`. No usar `prisma migrate dev`. Cliente generado en `generated/prisma`.

## Identidad
AppUser (app_users) — rol (`admin|mostrador|vendedor|repartidor|igualaciones|consulta`), activo → repartidor?, expenses, productImages
Repartidor (repartidores) → appUser?, orders

## Catálogo Siigo (copia local)
SiigoProduct (siigo_products) — columnas consultables + `raw_payload` → prices, taxes, warehouses, components (Siigo), internalComponents/usedInComponents (ProductComponent, recetas internas), inventoryProduct, inventoryBalances
SiigoProductPrice (único productId+currencyCode+position) · SiigoProductTax · SiigoProductWarehouse · SiigoProductComponent · ProductComponent · ProductImage · ProductWrite (escrituras a Siigo pendientes/recuperables)
SiigoCustomer (siigo_customers) — terceros (clientes y proveedores), `is_internal_order_customer`, `cvr_workshop_slug` (único; `carroceria` = cliente interno de Carrocería CVR, CVR-21), requisito de factura → phones, contacts, orders, expenses, purchases
SiigoCustomerCreationReservation (siigo_customer_creation_reservations) — outbox del alta básica: `name_key`, `user_email`, `state` (pending|posted|confirmed|failed|released), `siigo_customer_id`, `input` (sin domicilio), `expires_at`. Únicos parciales solo en SQL: un nombre abierto (pending/posted) y un alta en curso por usuario (pending). RLS sin acceso público; CVR no la lee. Ver `docs/clientes-tipologia.md`

## Ventas
OrderStatus (order_statuses) — catálogo en BD: borrador, ingresado, confirmado, surtido, en_espera, en_camino, entregado, facturado, cancelado (semilla en migraciones). El estado fiscal se deriva de SalesOrderSiigoInvoice (README)
SalesOrder (sales_orders) — 47 campos; snapshots de cliente; totales; estado; repartidor?; warehouse?; vínculo CVR-21 `cvr_service_order_id` + copia `cvr_service_order_folio`, `cvr_linked_at`, `cvr_linked_by_email` (todo o nada, CHECK) + copia del trabajo del taller `cvr_vehicle`, `cvr_vehicle_unit` (Unidad de CVR, CVR-22.1) y `cvr_customer_name` (solo con OT, CHECK; las placas se retiraron en CVR-22.1 fase 3b, con respaldo en `_backup_cvr_sales_orders_22_1`, fuera del esquema Prisma; datos personales del cliente del taller: solo los reciben roles con `canViewInternalOrders`, los demás ven el folio; relleno: `scripts/backfill-cvr-service-order-snapshot.mjs`) → items, statusHistory, itemPriceHistory, payments, siigoInvoices, inventoryReservations, inventoryMovements
SalesOrderItem (único orderId+position) — snapshot de producto (código, nombre, unidad, precio, impuestos, payload)
SalesOrderItemPriceHistory · SalesOrderStatusHistory (fecha, usuario, rol, nota) · SalesOrderEvent (`sales_order_events`: tipo con CHECK, resumen, `details` {changes[], note}, actor; solo inserción)
SalesOrderPayment (sales_order_payments) — método, importe, moneda, `request_id`, `siigo_voucher_id`, `receipt_id?` (aplicación de un cobro), anulación (`voided_at`, `voided_by_email`, `void_reason`). Toda suma usa solo vigentes (`ACTIVE_ORDER_PAYMENT`); no se borran
SalesOrderCredit (sales_order_credits) — uno por pedido: autorizador y responsable (`app_users`), emisión, vencimiento (CVR-08.1)
SalesOrderReceipt (sales_order_receipts) — cobro real del cliente: `request_id`/`request_hash`, cliente, moneda, importe, anulación → applications (SalesOrderPayment)
CashAccountRule (cash_account_rules) — cuenta de Tesorería de CVR por `direction` (IN|OUT), `payment_method` y `currency_code` (único): `cvr_account_id` (sin FK, vive en CVR), copia del nombre, autor y fecha. RLS sin acceso público. CVR la lee solo para sugerir
SalesOrderSiigoInvoice — vínculo a factura Siigo

## Compras
PurchaseOrder → provider (SiigoCustomer), items, receipts, invoices, events
PurchaseItem (único orderId+position) · PurchaseReceipt (→ warehouse?, inventoryMovements) · PurchaseReceiptItem · PurchaseInvoice (order? — sin orden = apertura `opening`; provider, currency_code) → applications · PurchasePayment (provider, currency_code, `request_id` idempotencia; invoice_id solo legado/abono a una factura) → applications, expense? · PurchasePaymentApplication (payment+invoice, importe aplicado) · SupplierStatement → checks (match|difference por factura/abono), extras (partidas solo del PDF) · PurchaseEvent (`request_id` idempotencia)
Expense (expenses) → provider, product?, purchasePayment?, createdByUser
InternalExpense (internal_expenses) — autoconsumo, folio `GI-n`, almacén, `total_cost` a costo, `inventory_movement_id` (tipo `consumo_interno`), `reversal_movement_id` al anular; inmutable salvo anulación (trigger `private.internal_expenses_guard`) → InternalExpenseItem (internal_expense_items, foto de código/nombre/unidad/costo; inmutable). CVR no lo lee

## Inventario interno (independiente de Siigo)
InventorySettings (activación, `defaultOrderWarehouse?` = almacén por omisión de pedidos) · InventoryWarehouse · InventoryProduct (control interno) · InventoryBalance (warehouse+product) · InventoryReservation · InventoryMovement (origin_key, reversión, devoluciones; tipos de documento `surtido`, `recepcion`, `consumo_interno` no se revierten a mano) → InventoryMovementLine · InventoryCount → InventoryCountLine · InventoryEvent
Salida de stock al pasar pedido a `entregado`; `confirmado`, `surtido` y `en_camino` reservan (`inventory.syncOrderInventory`). El almacén del pedido lo resuelve `order-warehouse.resolveOrderWarehouse`: por omisión el de `inventory_settings`; solo admin elige otro.

## Bitácora
AuditEvent (audit_events) — solo inserción (trigger inmutable), RLS sin acceso público: entidad, acción, actor (id, email, rol), cuenta real si se usó «Cambiar usuario» (`switched_from_id`), motivo, fecha efectiva, origen, foto previa y cambios. Ver `docs/permisos.md`.

## Tablas leídas por CVR (contrato)
sales_orders, sales_order_items, sales_order_payments, sales_order_receipts, siigo_customers, siigo_products, expenses, inventory_balances, inventory_warehouses, cash_account_rules — columnas en `integraciones.md`. Cualquier migración que las renombre/elimine requiere cambio coordinado en CVRTRANSPORT. Contrato exacto en `tests/contracts/cvr-carolina.json` (copia del canónico de CVRTRANSPORT); `tests/unit/cvr-carolina-contract.test.ts` lo valida contra `prisma/schema.prisma` y corre en CI.

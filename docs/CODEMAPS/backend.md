<!-- Generado: 2026-12-21 | commit: 2e99ab8 | archivos: 110 rutas + 61 utils + 22 shared -->
# Backend — siigo-pinturas

Nitro (`server/`). Sesión: `server/middleware/supabase-session.ts` renueva cookies; `server/utils/supabase.ts#getVerifiedSupabaseClaims` verifica JWT; `server/utils/auth.ts#getAppSession` mapea `claims.sub` → `app_users`; si la cuenta puede cambiar de usuario (`canSwitchUsers`: rol admin y correo en `USER_SWITCH_EMAILS`) aplica el perfil de la cookie httpOnly `pinturas-user-switch` y expone la cuenta real en `userSwitch`. Callback de Auth: `server/routes/callback.get.ts`.

## Autorización
- `requireUser(event)` — usuario activo con rol válido.
- `requireRole(event, roles)` — admin siempre pasa. `consulta` pasa en GET/HEAD bajo `/api/(orders|purchases|reports|inventory|siigo|payments|products|dashboard|repartidores|expenses|internal-expenses|receivables)`.
- Roles: admin, mostrador, vendedor, repartidor, igualaciones, consulta (`app/types/siigo.ts#UserRole`).
- Conjuntos (`app/utils/roleAccess.ts`, fuente única de permisos de UI y estados por rol):
  ENT = ORDER_ENTRY_ROLES (admin, mostrador, vendedor, repartidor)
  LOG = ORDER_LOGISTICS_ROLES (admin, mostrador, vendedor)
  PROD = PRODUCT_MANAGEMENT_ROLES (admin)
  PURCHASE_RECEIPT_ROLES (admin, mostrador) — `canManagePurchases` (admin), `canReceivePurchases`, `canViewPurchaseFinancials` (admin, consulta)
  INVR / INVW = INVENTORY_READ_ROLES (admin, mostrador, vendedor) / INVENTORY_WRITE_ROLES (admin, mostrador) — `server/utils/inventory.ts`
- Rutas con `requireUser` aplican el permiso fino dentro de `orders.ts` (estados editables por rol, `canEditOrderRemision`, etc.).

## Rutas `server/api` → guarda → util principal
### Sesión, usuarios, configuración
GET  /api/auth/session → sesión → auth.getAppSession
GET  /api/auth/session-users → cuenta real (requireUserSwitchActor) → app_users activos
PUT  /api/auth/session-user → cuenta real (requireUserSwitchActor) → fija o borra la cookie del perfil efectivo
GET  /api/users · PATCH /api/users/[id] → admin → app_users
GET  /api/siigo/status → admin → siigo.siigoConfigured
GET  /api/catalog/prices → pública (lista de precios) → stored-products
PUT  /api/internal-order-customers → admin → siigo-customer-repository.replaceInternalOrderCustomers (`bodyShopCustomerId` marca Carrocería CVR)

### Pedidos (ventas y cotizaciones) — `orders.ts` (2011 l)
GET  /api/orders → user → listOrders (`view=internal_customers`: admin, mostrador, consulta; incluye partidas y `cvrServiceOrder` (folio, vehículo, Unidad, cliente del taller); búsqueda también por folio de OT, Unidad y cliente del taller)
POST /api/orders → ENT → createOrder (revalida cliente en Siigo y productos en PostgreSQL; snapshots; order-cvr-link.resolveNewOrderCvrLink: clientes internos solo admin o mostrador (order-internal-customer); Carrocería exige `cvrServiceOrderId` salvo en cotización; OT válida en CVR)
GET  /api/orders/[id] → user → getOrder · PUT → ENT → updateOrder (cambiar a cliente interno: admin o mostrador)
PATCH /api/orders/[id]/status → user → updateOrderStatus (+ syncOrderInventory; convertir cotización o reabrir cancelado de cliente interno: admin o mostrador; Carrocería exige OT ligada)
PATCH /api/orders/[id]/remision · /pago → user
PATCH /api/orders/[id]/cvr-order → LOG → order-cvr-link.updateOrderCvrServiceOrder (CVR-21: solo cliente Carrocería; entregado: admin o mostrador; cancelado: nadie; CVR valida la orden; con OT ya vinculada, cambiarla o quitarla (`null`) es solo admin en cualquier estado → 403; sin vínculo, los roles de LOG vinculan)
GET  /api/cvr/service-orders?search= → LOG → cvr-integration.searchCvrServiceOrders (proxy de solo lectura a CVR; 503 sin configurar, 502 si CVR falla)
GET·PUT /api/cvr/cash-account-rules → admin (consulta no) → cash-account-rules.ts: reglas de cuenta por dirección, método y moneda; PUT recibe solo cambios (`cvrAccountId: null` quita) y comprueba cada cuenta en CVR (400 inexistente, inactiva o de otra moneda; 502/503 si no se puede comprobar)
PATCH /api/orders/[id]/repartidor · /tags · /invoice-requirement → LOG
PATCH /api/orders/[id]/warehouse → admin → inventory_warehouses
PATCH /api/orders/[id]/items/[itemId]/{cantidad,precio,observaciones} · DELETE /items/[itemId] → user
GET  /api/orders/[id]/inventory → user → orderInventoryView
GET  /api/orders/[id]/return-context → INVW → orderReturnContext
POST /api/orders/[id]/ticket-print → user → ticket-printer (impresora de red)
GET  /api/orders/statuses → user · /tags → ENT · /counter-customer → ENT · /body-shop-customer → ENT (cliente interno de Carrocería) · /inventory-context → ENT (ajustes con `defaultOrderWarehouseId` + almacenes activos)
GET  /api/orders/customers/[id]/balance → ENT → customer-balance

### Cobros y documentos Siigo
GET  /api/payments → LOG
GET  /api/orders/[id]/payments/context · POST /api/orders/[id]/payments → LOG → order-payments
POST /api/orders/[id]/payments/[paymentId]/void → admin → order-payments.voidOrderPayment (anula con motivo; 409 si es de un cobro o tiene recepción Siigo)
POST /api/orders/[id]/payments/[paymentId]/siigo-receipt → LOG → siigo-vouchers (recibo de pago Siigo)
GET/POST …/siigo-receipt/legacy-{context,assignment} → admin → asignación histórica
GET  /api/orders/[id]/siigo-invoice/context · POST /api/orders/[id]/siigo-invoice → LOG → siigo-invoices (factura Siigo; gated por `NUXT_SIIGO_INVOICE_WRITES_ENABLED`)
GET/POST/DELETE …/siigo-invoice/legacy-{context,assignment} → admin
GET  /api/siigo/invoices · /invoices/[id] · /vouchers · /summary → LOG

### Crédito y cobranza (CVR-08.1) — `receivables.ts`, `docs/cobranza.md`
GET  /api/orders/[id]/credit → LOG (consulta lee) → getOrderCreditContext · POST|PATCH → admin → saveOrderCredit
GET  /api/receivables → admin (consulta lee) → listReceivables (`asOf`, `customerId`, `collectorId`, `status`) · /people → admin (consulta lee)
POST /api/receivables/receipts → admin → createReceipt (multi-pedido, idempotente por `requestId`+`requestHash`; bloquea cliente y pedidos)
GET  /api/receivables/receipts/[id] → admin (consulta lee) · POST …/[id]/void → admin → voidReceipt

### Catálogo Siigo (productos y terceros)
GET  /api/siigo/products · /[id] → ENT → stored-products (PostgreSQL), siigo-catalog
POST /api/siigo/products · PUT /[id] · PATCH /[id]/active · PUT|DELETE /[id]/image → PROD → managed-products, product-images
GET  /api/siigo/products/context · /sat → PROD
POST /api/siigo/products/{recover,retry-write,discard-write,write-review} → PROD → managed-products (escrituras pendientes `product_writes`)
GET  /api/products/[id]/cost → PROD → product-costs · /activity → por sección → product-activity
GET  /api/siigo/customers · /[id] · POST · PUT /[id] · PATCH /[id]/invoice-requirement · POST /sync → ENT → siigo-customers, siigo-customer-sync, siigo-customer-import (tipología: alta básica sin factura deriva RFC genérico, correo sintético y ciudad por omisión en `customer-validation`; los clientes con factura se gestionan solo en Siigo: PUT de un cliente (rol cliente) interno / con `requires_invoice` / con `internal.requiresInvoice: true` (los solo-proveedor no se bloquean) y POST `billingMode: 'invoice'` (o contrato sin `billingMode` con RFC real) → 409 `siigo_managed` sin tocar Siigo ni PostgreSQL (PUT sin fila local → 409 `not_synced`); «requiere factura» solo por PATCH `invoice-requirement` (pasar `requires_invoice` de true a false exige admin → 403 `siigo_managed`, también en el PUT de un solo-proveedor con `internal`), que al activar valida los datos fiscales en Siigo y responde 400 si faltan; POST/PUT devuelven `internal` del cliente recién creado; el POST `basic` (y el contrato sin `billingMode` con RFC genérico) es idempotente: `siigo-customer-dedup` busca nombre normalizado (+ teléfono) y responde 200 `existing: true` / 409 `possible_duplicate` / 429 `rate_limited` (30 altas por usuario y hora); reserva persistida (`siigo-customer-reservations`, outbox) única por usuario y nombre → 429/409 `busy`; el POST a Siigo va fuera de la transacción y repetir un alta `posted` la concilia por ID)
PATCH /api/siigo/customers/[id]/roles → LOG → siigo-customer-repository (en un registro con `requires_invoice` / `internal_orders` solo admin: 403 `siigo_managed`, `customer-invoice-lock`)

### Compras — `purchases.ts`, `purchase-domain.ts`, `purchase-visibility.ts`, `purchase-history.ts`
POST /api/purchases → admin
GET /api/purchases · GET /api/purchases/[id] → admin, mostrador (`purchaseViewForRole`: mostrador sin costos, facturas ni abonos)
POST /api/purchases/[id]/actions → admin; mostrador solo `receive` → (recepciones → inventory.receiveInventory; pagos → expenses)
GET /api/purchases/payables · POST /api/purchases/payments(/[id]/void) · POST /api/purchases/opening-invoices(/[id]/void) → admin (consulta lee) → payables.ts: abono multi-factura = 1 gasto, facturas de apertura (CVR-07)
GET|POST /api/purchases/statements · GET /api/purchases/statements/[id] · POST …/[id]/actions → admin → supplier-statements.ts (conciliación manual contra PDF)
GET /api/purchases/items → admin (consulta lee) → purchase_items de órdenes confirmadas: filtros producto/proveedor/periodo, recibido/pendiente, `isLatest`, `latest` (CVR-04)

### Inventario — `inventory.ts` (533 l)
GET  /api/inventory/[resource] → INVR (counts/movements: INVW) → listInventory (`inventoryForRole`: sin costos salvo admin/consulta)
POST /api/inventory/actions → INVW → executeInventory (movimientos, conteos, traspasos, almacenes; `defaultOrderWarehouse` solo admin)
GET  /api/inventory/summary → admin,consulta
GET  /api/inventory/valuation → admin → inventoryValuation

### Gastos, repartidores, reportes
GET|POST /api/expenses · PUT|DELETE /api/expenses/[id] → LOG → expenses
GET /api/internal-expenses → LOG · POST, POST /[id]/void → admin, mostrador (`INTERNAL_EXPENSE_WRITE_ROLES`) → internal-expenses (autoconsumo: salida `consumo_interno` a costo; anular = reversa automática). Costos solo con `canViewPurchaseFinancials`. Ver `docs/gastos-internos.md`
GET  /api/repartidores → ENT · POST, GET /[id] → LOG → repartidores
GET  /api/dashboard/summary → LOG → dashboard-period
GET  /api/reports/summary → admin → reports (sales_orders, payments, expenses, purchase_invoices, internal_expenses: reclasifica autoconsumo de material a operativos)

## server/utils (agrupado)
Siigo API (lógica pura en `@rafamedtech/nuxt-shared/siigo-mexico`): siigo.ts (OAuth en memoria, `siigoRequest`), siigo-errors, siigo-catalog (caché), siigo-products, siigo-product-sat, siigo-product-sync, siigo-persistence (upsert local), siigo-customer* (dedup idempotente del alta básica en `siigo-customer-dedup`, reservas en `siigo-customer-reservations`), siigo-order-customer, siigo-invoices, siigo-invoice-reconciliation, siigo-vouchers
Pedidos: orders, order-validation (Zod), order-payments (`ACTIVE_ORDER_PAYMENT`, `refreshOrderPaymentSummary`, anulación), receivables (crédito, cobros, saldo a una fecha), order-recipe-units, customer-balance, customer-validation, customer-invoice-lock (403 `siigo_managed` en clientes que facturan: solo admin borra `requires_invoice` o cambia sus roles)
Productos: managed-products, stored-products, product-catalog-persistence, product-compositions (recetas), product-costs, product-images (Supabase Storage), product-activity, product-unit
Compras/inventario: purchases, payables, supplier-statements, purchase-domain, purchase-history, inventory, inventoryValuation
Bitácora: audit (`recordAuditEvent` → `audit_events`, misma transacción; anulación de pagos y cobros, créditos, edición/borrado de gastos). Matriz: `docs/permisos.md`
Historial del pedido: order-events (`recordOrderEvent` → `sales_order_events` en la transacción de cada cambio; `diffOrderSnapshots` para la edición completa; `buildOrderTimeline` arma `timeline` en `getOrder`, con pagos/cobros/factura/crédito solo para LOG + consulta)
Otros: expenses, internal-expenses, repartidores, repartidor-validation, reports, dashboard-period, ticket-printer, prisma, supabase, auth

## shared/
schemas/{inventory,product,purchase,payables,internal-expense}.ts (Zod) · types/{inventory,ticket,customerBalance,product-activity,purchase-history,receivables,internal-expense} · utils/receivables (antigüedad, `paymentCountsAsOf`) · utils/{datetime (MEXICO_TIME_ZONE), internalExpense, orderAmounts, paymentMethods (SAT), productTaxes (porcentajes de impuestos; `null` si falta alguno), purchaseTotals, siigoReceiptDates, ticketEscpos, businessInfo}

## Pruebas
`vitest run`: tests/unit (106), tests/nuxt (65, componentes). E2E en navegador contra el entorno local: `test:e2e` (Playwright, `e2e/`, 7 pruebas en 5 archivos; fuera de CI). BD real: `test:inventory-db`, `test:purchases-db`, `test:receivables-db`, `test:customer-reservations-db` → tests/integration; sin su variable se omiten con código 0. Requisitos, guardas y omisiones: README § «Pruebas opcionales».

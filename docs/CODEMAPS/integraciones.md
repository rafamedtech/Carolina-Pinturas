<!-- Generado: 2026-12-21 | commit: 2e99ab8 | archivos: 23 (nuxt.config.ts, .env.example, server/utils/siigo*.ts + cvr*.ts) -->
# Integraciones — siigo-pinturas

## Variables de entorno (solo nombres)
NUXT_PUBLIC_SITE_URL, NUXT_PUBLIC_SUPABASE_URL, NUXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY — públicas
NUXT_SUPABASE_SECRET_KEY — servidor (Storage de imágenes, administración)
NUXT_SIIGO_API_URL, NUXT_SIIGO_USERNAME, NUXT_SIIGO_ACCESS_KEY, NUXT_SIIGO_APPLICATION_ID — servidor
NUXT_SIIGO_INVOICE_WRITES_ENABLED, NUXT_SIIGO_FISCAL_WRITES_ENABLED — interruptores de escrituras fiscales
DATABASE_URL (pooler 6543), DIRECT_URL (5432)
NUXT_CVR_INTEGRATION_URL, NUXT_CVR_INTEGRATION_TOKEN — servidor; consulta de órdenes de Carrocería (CVR-21) y de cuentas de Tesorería en CVR
NUXT_CVR_SYNC_TOKEN — servidor; token del aviso de pedidos a CVR, mismo valor que `CAROLINA_SYNC_TOKEN` de CVR (CVR-23.1)
NUXT_SHARED_LOCAL — solo desarrollo: usa ../nuxt-shared como capa (`scripts/nuxt-shared-layer.mjs`); falla con CI/VERCEL

## Siigo México API
La lógica pura (cliente, errores, normalizadores, constructor de facturas) viene de `@rafamedtech/nuxt-shared/siigo-mexico`; `server/utils/siigo*.ts` la configura y la reexporta.
`server/utils/siigo.ts`: OAuth (username + access_key) con token en memoria; encabezado `SiigoAPI-Application-Id`. `siigoConfigured()` condiciona cada ruta; sin configuración la UI muestra estado de conexión.
- Lectura: productos (sincronizados a `siigo_products` al pulsar Actualizar/facturar/editar), terceros, facturas, comprobantes, catálogo SAT.
- Escritura: productos y terceros (admin), facturas de pedido y recibos de pago (LOG) — solo con interruptores activos. Siigo no tiene recurso de pedidos: los pedidos viven solo en PostgreSQL.
- Alta básica de clientes (outbox, `siigo-customer-sync` + `siigo-customer-reservations`): reserva en PostgreSQL (tx corta: único por nombre y usuario, tope, duplicados) → `POST /v1/customers` sin transacción → `posted` con el ID → cliente local + `confirmed` (tx corta). Una reserva `posted` se concilia al repetir el alta con `GET /v1/customers/{id}`, sin otro POST.
- Local: `scripts/siigo-local.mjs` simula la API en `127.0.0.1:55328` (clientes/productos desde la base local + `.local/siigo-local.json`, catálogos fijos, 403 en documentos fiscales). `bun run dev:local` (puerto 3001) lo usa vía `.env.local-stack`. Sonda real del límite de `address.street` (20 caracteres): `scripts/probe-siigo-customer-street.mjs` (abreviatura en `app/utils/siigoStreet.ts`).
- Docs: `docs/siigo-products.md`, `docs/siigo-payments.md`; skill `.agents/skills/siigo-mexico-integration`.

## Supabase
Auth (cookies SSR, `/auth/callback`), Storage (bucket de imágenes de producto), PostgreSQL. Local en puertos 55320–55329 (`bun run db:start`).

## Impresión de tickets
Red: `server/utils/ticket-printer.ts` (direcciones permitidas) · Bluetooth/navegador: `useBluetoothPrinter`, `shared/utils/ticketEscpos.ts`.

## CVRTRANSPORT lee esta base (solo SELECT, clave secreta)
- sales_orders: id, folio, order_date, total, tax_total, currency_code, customer_id, customer_name_snapshot, status_key, cvr_service_order_id (las dos últimas también para el gasto de la orden de Carrocería, CVR-23)
- sales_order_items: id, order_id, product_name_snapshot, total, tax_amount, quantity, product_id
- sales_order_payments: id, order_id, payment_date, payment_method, amount, currency_code, reference, receipt_id, voided_at
- sales_order_receipts: id, date, payment_method, amount, currency_code, reference, customer_name_snapshot, voided_at (cobro multi-pedido = un movimiento de tesorería, CVR-08.1)
- siigo_customers: is_internal_order_customer · siigo_products: account_group_name, unit_cost, cost_currency
- expenses: id, expense_date, category, amount, exchange_rate, provider_name_snapshot, purchase_payment_id
- inventory_warehouses: id, code, name · inventory_balances: warehouse_id, product_id, quantity
- cash_account_rules: id, direction, payment_method, currency_code, cvr_account_id (sugerencia de cuenta en tesorería)
Fuente: `CVRTRANSPORT/server/utils/carolina-{reports,inventory,treasury,order-expenses}.ts`. Contrato verificado en CI: `tests/contracts/cvr-carolina.json` + `tests/unit/cvr-carolina-contract.test.ts`.

## CVR → órdenes de Carrocería (CVR-21, solo lectura)
`server/utils/cvr-integration.ts` consulta `CVRTRANSPORT /api/integrations/carolina/service-orders` (búsqueda y `/[id]`) con `Authorization: Bearer NUXT_CVR_INTEGRATION_TOKEN`, URL fija `NUXT_CVR_INTEGRATION_URL`, timeout 10 s, sin reintentos; valida la respuesta con Zod. CVR solo devuelve órdenes de talleres BODY_SHOP y sin importes. El pedido guarda `cvr_service_order_id` y una copia del folio; el vínculo no se infiere ni cambia automáticamente. Local: `scripts/local-stack-env.mjs` apunta a `http://localhost:3000` con el token fijo de desarrollo.

## CVR → cuentas de Tesorería (solo lectura)
`listCvrCashAccounts` consulta `CVRTRANSPORT /api/integrations/carolina/cash-accounts` con el mismo token de consulta: cuentas activas de Carolina o compartidas (id, nombre, tipo, moneda). Las usa Configuración › Cuentas (`server/utils/cash-account-rules.ts`, `shared/schemas/cash-account-rules.ts`). Las reglas no mueven dinero: CVR las lee para sugerir y una persona asigna allá. Los cobros en USD no admiten regla (R-18). `NON_CASH_METHODS` debe coincidir con `CVRTRANSPORT/shared/treasury.ts`.

## Capa `@rafamedtech/nuxt-shared`
Componentes Detail*/List*/Reports*/Auth*/App*, catálogo Siigo México (`2/4` en selector, `02/004` en payload). Ver `nuxt-shared/docs/CODEMAPS/`.

## Dependencias de marco
nuxt `^4.7.1` y @nuxt/ui `^4.13.3` (`engines.node` >=22); `@rafamedtech/nuxt-shared` en `0.14.0`. `@unovis` fuera (sin imports; sale `maplibre-gl` del lockfile). Overrides de transitivas en `package.json`; `minimumReleaseAge` y sus exclusiones en `bunfig.toml`. Detalle y changelog: `docs/dependencias.md`.

## Despliegue
Vercel. CI: `.github/workflows/ci.yml` (lint, typecheck, test, build), `db-migrate.yml` (migraciones Supabase, tras `scripts/ci-gate.sh`).

## Aviso a CVR: gasto de la orden de Carrocería (CVR-23)
`server/plugins/cvr-order-expense-sync.ts` (hook `beforeResponse`) detecta respuestas exitosas que cambian total, estado o vínculo de un pedido (`server/utils/cvr-order-expense-sync.ts`: alta, edición, `status`, `cvr-order`, borrar partida, cantidad, precio) y, si cambió el vínculo (`cvr-order` avisa siempre), el pedido tiene orden vinculada o su cliente es Carrocería, llama `notifyCvrSalesOrderChanged` → `POST CVRTRANSPORT /api/integrations/carolina/sales-orders/[id]/sync` con `NUXT_CVR_SYNC_TOKEN` (si falta, no avisa y lo registra en el log; nunca usa el de consulta), timeout 5 s, sin cuerpo ni importes. Nunca falla la petición: si CVR no responde, su cron diario reconcilia. No renombres ni cambies el significado de `cvr_service_order_id`, `status_key`, `total`, `currency_code`, `order_date` o `folio` sin coordinar con CVR.


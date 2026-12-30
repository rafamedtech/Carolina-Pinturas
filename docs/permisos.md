# Permisos y trazabilidad

Matriz operativa de Carolina Pinturas (CVR-02). La fuente única de permisos en código es `app/utils/roleAccess.ts`; cada ruta de `server/api` la aplica con `requireRole`. Los checks del cliente son solo UX.

## Matriz por flujo

C = consulta · R = registra · A = autoriza o revierte · — = sin acceso

| Flujo | admin | mostrador | vendedor | repartidor | igualaciones | consulta |
| --- | --- | --- | --- | --- | --- | --- |
| Pedidos y cotizaciones | R/A | R | R | R (estados de reparto) | C (cola de igualaciones) | C |
| Pedidos internos: pestaña «Internos» | R/A | R | — | — | — | C |
| Pedidos internos: alta, cotización y conversión (cliente interno o Carrocería con OT) | R/A | R | — | — | — | — |
| Cobros de pedido (uno a la vez) | R/A | R | R | — | — | C |
| Anular pagos y cobros (con motivo) | A | — | — | — | — | — |
| Crédito del pedido y cobros a varios pedidos (`/cobranza`) | R/A | — | — | — | — | C |
| Gastos (sin abono de compra) | R/A | R | R | — | — | C |
| Gastos internos (autoconsumo): registrar y anular | R/A | R/A (sin costos) | C (sin costos) | — | — | C |
| Compras: crear, editar, confirmar, cancelar | R/A | — | — | — | — | C |
| Compras: consultar y **registrar recepciones** | R | R (sin costos ni facturas) | — | — | — | C |
| Compras: anular recepción | A | — | — | — | — | — |
| Compras: historial por partida con costos (`/compras/historial`) | R | — | — | — | — | C |
| Facturas y abonos a proveedor, cuentas por pagar | R/A | — | — | — | — | C |
| Inventario: movimientos, conteos, traspasos | R/A | R | C | — | — | C |
| Devolución de un pedido entregado o cancelado | R | R | — | — | — | C |
| Almacén de un pedido y almacén por omisión | R/A | — (sale del almacén por omisión) | — (sale del almacén por omisión) | — | — | C |
| Cuentas de Tesorería por método de pago (Configuración › Cuentas) | R/A | — | — | — | — | — |
| Catálogo de productos y precios | R/A | — | — | — | — | C |
| Corte de caja | Pendiente CVR-09 | | | | | |

Vendedor no opera inventario: consulta los gastos internos, pero solo admin y mostrador los registran y anulan, porque descuentan o devuelven existencias (`INTERNAL_EXPENSE_WRITE_ROLES`; `POST /api/internal-expenses` y `/[id]/void` responden 403 a los demás). El botón «Agregar gasto» de vendedor solo ofrece «Gasto operativo».

Mostrador ve las compras con cantidades, recibido y recepciones; el servidor envía costos, totales, saldos, facturas y abonos en cero o vacíos (`purchaseViewForRole` en `server/utils/purchase-visibility.ts`). Es el mismo criterio que oculta a los roles operativos los gastos vinculados a abonos de compra.

El costo unitario de inventario es el último costo de compra, así que solo lo ven admin y consulta: `GET /api/inventory/*` elimina `unitCost`, `costCurrency`, `initialUnitCost` e `initialCostCurrency` para los demás roles (`inventoryForRole`). La tabla de existencias, el detalle de producto y el formulario de entradas ocultan el costo; el inventario inicial sigue pidiendo costo porque es obligatorio.

Los pedidos nuevos salen del almacén por omisión (`inventory_settings.default_order_warehouse_id`, Configuración › Inventario, inicializado con «Mostrador»). Solo admin elige otro almacén al crear o editar un pedido, cambia el almacén por omisión o usa `PATCH /api/orders/[id]/warehouse`. Si otro rol envía un almacén, el servidor lo ignora sin error: al crear usa el de omisión y al editar conserva el actual (`resolveOrderWarehouse` en `server/utils/order-warehouse.ts`). Un pedido sin almacén toma el de omisión al editarse o al reservar. El almacén por omisión no se puede desactivar.

Los pedidos internos (cliente marcado en Configuración › Pedidos internos) se ven en la pestaña «Internos» de `/ventas` (`canViewInternalOrders`: admin, mostrador, consulta; `GET /api/orders?view=internal_customers` responde 403 a los demás). Admin y mostrador los crean desde Nuevo › Pedido interno (`canCreateInternalOrders`), que pregunta si es para un cliente interno (`/ventas/nuevo-pedido?tipo=interno`) o para el taller de Carrocería (`?tipo=carroceria`). El pedido de Carrocería exige una orden de trabajo de CVR y siempre lo entrega mostrador: se crea como `entregado`. El servidor vuelve a validar el rol, que el cliente sea Carrocería y la orden en CVR (`resolveNewOrderCvrLink` en `server/utils/order-cvr-link.ts`). El servidor aplica las reglas de cliente interno (`server/utils/order-internal-customer.ts`) en todo lo que crea un pedido: solo admin y mostrador registran pedidos o cotizaciones de clientes internos (incluido Carrocería) al crearlos (`POST /api/orders`), al cambiar el cliente de una cotización (`PUT /api/orders/[id]`) y al convertir una cotización en pedido o reabrir un pedido cancelado (`PATCH /api/orders/[id]/status`); los demás roles reciben 403. Un pedido de Carrocería exige orden de trabajo: el alta sin `cvrServiceOrderId` y la conversión o reapertura sin OT ligada responden 422 (la cotización la liga antes desde su detalle). Con la OT ya vinculada, solo admin la cambia o la quita, en cualquier estado cotización incluida (`canChangeLinkedCvrServiceOrder`; `PATCH /api/orders/[id]/cvr-order` responde 403 a los demás); sin vínculo, los roles de vínculo la seleccionan. El detalle («Trabajo del taller») no muestra quién ni cuándo la vinculó. Los pedidos de Carrocería no se facturan: el editor no ofrece «Requiere factura», el servidor guarda `requiresInvoice = false` y `PATCH /api/orders/[id]/invoice-requirement` responde 422; el detalle oculta Facturar y Asignar factura, y conserva Pagos para registrar el cobro cuando el cliente del taller liquide la OT. Los pedidos internos ya creados conservan sus reglas de edición. En el flujo normal, el selector de clientes oculta los internos a los demás roles y oculta Carrocería en pedidos nuevos (se capturan desde Pedido interno › Carrocería). La pestaña «Internos» tampoco es una restricción de datos: la lista general y el detalle ya muestran pedidos internos a los roles con acceso a pedidos.

## Trazabilidad

Cada cambio que afecta saldo o inventario debe poder seguirse hasta su documento y su usuario, incluida su reversión.

| Registro | Dónde queda la traza |
| --- | --- |
| Compras, recepciones, facturas y abonos | `purchase_events` (acción, detalle, usuario, `request_id` idempotente) y `void_reason` en anulaciones |
| Movimientos de inventario | `inventory_events`, `inventory_movements` (`origin_key`, `reversal_of_id`); inmutables |
| Estados de pedido | `sales_order_status_history` (creación y cambios de estado) |
| Cambios del pedido sin tabla propia | `sales_order_events` (edición completa con antes → después, cantidad, precio, observaciones y borrado de partidas, remisión, repartidor, etiquetas, factura requerida, almacén, OT de CVR, recepciones de Siigo y factura asignada o retirada) |
| Pagos de pedido anulados | `voided_at`, `voided_by_email`, `void_reason` en `sales_order_payments` y `audit_events` (`entity_type = sales_order_payment`, `action = void`) con la foto previa |
| Cobros a varios pedidos | `sales_order_receipts` (quién, `request_id`) y, al anular, `audit_events` (`entity_type = sales_order_receipt`) |
| Créditos de pedido | `sales_order_credits` (creó, editó) y `audit_events` (`entity_type = sales_order_credit`) |
| Gastos editados o eliminados | `audit_events` (`entity_type = expense`) con la foto previa y, al editar, el resultado |
| Gastos internos anulados | `internal_expenses` (`voided_*`, `reversal_movement_id`) y `audit_events` (`entity_type = internal_expense`) |
| Cuentas por método de pago | `cash_account_rules` (`updated_by_*`, `updated_at`): último autor de cada regla. No mueve dinero; la asignación queda en la bitácora de CVR |

`audit_events` es de solo inserción (trigger `private.audit_events_immutable`), con RLS activo y sin acceso para `anon`/`authenticated`. Se escribe en la misma transacción que el cambio con `recordAuditEvent` (`server/utils/audit.ts`). Cuando el administrador general opera como otro usuario («Cambiar usuario» en el menú de usuario), el actor es el perfil elegido y `switched_from_id` guarda la cuenta real; los historiales con nombre del actor (`sales_order_events`, `created_by_*`) registran el perfil elegido. `sales_order_events` sigue la misma regla (trigger `private.sales_order_events_immutable`, salvo el borrado en cascada del pedido) y se escribe con `recordOrderEvent` (`server/utils/order-events.ts`).

**Historial del pedido.** El detalle (`GET /api/orders/[id]` → `timeline`) une estados, eventos, precios, pagos y su anulación, cobros aplicados, factura de Siigo y crédito (`audit_events`). Pagos, cobros, factura y crédito solo aparecen para admin, mostrador, vendedor y consulta; repartidor e igualaciones ven el resto. Los cambios anteriores a `sales_order_events` (migración 20261210200000) solo muestran lo que ya estaba en esas tablas.

Desde CVR-08.1 los pagos de pedido no se borran: se anulan con motivo y dejan de contar en saldos, `paymentStatus` y reportes de Pinturas, y en la tesorería y el consolidado de CVR (CVR#45). Ver [cobranza.md](cobranza.md). Los gastos se siguen eliminando físicamente; CVR-06 muestra como diferencia el gasto que cambie o desaparezca (`tests/contracts/cvr-carolina.json`).

# Crédito y cobranza (CVR-08.1)

Cuentas por cobrar de pedidos de Carolina Pinturas: quién autorizó cada crédito, quién sigue el cobro, vencimiento, saldo a una fecha y cobros reales del cliente. Basado en la cobranza de CVR (`CVRTRANSPORT/docs/cobranza.md`), adaptado a pedidos. Permisos en [permisos.md](permisos.md). **Nada de este módulo escribe en Siigo.**

## Reglas

- **Crédito del pedido.** Un `sales_order_credits` por pedido: autorizador, responsable del cobro (ambos `app_users` activos que no sean `consulta`), emisión, vencimiento y notas. Solo admin lo registra o edita (`POST`/`PATCH /api/orders/:id/credit`), en cualquier pedido que no sea cotización ni cancelado; al registrarlo el pedido debe tener saldo.
- **Fechas.** Emisión por omisión = día de la última entrega (historial de estado `entregado`, en hora de México); sin entrega registrada, el admin la captura. El vencimiento por omisión es el `dueDate` de la factura Siigo PPD del pedido (la factura es 1:1 con el pedido). El vencimiento no puede ser anterior a la emisión ni la emisión anterior al pedido.
- **El crédito no bloquea la entrega.** Un pedido `entregado` o `facturado` con saldo y sin crédito aparece en `/cobranza` como **«Saldo sin crédito»** (sin antigüedad) y en el detalle del pedido con el botón «Registrar crédito».
- **Cancelar.** Un pedido con crédito y saldo no se cancela (409): se cobra o se ajustan sus partidas.
- **Cobro de un pedido.** Sigue igual para admin, mostrador y vendedor (`POST /api/orders/:id/payments`).
- **Cobro a varios pedidos** (solo admin, `POST /api/receivables/receipts`). Un `sales_order_receipts` es el dinero que entregó el cliente. Se aplica a pedidos del mismo cliente y moneda en una transacción y crea una fila de `sales_order_payments` por pedido con `receipt_id`, `payment_date` = fecha del cobro y `provider = 'local'`. La suma aplicada debe ser igual al importe; ninguna aplicación supera el saldo de su pedido. Sin fechas futuras, sin cotizaciones ni cancelados, y sin fechas anteriores al pedido.
- **Idempotencia.** El formulario envía `requestId`. Repetirlo, aun en paralelo, devuelve el mismo cobro (`repeated: true`); con otros datos responde 409. El servidor bloquea el cliente y luego los pedidos en orden fijo; el pago de un pedido y las anulaciones también bloquean el pedido.
- **Anulación, no borrado.** Pagos y cobros se anulan con motivo (`voided_at`, `voided_by_email`, `void_reason`) y conservan su historia (`audit_events`, acción `void`). Solo admin.
  - `POST /api/orders/:id/payments/:paymentId/void` reemplaza el antiguo `DELETE`. Un pago con recepción Siigo posible (`canDeletePaymentRecord`) responde 409. Un pago que pertenece a un cobro responde 409: se anula el cobro.
  - `POST /api/receivables/receipts/:id/void` anula el cobro y todas sus aplicaciones.
  - Ambas recalculan `paymentStatus`, `paymentMethod` y `paymentDate` del pedido con sus pagos vigentes.
- **Pagos vigentes.** Toda suma o listado de cobros filtra `voided_at IS NULL` (`ACTIVE_ORDER_PAYMENT` en `server/utils/order-payments.ts`): saldo y estado de pago del pedido, `/pagos`, saldo del cliente, reportes y recepciones Siigo. El detalle del pedido muestra los pagos anulados tachados con su motivo.
- **Saldo a una fecha (`asOf`).** Total vigente del pedido menos los pagos con `payment_date <= asOf` que no estaban anulados ese día (sin anular, o anulados después; el día de anulación se toma en hora de México). El cierre de enero no cambia por un cobro de febrero.
- **Antigüedad** (días vencidos a `asOf`): por vencer, 1–30, 31–60, 61–90 y más de 90. «Saldo sin crédito» se reporta aparte.

## Operación

1. **Registrar crédito.** Detalle del pedido › «Crédito y cobranza» › «Registrar crédito» (admin). Muestra autorizó, responsable, emisión, vencimiento y saldo.
2. **Consultar.** `/cobranza` (admin y consulta): pestañas «Con saldo» y «Todos» (incluye créditos liquidados), filtros «Saldo al» y responsable, búsqueda por cliente o pedido, moneda, totales (saldo, vencido, por vencer, saldo sin crédito), antigüedad y CSV.
3. **Registrar cobro** (admin). En `/cobranza`, «Registrar cobro»: cliente, importe, fecha, forma de pago (catálogo CFDI) y referencia. El importe se reparte del pedido que vence primero; cada línea se ajusta a mano.
4. **Detalle del cobro.** `/cobranza/cobros/:id`: datos, pedidos pagados y «Anular» (admin). En el detalle del pedido, cada pago de un cobro enlaza a él.

## API

| Ruta | Quién | Qué |
| --- | --- | --- |
| `GET /api/receivables` | admin; consulta lee | `asOf`, `customerId`, `collectorId`, `status=open\|all` |
| `GET /api/receivables/people` | admin (consulta no) | Usuarios elegibles para autorizar o cobrar |
| `GET /api/orders/:id/credit` | admin, mostrador, vendedor; consulta lee | Crédito, saldo, entrega y vencimiento de la factura PPD. Mostrador y vendedor no reciben notas ni correos de auditoría |
| `POST`/`PATCH /api/orders/:id/credit` | admin | Registrar o editar el crédito |
| `POST /api/receivables/receipts` | admin | Cobro a varios pedidos |
| `GET /api/receivables/receipts/:id` | admin; consulta lee | Detalle del cobro |
| `POST /api/receivables/receipts/:id/void` | admin | Anular cobro con motivo |
| `POST /api/orders/:id/payments/:paymentId/void` | admin | Anular pago con motivo |

## CVR

CVRTRANSPORT lee `sales_order_receipts` (un movimiento de tesorería por cobro) y omite de tesorería los pagos con `receipt_id` y los anulados; el consolidado excluye anulados (CVR#45). Contrato en `tests/contracts/cvr-carolina.json`; este módulo no cambia columnas.

## Pendiente

- Saldos de apertura (pedidos de 2026 abiertos al 31/12): CVR-18.
- Cobros de varios pedidos por otros roles.

## Despliegue y reversa

Sin migración: el esquema llegó con `20261208234500_sales_receivables` (Carolina-Pinturas#48). Antes de revertir este código, restaurar o borrar con script y bitácora los pagos anulados y los cobros: el código anterior no conoce `voided_at` y los sumaría.

## Pruebas

- `tests/unit/receivables.test.ts`, `tests/unit/order-payment-void.test.ts`.
- BD local: `RECEIVABLES_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres bun run test:receivables-db` (crédito, idempotencia en paralelo, tope por saldo, `asOf` con cierre de enero y cobro de febrero de 2027, cancelación bloqueada, anulaciones). Solo acepta hosts locales.

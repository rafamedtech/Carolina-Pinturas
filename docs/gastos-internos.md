# Gastos internos (autoconsumo)

Material que la tienda toma de su propio inventario para usarlo ella misma: tape, thinner, transparente, estopa, etc. No se compra ni se paga en el momento, así que no tiene proveedor ni forma de pago.

## Registro

- En `/gastos`, «Agregar gasto» despliega **Gasto operativo** (el flujo de siempre) y **Gasto interno**. Las pestañas *Operativos* / *Internos* (`?tipo=`) separan los listados.
- Un gasto interno lleva fecha, almacén, motivo, notas y de 1 a 50 productos con cantidad. Solo admite productos con control de inventario, activos y con costo registrado en MXN.
- Al guardar, `createInternalExpense` (`server/utils/internal-expenses.ts`) crea en la misma transacción una salida de inventario `consumo_interno` y el registro con la foto de cada línea (código, nombre, unidad, costo unitario). El costo es el `unitCost` del producto en ese momento; el total es la suma de líneas redondeadas (`internalExpenseCosts`). La petición es idempotente por `requestId` (`inventory_events`).
- Sin existencia disponible suficiente la salida se rechaza, igual que en pedidos.

## Anulación

- No se edita ni se borra: se **anula** con motivo. La anulación crea la reversa automática del movimiento (la existencia regresa al almacén), guarda quién y cuándo, y registra `audit_events` (`internal_expense`).
- La reversa manual del movimiento `consumo_interno` desde Inventario está bloqueada; solo se revierte anulando el gasto.
- Triggers en BD: `private.internal_expenses_guard` permite solo la anulación (una vez); `private.internal_expense_items_immutable` bloquea cambios a las líneas.

## Permisos

Consultan la lista los roles de gastos operativos (`ORDER_LOGISTICS_ROLES`: admin, mostrador, vendedor) y `consulta`. Registrar y anular mueve existencias, así que solo lo hacen admin y mostrador (`INTERNAL_EXPENSE_WRITE_ROLES`, `canWriteInternalExpenses`); vendedor recibe 403 y su botón «Agregar gasto» solo ofrece «Gasto operativo». Los costos solo los ven los roles con `canViewPurchaseFinancials` (admin, consulta); a los demás el servidor los envía en `null`.

## Reportes

En `/api/reports/summary` el autoconsumo vigente del periodo se **reclasifica** (`reclassifyInternalExpenses`):

- se resta de «Compras de material» (el material ya se contó como compra cuando entró),
- se suma a «Gastos operativos» como la categoría «Gastos internos (autoconsumo)».

La utilidad neta y el flujo de efectivo no cambian. Si en un periodo se consume más material del que se compró (se usó inventario comprado antes), «Compras de material» queda negativo: es el neto, no se recorta a cero para no alterar la utilidad. Los porcentajes de «Proveedores de material» usan el total pagado, sin reclasificar. En «Ver egresos a detalle» el autoconsumo aparece con el filtro *Autoconsumo* y su importe se muestra aparte del total en efectivo.

## CVR

CVR no lee `internal_expenses` ni `internal_expense_items`; el contrato `tests/contracts/cvr-carolina.json` no cambia. El consolidado de CVR sigue tomando las compras de material desde `expenses`, sin la reclasificación.

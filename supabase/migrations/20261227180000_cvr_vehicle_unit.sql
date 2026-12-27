-- CVR-22.1 · Pedidos internos de Carrocería: la copia del trabajo del taller guarda la Unidad del vehículo
-- (`vehicles.unitAlias` en CVR) en lugar de las placas.
-- Solo agrega una columna que admite NULL. "cvr_vehicle_plate" se conserva con sus valores históricos;
-- los pedidos nuevos ya no la escriben. Los vínculos existentes quedan sin Unidad hasta rellenarlos
-- (scripts/backfill-cvr-service-order-snapshot.mjs) o volver a vincularlos.
-- CVRTRANSPORT no lee estas columnas (contrato tests/contracts/cvr-carolina.json sin cambios).
--
-- Rollback (después de revertir el código que la lee; se pierde la copia de Unidad, que sigue en CVR):
--   ALTER TABLE "sales_orders" DROP CONSTRAINT IF EXISTS "sales_orders_cvr_snapshot_check";
--   ALTER TABLE "sales_orders" DROP COLUMN IF EXISTS "cvr_vehicle_unit";
--   ALTER TABLE "sales_orders"
--     ADD CONSTRAINT "sales_orders_cvr_snapshot_check"
--     CHECK (
--       "cvr_service_order_id" IS NOT NULL
--       OR ("cvr_vehicle" IS NULL AND "cvr_vehicle_plate" IS NULL AND "cvr_customer_name" IS NULL)
--     );

ALTER TABLE "sales_orders" ADD COLUMN "cvr_vehicle_unit" VARCHAR(60);

-- Sin orden vinculada no hay copia, tampoco de Unidad.
ALTER TABLE "sales_orders"
  DROP CONSTRAINT "sales_orders_cvr_snapshot_check",
  ADD CONSTRAINT "sales_orders_cvr_snapshot_check"
  CHECK (
    "cvr_service_order_id" IS NOT NULL
    OR (
      "cvr_vehicle" IS NULL AND "cvr_vehicle_plate" IS NULL
      AND "cvr_vehicle_unit" IS NULL AND "cvr_customer_name" IS NULL
    )
  );

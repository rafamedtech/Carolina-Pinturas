-- Pedidos internos de Carrocería · copia del trabajo del taller (vehículo, placas y cliente de la OT de CVR).
-- Se guarda al vincular la orden para que la lista «Internos» no dependa de CVR.
-- Solo agrega columnas que admiten NULL; los vínculos existentes quedan sin copia hasta rellenarlos
-- (scripts/backfill-cvr-service-order-snapshot.mjs) o volver a vincularlos.
-- CVRTRANSPORT no lee estas columnas (contrato tests/contracts/cvr-carolina.json sin cambios).
--
-- Rollback (después de revertir el código que las lee):
--   ALTER TABLE "sales_orders" DROP CONSTRAINT IF EXISTS "sales_orders_cvr_snapshot_check";
--   ALTER TABLE "sales_orders"
--     DROP COLUMN IF EXISTS "cvr_vehicle",
--     DROP COLUMN IF EXISTS "cvr_vehicle_plate",
--     DROP COLUMN IF EXISTS "cvr_customer_name";
--   Los pedidos de Carrocería que esta migración pasó a "requires_invoice = false" no se restauran
--   (la factura de Carrocería nunca fue válida); su lista queda en el aviso NOTICE del despliegue.

ALTER TABLE "sales_orders"
  ADD COLUMN "cvr_vehicle" VARCHAR(160),
  ADD COLUMN "cvr_vehicle_plate" VARCHAR(32),
  ADD COLUMN "cvr_customer_name" VARCHAR(200);

-- Sin orden vinculada no hay copia.
ALTER TABLE "sales_orders"
  ADD CONSTRAINT "sales_orders_cvr_snapshot_check"
  CHECK (
    "cvr_service_order_id" IS NOT NULL
    OR ("cvr_vehicle" IS NULL AND "cvr_vehicle_plate" IS NULL AND "cvr_customer_name" IS NULL)
  );

-- Los pedidos internos de Carrocería no se facturan: se desmarcan los que quedaron con
-- "requires_invoice" y no tienen ningún intento de factura en Siigo (con factura o intento se dejan igual).
DO $$
DECLARE
  affected TEXT;
BEGIN
  WITH updated AS (
    UPDATE "sales_orders" AS o
    SET "requires_invoice" = false
    FROM "siigo_customers" AS c
    WHERE c."id" = o."customer_id"
      AND c."cvr_workshop_slug" = 'carroceria'
      AND o."requires_invoice" = true
      AND NOT EXISTS (SELECT 1 FROM "sales_order_siigo_invoices" AS i WHERE i."order_id" = o."id")
    RETURNING o."folio"
  )
  SELECT string_agg("folio"::TEXT, ', ' ORDER BY "folio") INTO affected FROM updated;
  RAISE NOTICE 'Pedidos de Carrocería sin "requiere factura": %', COALESCE(affected, 'ninguno');
END $$;

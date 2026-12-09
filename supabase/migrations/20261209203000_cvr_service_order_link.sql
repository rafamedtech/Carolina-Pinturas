-- CVR-21 · Vínculo entre pedidos internos de Carrocería y órdenes de trabajo de CVR.
-- Solo agrega columnas que admiten NULL; no modifica pedidos existentes ni infiere vínculos históricos.
-- CVRTRANSPORT no lee estas columnas (contrato tests/contracts/cvr-carolina.json sin cambios).
--
-- Rollback (después de revertir el código que las lee):
--   DROP INDEX IF EXISTS "siigo_customers_cvr_workshop_slug_key";
--   ALTER TABLE "siigo_customers" DROP CONSTRAINT IF EXISTS "siigo_customers_cvr_workshop_slug_check";
--   ALTER TABLE "siigo_customers" DROP COLUMN IF EXISTS "cvr_workshop_slug";
--   DROP INDEX IF EXISTS "sales_orders_cvr_service_order_id_idx";
--   ALTER TABLE "sales_orders" DROP CONSTRAINT IF EXISTS "sales_orders_cvr_service_order_check";
--   ALTER TABLE "sales_orders"
--     DROP COLUMN IF EXISTS "cvr_service_order_id",
--     DROP COLUMN IF EXISTS "cvr_service_order_folio",
--     DROP COLUMN IF EXISTS "cvr_linked_at",
--     DROP COLUMN IF EXISTS "cvr_linked_by_email";

-- Cliente de pedidos internos que representa a un taller de CVR. Hoy solo Carrocería.
ALTER TABLE "siigo_customers" ADD COLUMN "cvr_workshop_slug" VARCHAR(32);
ALTER TABLE "siigo_customers"
  ADD CONSTRAINT "siigo_customers_cvr_workshop_slug_check"
  CHECK ("cvr_workshop_slug" IS NULL OR "cvr_workshop_slug" = 'carroceria');
-- Un solo cliente por taller (los NULL no chocan entre sí).
CREATE UNIQUE INDEX "siigo_customers_cvr_workshop_slug_key" ON "siigo_customers" ("cvr_workshop_slug");

-- Orden de CVR a la que corresponde el surtido. El id es el vínculo; el folio es copia para mostrar.
ALTER TABLE "sales_orders"
  ADD COLUMN "cvr_service_order_id" UUID,
  ADD COLUMN "cvr_service_order_folio" VARCHAR(64),
  ADD COLUMN "cvr_linked_at" TIMESTAMPTZ(6),
  ADD COLUMN "cvr_linked_by_email" TEXT;
ALTER TABLE "sales_orders"
  ADD CONSTRAINT "sales_orders_cvr_service_order_check"
  CHECK (
    ("cvr_service_order_id" IS NULL AND "cvr_service_order_folio" IS NULL AND "cvr_linked_at" IS NULL AND "cvr_linked_by_email" IS NULL)
    OR ("cvr_service_order_id" IS NOT NULL AND "cvr_service_order_folio" IS NOT NULL AND "cvr_linked_at" IS NOT NULL AND "cvr_linked_by_email" IS NOT NULL)
  );
CREATE INDEX "sales_orders_cvr_service_order_id_idx" ON "sales_orders" ("cvr_service_order_id");

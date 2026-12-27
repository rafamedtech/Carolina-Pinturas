-- CVR-22.1 (fase 3b) · Retiro físico de las placas en la copia del trabajo del taller. Quedan vehículo, Unidad y cliente.
-- CVRTRANSPORT no lee esta columna (contrato tests/contracts/cvr-carolina.json sin cambios).
--
-- Orden de despliegue: publicar primero el código sin esta columna y aplicar después la migración.
-- El código nuevo funciona con la columna presente; el anterior falla al leer "sales_orders" sin ella.
--
-- Respaldo: "_backup_cvr_sales_orders_22_1" guarda las placas existentes y la OT a la que pertenecían. Contiene
-- datos identificables: queda sin acceso para el navegador y se elimina a mano cuando se decida su retención
-- (DROP TABLE "_backup_cvr_sales_orders_22_1", y quitarla de `tables.external` en prisma.config.ts).
--
-- Rollback (ejecutar completo, en una transacción, antes de volver al código anterior). Solo restaura la placa si
-- el pedido sigue vinculado a la misma OT; así no viola el CHECK ni asigna la placa de otra orden:
--   BEGIN;
--   ALTER TABLE "sales_orders" ADD COLUMN "cvr_vehicle_plate" VARCHAR(32);
--   UPDATE "sales_orders" AS o SET "cvr_vehicle_plate" = b."cvr_vehicle_plate"
--     FROM "_backup_cvr_sales_orders_22_1" AS b
--     WHERE b."id" = o."id" AND b."cvr_service_order_id" = o."cvr_service_order_id";
--   ALTER TABLE "sales_orders"
--     DROP CONSTRAINT "sales_orders_cvr_snapshot_check",
--     ADD CONSTRAINT "sales_orders_cvr_snapshot_check"
--     CHECK (
--       "cvr_service_order_id" IS NOT NULL
--       OR (
--         "cvr_vehicle" IS NULL AND "cvr_vehicle_plate" IS NULL
--         AND "cvr_vehicle_unit" IS NULL AND "cvr_customer_name" IS NULL
--       )
--     );
--   DROP TABLE "_backup_cvr_sales_orders_22_1";
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228010000';
--   COMMIT;

CREATE TABLE "_backup_cvr_sales_orders_22_1" AS
SELECT "id", "cvr_service_order_id", "cvr_vehicle_plate"
FROM "sales_orders"
WHERE "cvr_vehicle_plate" IS NOT NULL;

-- Supabase da acceso a anon y authenticated en cada tabla nueva de public: el respaldo se cierra aquí.
ALTER TABLE "_backup_cvr_sales_orders_22_1" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "_backup_cvr_sales_orders_22_1" FROM anon, authenticated;

ALTER TABLE "sales_orders" DROP CONSTRAINT "sales_orders_cvr_snapshot_check";

-- Sin orden vinculada no hay copia.
ALTER TABLE "sales_orders"
  ADD CONSTRAINT "sales_orders_cvr_snapshot_check"
  CHECK (
    "cvr_service_order_id" IS NOT NULL
    OR ("cvr_vehicle" IS NULL AND "cvr_vehicle_unit" IS NULL AND "cvr_customer_name" IS NULL)
  );

ALTER TABLE "sales_orders" DROP COLUMN "cvr_vehicle_plate";

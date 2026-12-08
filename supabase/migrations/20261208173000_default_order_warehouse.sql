-- Almacén del que salen por omisión los pedidos. Solo un administrador lo cambia
-- (Configuración › Inventario) o elige otro almacén en un pedido.
-- Rollback (después de revertir el código, que ya lee la columna):
--   ALTER TABLE "inventory_settings" DROP CONSTRAINT "inventory_settings_default_order_warehouse_id_fkey";
--   ALTER TABLE "inventory_settings" DROP COLUMN "default_order_warehouse_id";
-- Los pedidos conservan su propio warehouse_id.
ALTER TABLE "inventory_settings" ADD COLUMN "default_order_warehouse_id" UUID;

ALTER TABLE "inventory_settings"
  ADD CONSTRAINT "inventory_settings_default_order_warehouse_id_fkey"
  FOREIGN KEY ("default_order_warehouse_id") REFERENCES "inventory_warehouses"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- Inicializa con el almacén activo «Mostrador» si existe.
UPDATE "inventory_settings" s
SET "default_order_warehouse_id" = w."id"
FROM (
  SELECT "id" FROM "inventory_warehouses"
  WHERE "active" AND lower(trim("name")) = 'mostrador'
  ORDER BY "code"
  LIMIT 1
) w
WHERE s."id" = 1 AND s."default_order_warehouse_id" IS NULL;

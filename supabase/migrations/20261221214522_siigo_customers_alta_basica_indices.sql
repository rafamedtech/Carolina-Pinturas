-- Alta básica de clientes · índices para la búsqueda de duplicados por nombre normalizado
-- (findBasicDuplicate) y el conteo horario por usuario (countRecentBasicCreations).
-- Solo agrega índices: sin columnas ni funciones nuevas, no cambia datos. `siigo_customers`
-- solo expone `is_internal_order_customer` a CVR, así que el contrato tests/contracts/cvr-carolina.json
-- no cambia.
--
-- La expresión del primer índice debe ser idéntica, carácter por carácter, a
-- BASIC_NAME_SQL_EXPRESSION (server/utils/siigo-customer-dedup.ts); lo verifica
-- tests/unit/siigo-customer-dedup.test.ts. Si cambia, hace falta una migración que reemplace el índice.
-- El código funciona igual sin los índices (solo más lento): no importa el orden entre migración y despliegue.
--
-- Rollback (sin efecto sobre el código; las consultas vuelven a recorrer la tabla):
--   DROP INDEX IF EXISTS siigo_customers_basic_name_idx;
--   DROP INDEX IF EXISTS siigo_customers_created_by_hour_idx;

-- CREATE INDEX espera el candado SHARE de la tabla; sin tope, las escrituras nuevas harían cola
-- detrás de una alta básica abierta (hasta 60 s). Si vence, relanza el workflow db-migrate.
SET LOCAL lock_timeout = '10s';

-- Duplicados del alta básica: mismo RFC genérico, cliente (no proveedor) sin factura, mismo nombre normalizado.
CREATE INDEX siigo_customers_basic_name_idx
  ON siigo_customers (rfc_id, (regexp_replace(btrim(regexp_replace(upper(regexp_replace(normalize(display_name, NFD), '[\u0300-\u036f]', '', 'g')), '[[:space:]]+', ' ', 'g')), ' [.]$', '')))
  WHERE is_customer = true AND requires_invoice = false;

-- Tope por hora: altas del usuario sin distinguir mayúsculas (lower(created_by_email) = lower($1)).
CREATE INDEX siigo_customers_created_by_hour_idx
  ON siigo_customers (lower(created_by_email), created_at);

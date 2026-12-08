-- Cuentas por pagar (CVR-07): un abono es un pago real al proveedor que se aplica a una o
-- varias facturas del mismo proveedor y moneda, y genera un solo gasto (un movimiento en la
-- tesorería de CVR). Facturas de apertura sin orden de compra para el saldo al 31/12/2026.
-- Estados de cuenta del proveedor para conciliar contra el PDF que envía.
--
-- La columna purchase_payments.invoice_id se conserva y se llena cuando el abono paga una
-- sola factura, para que la versión anterior siga leyendo esos abonos.
-- Despliegue: la migración corre al fusionar y el código nuevo se publica minutos después; en
-- esa ventana la versión anterior no puede registrar facturas ni abonos de compra (NOT NULL).
-- No registrar compras durante el despliegue.
-- Rollback (primero revertir el código; respaldar antes las tablas nuevas con pg_dump):
--   1. Abonos con más de una aplicación: respaldarlos, eliminar su gasto (expenses) y sus filas
--      (aplicaciones y purchase_payments) y registrarlos de nuevo uno por factura con el código
--      anterior. Lo mismo con los abonos a facturas de apertura.
--   2. Facturas de apertura (order_id nulo): respaldarlas y eliminarlas (con sus abonos del paso 1).
--   3. DROP TABLE supplier_statement_extras, supplier_statement_checks, supplier_statements,
--      purchase_payment_applications;
--   4. ALTER TABLE purchase_payments DROP COLUMN provider_id, DROP COLUMN currency_code,
--      DROP COLUMN request_id, DROP COLUMN request_hash; ALTER COLUMN invoice_id SET NOT NULL.
--   5. ALTER TABLE purchase_invoices DROP CONSTRAINT purchase_invoice_opening_order,
--      DROP CONSTRAINT purchase_invoice_opening_date, DROP COLUMN provider_id,
--      DROP COLUMN currency_code, DROP COLUMN opening; ALTER COLUMN order_id SET NOT NULL.

-- Facturas: proveedor y moneda propios; la orden es opcional solo en facturas de apertura.
ALTER TABLE "purchase_invoices"
  ADD COLUMN "provider_id" UUID,
  ADD COLUMN "currency_code" VARCHAR(3),
  ADD COLUMN "opening" BOOLEAN NOT NULL DEFAULT false;

UPDATE "purchase_invoices" i
SET "provider_id" = o."provider_id", "currency_code" = o."currency_code"
FROM "purchase_orders" o
WHERE o."id" = i."order_id";

ALTER TABLE "purchase_invoices"
  ALTER COLUMN "provider_id" SET NOT NULL,
  ALTER COLUMN "currency_code" SET NOT NULL,
  ALTER COLUMN "order_id" DROP NOT NULL,
  ADD CONSTRAINT "purchase_invoices_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "siigo_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_invoice_currency" CHECK ("currency_code" IN ('MXN', 'USD')),
  ADD CONSTRAINT "purchase_invoice_opening_order" CHECK ("opening" = ("order_id" IS NULL)),
  -- Saldo inicial: solo facturas abiertas antes del arranque del 01/01/2027.
  ADD CONSTRAINT "purchase_invoice_opening_date" CHECK (NOT "opening" OR "date" < DATE '2027-01-01');

CREATE INDEX "purchase_invoices_provider_id_currency_code_idx" ON "purchase_invoices"("provider_id", "currency_code");

-- Abonos: proveedor, moneda e idempotencia propios; la factura pasa a las aplicaciones.
ALTER TABLE "purchase_payments"
  ADD COLUMN "provider_id" UUID,
  ADD COLUMN "currency_code" VARCHAR(3),
  ADD COLUMN "request_id" UUID,
  ADD COLUMN "request_hash" TEXT;

UPDATE "purchase_payments" p
SET "provider_id" = i."provider_id", "currency_code" = i."currency_code"
FROM "purchase_invoices" i
WHERE i."id" = p."invoice_id";

ALTER TABLE "purchase_payments"
  ALTER COLUMN "provider_id" SET NOT NULL,
  ALTER COLUMN "currency_code" SET NOT NULL,
  ALTER COLUMN "invoice_id" DROP NOT NULL,
  ADD CONSTRAINT "purchase_payments_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "siigo_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_payment_currency" CHECK ("currency_code" IN ('MXN', 'USD'));

CREATE UNIQUE INDEX "purchase_payments_request_id_key" ON "purchase_payments"("request_id");
CREATE INDEX "purchase_payments_provider_id_currency_code_idx" ON "purchase_payments"("provider_id", "currency_code");

CREATE TABLE "purchase_payment_applications" (
  "payment_id" UUID NOT NULL,
  "invoice_id" UUID NOT NULL,
  "amount" DECIMAL(20,2) NOT NULL,
  -- Copia de purchase_payments.voided_at: el saldo de la factura ignora aplicaciones anuladas.
  "voided_at" TIMESTAMPTZ(6),
  CONSTRAINT "purchase_payment_applications_pkey" PRIMARY KEY ("payment_id", "invoice_id"),
  CONSTRAINT "purchase_payment_application_positive" CHECK ("amount" > 0)
);
CREATE INDEX "purchase_payment_applications_invoice_id_idx" ON "purchase_payment_applications"("invoice_id");
ALTER TABLE "purchase_payment_applications"
  ADD CONSTRAINT "purchase_payment_applications_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "purchase_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "purchase_payment_applications_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "purchase_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Cada abono existente se aplica completo a su factura: los saldos no cambian.
INSERT INTO "purchase_payment_applications" ("payment_id", "invoice_id", "amount", "voided_at")
SELECT "id", "invoice_id", "amount", "voided_at" FROM "purchase_payments";

-- Estados de cuenta del proveedor (llegan en PDF): corte con el saldo que reporta el proveedor.
CREATE TABLE "supplier_statements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider_id" UUID NOT NULL,
  "currency_code" VARCHAR(3) NOT NULL,
  "statement_date" DATE NOT NULL,
  "provider_balance" DECIMAL(20,2) NOT NULL,
  "reference" VARCHAR(120),
  "notes" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "voided_at" TIMESTAMPTZ(6),
  "void_reason" TEXT,
  CONSTRAINT "supplier_statements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_statement_currency" CHECK ("currency_code" IN ('MXN', 'USD'))
);
CREATE INDEX "supplier_statements_provider_id_statement_date_idx" ON "supplier_statements"("provider_id", "statement_date");
ALTER TABLE "supplier_statements"
  ADD CONSTRAINT "supplier_statements_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "siigo_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Marca de cada factura o abono del sistema contra el estado de cuenta.
CREATE TABLE "supplier_statement_checks" (
  "statement_id" UUID NOT NULL,
  "entity_type" VARCHAR(16) NOT NULL,
  "entity_id" UUID NOT NULL,
  "status" VARCHAR(16) NOT NULL,
  -- Importe que muestra el estado de cuenta cuando difiere del registrado.
  "statement_amount" DECIMAL(20,2),
  "note" TEXT,
  "created_by" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "supplier_statement_checks_pkey" PRIMARY KEY ("statement_id", "entity_type", "entity_id"),
  CONSTRAINT "supplier_statement_check_entity" CHECK ("entity_type" IN ('invoice', 'payment')),
  CONSTRAINT "supplier_statement_check_status" CHECK ("status" IN ('match', 'difference'))
);
ALTER TABLE "supplier_statement_checks"
  ADD CONSTRAINT "supplier_statement_checks_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "supplier_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Partidas que solo aparecen en el estado de cuenta. Importe positivo = cargo; negativo = abono.
CREATE TABLE "supplier_statement_extras" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "statement_id" UUID NOT NULL,
  "date" DATE NOT NULL,
  "reference" VARCHAR(120),
  "description" VARCHAR(250) NOT NULL,
  "amount" DECIMAL(20,2) NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "voided_at" TIMESTAMPTZ(6),
  CONSTRAINT "supplier_statement_extras_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_statement_extra_nonzero" CHECK ("amount" <> 0)
);
CREATE INDEX "supplier_statement_extras_statement_id_idx" ON "supplier_statement_extras"("statement_id");
ALTER TABLE "supplier_statement_extras"
  ADD CONSTRAINT "supplier_statement_extras_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "supplier_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_payment_applications','supplier_statements','supplier_statement_checks','supplier_statement_extras'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
  END LOOP;
END $$;

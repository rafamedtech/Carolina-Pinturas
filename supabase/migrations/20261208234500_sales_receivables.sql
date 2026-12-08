-- Crédito y cobranza de pedidos (CVR-08.1). Solo esquema: el código que lo usa llega después.
--
-- sales_order_credits: términos del crédito de un pedido (quién autorizó, quién sigue el cobro,
-- emisión y vencimiento). Uno por pedido.
-- sales_order_receipts: un cobro real del cliente. Se aplica a uno o varios pedidos del mismo
-- cliente y moneda; cada aplicación es una fila de sales_order_payments con receipt_id. CVR lo
-- lee como un solo movimiento de tesorería.
-- sales_order_payments: receipt_id y anulación con motivo (voided_at, voided_by_email,
-- void_reason). Un pago anulado conserva su historia y deja de contar en saldos.
--
-- CVRTRANSPORT lee sales_order_payments.receipt_id, sales_order_payments.voided_at y
-- sales_order_receipts (contrato tests/contracts/cvr-carolina.json). Migración aditiva: el código
-- actual ignora las columnas nuevas y no hay pagos anulados hasta que se publique la cobranza.
--
-- Rollback (primero revertir el código de cobranza y respaldar con pg_dump las tablas nuevas):
--   1. Pagos anulados (voided_at no nulo): respaldarlos y eliminarlos con bitácora. El código
--      anterior y el CVR anterior los sumarían.
--   2. Cobros multi-pedido: sus aplicaciones quedan como pagos sueltos al quitar receipt_id.
--   3. ALTER TABLE sales_order_payments DROP CONSTRAINT sales_order_payment_void,
--      DROP COLUMN receipt_id, DROP COLUMN voided_at, DROP COLUMN voided_by_email,
--      DROP COLUMN void_reason;
--   4. DROP TABLE sales_order_receipts, sales_order_credits;

CREATE TABLE "sales_order_credits" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL,
  "authorized_by_id" UUID NOT NULL,
  "collector_id" UUID NOT NULL,
  "issue_date" DATE NOT NULL,
  "due_date" DATE NOT NULL,
  "notes" TEXT,
  "created_by_email" TEXT NOT NULL,
  "created_by_role" VARCHAR(32) NOT NULL,
  "updated_by_email" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_order_credits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_order_credit_due_date" CHECK ("due_date" >= "issue_date")
);
CREATE UNIQUE INDEX "sales_order_credits_order_id_key" ON "sales_order_credits"("order_id");
CREATE INDEX "sales_order_credits_collector_id_idx" ON "sales_order_credits"("collector_id");
CREATE INDEX "sales_order_credits_due_date_idx" ON "sales_order_credits"("due_date");
ALTER TABLE "sales_order_credits"
  ADD CONSTRAINT "sales_order_credits_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "sales_order_credits_authorized_by_id_fkey" FOREIGN KEY ("authorized_by_id") REFERENCES "app_users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "sales_order_credits_collector_id_fkey" FOREIGN KEY ("collector_id") REFERENCES "app_users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "sales_order_receipts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "request_id" UUID NOT NULL,
  "request_hash" TEXT NOT NULL,
  "customer_id" UUID NOT NULL,
  "customer_name_snapshot" TEXT NOT NULL,
  "currency_code" VARCHAR(3) NOT NULL,
  "date" DATE NOT NULL,
  "amount" DECIMAL(20,2) NOT NULL,
  "payment_method" VARCHAR(32) NOT NULL,
  "reference" TEXT,
  "observations" TEXT,
  "created_by_name" TEXT NOT NULL,
  "created_by_email" TEXT NOT NULL,
  "created_by_role" VARCHAR(32) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "voided_at" TIMESTAMPTZ(6),
  "voided_by_email" TEXT,
  "void_reason" TEXT,
  CONSTRAINT "sales_order_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_order_receipt_currency" CHECK ("currency_code" IN ('MXN', 'USD')),
  CONSTRAINT "sales_order_receipt_positive" CHECK ("amount" > 0),
  CONSTRAINT "sales_order_receipt_void" CHECK (
    ("voided_at" IS NULL AND "voided_by_email" IS NULL AND "void_reason" IS NULL)
    OR ("voided_at" IS NOT NULL AND "voided_by_email" IS NOT NULL AND length(btrim("void_reason")) > 0)
  )
);
CREATE UNIQUE INDEX "sales_order_receipts_request_id_key" ON "sales_order_receipts"("request_id");
CREATE INDEX "sales_order_receipts_customer_id_date_idx" ON "sales_order_receipts"("customer_id", "date");
ALTER TABLE "sales_order_receipts"
  ADD CONSTRAINT "sales_order_receipts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "siigo_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sales_order_payments"
  ADD COLUMN "receipt_id" UUID,
  ADD COLUMN "voided_at" TIMESTAMPTZ(6),
  ADD COLUMN "voided_by_email" TEXT,
  ADD COLUMN "void_reason" TEXT,
  ADD CONSTRAINT "sales_order_payments_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "sales_order_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "sales_order_payment_void" CHECK (
    ("voided_at" IS NULL AND "voided_by_email" IS NULL AND "void_reason" IS NULL)
    OR ("voided_at" IS NOT NULL AND "voided_by_email" IS NOT NULL AND length(btrim("void_reason")) > 0)
  );
CREATE INDEX "sales_order_payments_receipt_id_idx" ON "sales_order_payments"("receipt_id");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_order_credits','sales_order_receipts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
  END LOOP;
END $$;

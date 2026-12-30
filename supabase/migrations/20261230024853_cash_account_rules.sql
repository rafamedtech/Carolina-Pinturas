-- Reglas de cuenta por método de pago (Configuración › Cuentas): a qué cuenta de Tesorería de
-- CVRTRANSPORT van los cobros (IN) y los gastos (OUT) según su método y moneda.
--
-- Solo son una sugerencia: guardar una regla no mueve dinero ni asigna registros. CVR lee esta tabla
-- (solo SELECT, contrato tests/contracts/cvr-carolina.json) para proponer la cuenta de cada pendiente;
-- una persona confirma la asignación en CVR. La cuenta vive en la base de CVR: no hay llave foránea y
-- `cvr_account_name` es la copia del nombre al guardar, para mostrarlo si CVR no responde.
--
-- Solo agrega una tabla; no cambia datos ni columnas existentes.
--
-- Rollback (después de revertir el código de Pinturas que la usa; CVR sigue funcionando sin
-- sugerencias si la tabla no existe). Se pierden las reglas guardadas, ningún movimiento:
--   DROP TABLE IF EXISTS public.cash_account_rules;

CREATE TABLE public.cash_account_rules (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  direction VARCHAR(3) NOT NULL,
  payment_method VARCHAR(32) NOT NULL,
  currency_code VARCHAR(3) NOT NULL,
  cvr_account_id UUID NOT NULL,
  cvr_account_name VARCHAR(120) NOT NULL,
  updated_by_name TEXT NOT NULL,
  updated_by_email TEXT NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT cash_account_rules_pkey PRIMARY KEY (id),
  CONSTRAINT cash_account_rules_direction CHECK (direction IN ('IN', 'OUT')),
  CONSTRAINT cash_account_rules_currency CHECK (currency_code IN ('MXN', 'USD'))
);

-- Una sola cuenta por dirección, método y moneda.
CREATE UNIQUE INDEX cash_account_rules_direction_payment_method_currency_code_key
  ON public.cash_account_rules (direction, payment_method, currency_code);

ALTER TABLE public.cash_account_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cash_account_rules FROM anon, authenticated;
-- CVR lee con la clave secreta; no se depende de los permisos por omisión del proyecto.
GRANT SELECT ON public.cash_account_rules TO service_role;

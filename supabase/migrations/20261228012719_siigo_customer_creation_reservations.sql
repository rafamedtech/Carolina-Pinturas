-- Alta básica de clientes (sin factura) · reservas (outbox) para llamar a Siigo fuera de una transacción.
--
-- Flujo (server/utils/siigo-customer-sync.ts, siigo-customer-reservations.ts):
--   1. Transacción corta: se inserta la reserva `pending` y se buscan duplicados.
--   2. POST a Siigo sin transacción ni conexión retenida.
--   3. `posted` con el ID de Siigo; después, en otra transacción corta, cliente local + `confirmed`.
-- Estados: pending (reservada; el POST puede estar en curso) · posted (Siigo creó el cliente, falta
-- guardarlo aquí) · confirmed (guardado) · released (no se creó nada en Siigo) · failed (Siigo no confirmó
-- el resultado o la reserva venció sin respuesta: hay que verificar en Siigo).
--
-- Los índices únicos parciales sustituyen a los candados pg_try_advisory_xact_lock y al semáforo por
-- instancia: valen para todas las instancias de Vercel.
--   * open_name: una sola alta abierta por nombre normalizado. Cierra la carrera multi-instancia. Incluye
--     `posted` (no solo `pending`) porque hasta `confirmed` el cliente no existe en siigo_customers y la
--     búsqueda de duplicados todavía no lo ve.
--   * open_user: una sola alta en curso por usuario, para que el tope por hora se cuente sin carreras.
--     No incluye `posted`: una conciliación pendiente no debe impedir que el usuario cree otros clientes.
-- El índice regular user_hour acelera el tope por hora: `countRecentBasicCreations` suma a las altas
-- guardadas las reservas en vuelo (`pending`/`posted`) del usuario en la ventana, y sin índice esa
-- consulta recorrería la tabla entera.
--
-- Solo agrega una tabla: no cambia siigo_customers ni el contrato tests/contracts/cvr-carolina.json.
--
-- Rollback (sin efecto sobre siigo_customers). El código anterior funciona sin la tabla, así que se puede
-- revertir el código antes o después; el código nuevo SÍ la necesita, por lo que el DROP va después del
-- revert. Antes del DROP, revisa las reservas `posted`: son clientes de Siigo sin guardar aquí
-- (se traen con Actualizar).
--   DROP INDEX IF EXISTS siigo_customer_reservations_open_name;
--   DROP INDEX IF EXISTS siigo_customer_reservations_open_user;
--   DROP INDEX IF EXISTS siigo_customer_reservations_user_hour_idx;
--   DROP TABLE IF EXISTS siigo_customer_creation_reservations;

CREATE TABLE public.siigo_customer_creation_reservations (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  -- basicCustomerDedupName (TypeScript), misma semántica que BASIC_NAME_SQL_EXPRESSION.
  name_key TEXT NOT NULL,
  -- lower(correo) del usuario que inició el alta.
  user_email TEXT NOT NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'pending',
  siigo_customer_id TEXT,
  -- Datos capturados, sin domicilio (el domicilio no se guarda en PostgreSQL).
  input JSONB NOT NULL,
  expires_at TIMESTAMPTZ(6) NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT siigo_customer_creation_reservations_pkey PRIMARY KEY (id),
  CONSTRAINT siigo_customer_reservation_state
    CHECK (state IN ('pending', 'posted', 'confirmed', 'failed', 'released')),
  -- Sin el ID no se podría conciliar y el nombre quedaría bloqueado.
  CONSTRAINT siigo_customer_reservation_posted_id
    CHECK (state <> 'posted' OR siigo_customer_id IS NOT NULL)
);

CREATE UNIQUE INDEX siigo_customer_reservations_open_name
  ON public.siigo_customer_creation_reservations (name_key)
  WHERE state IN ('pending', 'posted');

CREATE UNIQUE INDEX siigo_customer_reservations_open_user
  ON public.siigo_customer_creation_reservations (user_email)
  WHERE state = 'pending';

CREATE INDEX siigo_customer_reservations_user_hour_idx
  ON public.siigo_customer_creation_reservations (user_email, created_at);

ALTER TABLE public.siigo_customer_creation_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.siigo_customer_creation_reservations FROM anon, authenticated;

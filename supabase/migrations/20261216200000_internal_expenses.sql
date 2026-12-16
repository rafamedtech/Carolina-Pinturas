-- Gastos internos (autoconsumo): material que la tienda toma de su propio inventario
-- (tape, thinner, transparente…). Cada registro descuenta existencias con un movimiento
-- `consumo_interno` y conserva el costo unitario del momento. Anular crea la reversa del
-- movimiento; nunca se borra. CVRTRANSPORT no lee estas tablas
-- (contrato tests/contracts/cvr-carolina.json sin cambios).
--
-- Rollback (después de revertir el código que las escribe y las lee, y de anular los
-- registros vigentes para devolver la existencia):
--   DROP TABLE public.internal_expense_items;
--   DROP TABLE public.internal_expenses;
--   DROP FUNCTION private.internal_expenses_guard(), private.internal_expense_items_immutable();
--   ALTER TABLE public.inventory_movements DROP CONSTRAINT inventory_movement_type;
--   ALTER TABLE public.inventory_movements ADD CONSTRAINT inventory_movement_type CHECK(type IN ('inicial','entrada','salida','traspaso','devolucion_cliente','devolucion_proveedor','ajuste','surtido','recepcion','reversion'));
--   (solo si no quedan movimientos `consumo_interno`)

ALTER TABLE public.inventory_movements DROP CONSTRAINT inventory_movement_type;
ALTER TABLE public.inventory_movements ADD CONSTRAINT inventory_movement_type CHECK(type IN ('inicial','entrada','salida','traspaso','devolucion_cliente','devolucion_proveedor','ajuste','surtido','recepcion','reversion','consumo_interno'));

CREATE TABLE public.internal_expenses (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  folio SERIAL NOT NULL,
  expense_date DATE NOT NULL,
  warehouse_id UUID NOT NULL,
  reason VARCHAR(250) NOT NULL,
  notes TEXT,
  total_cost DECIMAL(20, 2) NOT NULL,
  inventory_movement_id UUID NOT NULL,
  reversal_movement_id UUID,
  voided_at TIMESTAMPTZ(6),
  void_reason TEXT,
  voided_by_name TEXT,
  voided_by_email TEXT,
  created_by_user_id UUID,
  created_by_name TEXT NOT NULL,
  created_by_email TEXT NOT NULL,
  created_by_role VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT internal_expenses_pkey PRIMARY KEY (id),
  CONSTRAINT internal_expenses_total_cost CHECK (total_cost >= 0),
  CONSTRAINT internal_expenses_void_state CHECK (
    (voided_at IS NULL AND reversal_movement_id IS NULL AND void_reason IS NULL)
    OR (voided_at IS NOT NULL AND reversal_movement_id IS NOT NULL AND void_reason IS NOT NULL)
  ),
  CONSTRAINT internal_expenses_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES public.inventory_warehouses(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT internal_expenses_inventory_movement_id_fkey FOREIGN KEY (inventory_movement_id) REFERENCES public.inventory_movements(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT internal_expenses_reversal_movement_id_fkey FOREIGN KEY (reversal_movement_id) REFERENCES public.inventory_movements(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT internal_expenses_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.app_users(user_id) ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX internal_expenses_folio_key ON public.internal_expenses(folio);
CREATE UNIQUE INDEX internal_expenses_inventory_movement_id_key ON public.internal_expenses(inventory_movement_id);
CREATE UNIQUE INDEX internal_expenses_reversal_movement_id_key ON public.internal_expenses(reversal_movement_id);
CREATE INDEX internal_expenses_expense_date_created_at_idx ON public.internal_expenses(expense_date, created_at);
CREATE INDEX internal_expenses_warehouse_id_idx ON public.internal_expenses(warehouse_id);
CREATE INDEX internal_expenses_created_by_user_id_idx ON public.internal_expenses(created_by_user_id);

CREATE TABLE public.internal_expense_items (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  expense_id UUID NOT NULL,
  position INTEGER NOT NULL,
  product_id UUID NOT NULL,
  product_code TEXT NOT NULL,
  product_name TEXT NOT NULL,
  unit_name TEXT,
  quantity DECIMAL(20, 6) NOT NULL,
  unit_cost DECIMAL(20, 6) NOT NULL,
  total DECIMAL(20, 2) NOT NULL,
  CONSTRAINT internal_expense_items_pkey PRIMARY KEY (id),
  CONSTRAINT internal_expense_items_values CHECK (quantity > 0 AND unit_cost >= 0 AND total >= 0),
  CONSTRAINT internal_expense_items_expense_id_fkey FOREIGN KEY (expense_id) REFERENCES public.internal_expenses(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT internal_expense_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.siigo_products(id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX internal_expense_items_expense_id_position_key ON public.internal_expense_items(expense_id, position);
CREATE UNIQUE INDEX internal_expense_items_expense_id_product_id_key ON public.internal_expense_items(expense_id, product_id);
CREATE INDEX internal_expense_items_product_id_idx ON public.internal_expense_items(product_id);

-- Solo se permite registrar la anulación una vez; las partidas y los importes no cambian.
CREATE SCHEMA IF NOT EXISTS private;
CREATE FUNCTION private.internal_expenses_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Anulación: una sola vez y sin tocar los datos del registro.
    IF OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL THEN
      IF (to_jsonb(NEW) - ARRAY['voided_at', 'void_reason', 'voided_by_name', 'voided_by_email', 'reversal_movement_id', 'updated_at'])
        = (to_jsonb(OLD) - ARRAY['voided_at', 'void_reason', 'voided_by_name', 'voided_by_email', 'reversal_movement_id', 'updated_at']) THEN
        RETURN NEW;
      END IF;
    END IF;
    -- ON DELETE SET NULL del usuario que lo registró.
    IF OLD.created_by_user_id IS NOT NULL AND NEW.created_by_user_id IS NULL THEN
      IF (to_jsonb(NEW) - ARRAY['created_by_user_id', 'updated_at']) = (to_jsonb(OLD) - ARRAY['created_by_user_id', 'updated_at']) THEN
        RETURN NEW;
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'Los gastos internos son inmutables; anúlalos para revertirlos';
END $$;
CREATE FUNCTION private.internal_expense_items_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN RAISE EXCEPTION 'Las partidas de un gasto interno son inmutables'; END $$;
CREATE TRIGGER internal_expenses_guard BEFORE UPDATE OR DELETE ON public.internal_expenses FOR EACH ROW EXECUTE FUNCTION private.internal_expenses_guard();
CREATE TRIGGER internal_expense_items_immutable BEFORE UPDATE OR DELETE ON public.internal_expense_items FOR EACH ROW EXECUTE FUNCTION private.internal_expense_items_immutable();

ALTER TABLE public.internal_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.internal_expense_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.internal_expenses, public.internal_expense_items FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.internal_expenses_folio_seq FROM anon, authenticated;
REVOKE ALL ON FUNCTION private.internal_expenses_guard(), private.internal_expense_items_immutable() FROM PUBLIC;

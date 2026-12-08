-- Alinea expenses_product_id_fkey con prisma/schema.prisma (onUpdate por defecto = CASCADE)
-- y con la convención de las demás FK del repo. 20261020160134 la creó sin ON UPDATE.
ALTER TABLE public.expenses
  DROP CONSTRAINT "expenses_product_id_fkey",
  ADD CONSTRAINT "expenses_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES public.siigo_products("id") ON DELETE RESTRICT ON UPDATE CASCADE;

import { Prisma, type PrismaClient } from '../../generated/prisma/client'
import type { SiigoProduct } from '~/types/siigo'

/** Saves catalog metadata already fetched by the existing product flow.
 * No remote calls, inventory quantities or tracking settings are changed.
 */
export async function persistProductCatalog(db: PrismaClient, products: SiigoProduct[]) {
  const rows = [...new Map(products.map(product => [product.id, product])).values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(product => ({
      id: product.id, code: product.code, name: product.name, type: product.type ?? null,
      active: product.active ?? null,
      account_group_id: product.account_group?.id ?? null, account_group_name: product.account_group?.name || null,
      unit_code: typeof product.unit === 'string' ? product.unit : product.unit?.code ?? null,
      unit_name: typeof product.unit === 'object' ? product.unit.name ?? null : null,
      reference: product.reference ?? null, barcode: product.additional_fields?.barcode ?? null,
      raw_payload: product
    }))
  // Keep requests bounded while avoiding one nested Prisma write per product.
  for (let offset = 0; offset < rows.length; offset += 500) {
    const payload = JSON.stringify(rows.slice(offset, offset + 500))
    await db.$executeRaw(Prisma.sql`
      INSERT INTO public.siigo_products (id, code, name, type, active, account_group_id, account_group_name, unit_code, unit_name, reference, barcode, raw_payload, synced_at, updated_at)
      SELECT id, code, name, type, active, account_group_id, account_group_name, unit_code, unit_name, reference, barcode, raw_payload, now(), now()
      FROM jsonb_to_recordset(${payload}::jsonb) AS p(
        id uuid, code varchar(100), name text, type varchar(64), active boolean,
        account_group_id integer, account_group_name text,
        unit_code varchar(32), unit_name text, reference text, barcode text, raw_payload jsonb
      )
      ON CONFLICT (id) DO UPDATE SET
        code = EXCLUDED.code, name = EXCLUDED.name, type = EXCLUDED.type, active = EXCLUDED.active,
        account_group_id = COALESCE(EXCLUDED.account_group_id, siigo_products.account_group_id),
        account_group_name = COALESCE(EXCLUDED.account_group_name, siigo_products.account_group_name),
        unit_code = COALESCE(EXCLUDED.unit_code, siigo_products.unit_code), unit_name = COALESCE(EXCLUDED.unit_name, siigo_products.unit_name),
        reference = EXCLUDED.reference, barcode = EXCLUDED.barcode,
        raw_payload = EXCLUDED.raw_payload, synced_at = EXCLUDED.synced_at, updated_at = EXCLUDED.updated_at
    `)
  }
}

/** Completa la línea de producto desde el catálogo local ya guardado.
 * Los reportes de Pinturas y CVR leen `account_group_name`, y las sincronizaciones
 * anteriores no lo escribían. Es una sola consulta que no toca filas al día ni
 * `updated_at`, para no invalidar la caché del catálogo en cada pedido o compra.
 */
export async function fillProductAccountGroups(db: PrismaClient, productIds: string[]) {
  const ids = [...new Set(productIds)]
  if (!ids.length) return
  await db.$executeRaw(Prisma.sql`
    UPDATE public.siigo_products SET
      account_group_id = CASE WHEN jsonb_typeof(raw_payload #> '{account_group,id}') = 'number'
        THEN (raw_payload #>> '{account_group,id}')::integer ELSE account_group_id END,
      account_group_name = raw_payload #>> '{account_group,name}'
    WHERE id = ANY(${ids}::uuid[])
      AND NULLIF(raw_payload #>> '{account_group,name}', '') IS NOT NULL
      AND account_group_name IS DISTINCT FROM raw_payload #>> '{account_group,name}'
  `)
}

#!/usr/bin/env node
/**
 * Rellena la copia del trabajo del taller (Unidad, vehículo y cliente) en pedidos ya vinculados a
 * una orden de trabajo de CVR. Requiere la migración 20261227180000_cvr_vehicle_unit.
 *
 * Solo lee CVR (`GET /api/integrations/carolina/service-orders/[id]`) y solo toca pedidos sin Unidad:
 * - sin copia: escribe `cvr_vehicle_unit`, `cvr_vehicle` y `cvr_customer_name`;
 * - con copia anterior a la Unidad (CVR-22.1): escribe solo `cvr_vehicle_unit`, si CVR la tiene.
 * La Unidad viene siempre de CVR, nunca de las placas. No lee ni cambia `cvr_vehicle_plate`, y tampoco
 * cambia versión, folio, vínculo ni `updated_at`. Se puede volver a correr: omite lo ya copiado.
 * La salida no muestra datos personales (solo folio del pedido y de la OT).
 *
 * Uso:
 *   DATABASE_URL=… NUXT_CVR_INTEGRATION_URL=… NUXT_CVR_INTEGRATION_TOKEN=… \
 *     node scripts/backfill-cvr-service-order-snapshot.mjs                        # simulación
 *   … node scripts/backfill-cvr-service-order-snapshot.mjs --apply --confirm-host=<host de la base>
 */
import pg from 'pg'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const confirmHost = args.find(arg => arg.startsWith('--confirm-host='))?.slice('--confirm-host='.length)
const databaseUrl = process.env.DIRECT_URL || process.env.DATABASE_URL
const cvrUrl = String(process.env.NUXT_CVR_INTEGRATION_URL ?? '').trim().replace(/\/+$/, '')
const cvrToken = String(process.env.NUXT_CVR_INTEGRATION_TOKEN ?? '').trim()

function fail(message) {
  console.error(message)
  process.exit(1)
}

if (!databaseUrl || !cvrUrl || !cvrToken) {
  fail('Faltan DATABASE_URL (o DIRECT_URL), NUXT_CVR_INTEGRATION_URL o NUXT_CVR_INTEGRATION_TOKEN.')
}
const parsedCvrUrl = new URL(cvrUrl)
if (parsedCvrUrl.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsedCvrUrl.hostname)) {
  fail('La URL de CVR debe usar HTTPS (salvo CVR local).')
}
const databaseHost = new URL(databaseUrl).hostname
console.log(`Base: ${databaseHost} · CVR: ${parsedCvrUrl.host}`)
if (apply && confirmHost !== databaseHost) {
  fail(`Para escribir, confirma la base con --confirm-host=${databaseHost}`)
}

/** Misma forma que valida server/utils/cvr-integration.ts › cvrServiceOrderSchema. */
function isServiceOrder(value) {
  return Boolean(value)
    && typeof value.id === 'string'
    && typeof value.customerName === 'string'
    && value.vehicle
    && typeof value.vehicle.make === 'string'
    && typeof value.vehicle.model === 'string'
    && Number.isInteger(value.vehicle.year)
    && (value.vehicle.unitAlias === null || typeof value.vehicle.unitAlias === 'string')
}

/** Igual que server/utils/order-cvr-link.ts › cvrServiceOrderSnapshot. */
function snapshot(serviceOrder) {
  const vehicle = [serviceOrder.vehicle.make, serviceOrder.vehicle.model, serviceOrder.vehicle.year]
    .map(part => String(part).trim())
    .filter(Boolean)
    .join(' ')
  return {
    vehicle: vehicle.slice(0, 160) || null,
    unit: serviceOrder.vehicle.unitAlias?.trim().slice(0, 60) || null,
    customerName: serviceOrder.customerName.trim().slice(0, 200) || null
  }
}

async function fetchServiceOrder(id) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${cvrUrl}/api/integrations/carolina/service-orders/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${cvrToken}` },
        signal: AbortSignal.timeout(10_000)
      })
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`CVR respondió ${response.status}`)
      const body = await response.json()
      if (!isServiceOrder(body) || body.id !== id) throw new Error('CVR respondió con un formato inesperado')
      return body
    } catch (error) {
      if (attempt >= 2) throw error
      await new Promise(resolve => setTimeout(resolve, 1_000))
    }
  }
}

const client = new pg.Client({ connectionString: databaseUrl })
await client.connect()
let failed = 0
try {
  const { rows } = await client.query(`
    SELECT id, folio, cvr_service_order_id, cvr_service_order_folio,
      (cvr_vehicle IS NOT NULL OR cvr_vehicle_plate IS NOT NULL OR cvr_customer_name IS NOT NULL) AS has_copy
    FROM sales_orders
    WHERE cvr_service_order_id IS NOT NULL AND cvr_vehicle_unit IS NULL
    ORDER BY folio
  `)
  console.log(`${rows.length} pedido(s) vinculados sin Unidad copiada.${apply ? '' : ' Simulación: no se escribe nada.'}`)

  let updated = 0
  let missing = 0
  let withoutUnit = 0
  for (const row of rows) {
    const label = `PED-${row.folio} · ${row.cvr_service_order_folio}`
    let serviceOrder
    try {
      serviceOrder = await fetchServiceOrder(row.cvr_service_order_id)
    } catch (error) {
      failed++
      console.warn(`${label}: no se pudo consultar CVR (${error.message}); se omite.`)
      continue
    }
    if (!serviceOrder) {
      missing++
      console.warn(`${label}: CVR no encontró la orden; se omite.`)
      continue
    }
    const copy = snapshot(serviceOrder)
    if (!copy.unit) withoutUnit++
    if (row.has_copy) {
      console.log(`${label}: ya tiene copia · Unidad ${copy.unit ? 'sí' : 'no'}`)
      if (!apply || !copy.unit) continue
      const result = await client.query(`
        UPDATE sales_orders
        SET cvr_vehicle_unit = $2
        WHERE id = $1 AND cvr_service_order_id = $3 AND cvr_vehicle_unit IS NULL
      `, [row.id, copy.unit, row.cvr_service_order_id])
      updated += result.rowCount ?? 0
      continue
    }
    console.log(`${label}: sin copia · Unidad ${copy.unit ? 'sí' : 'no'} · vehículo ${copy.vehicle ? 'sí' : 'no'} · cliente ${copy.customerName ? 'sí' : 'no'}`)
    if (!apply) continue
    const result = await client.query(`
      UPDATE sales_orders
      SET cvr_vehicle_unit = $2, cvr_vehicle = $3, cvr_customer_name = $4
      WHERE id = $1 AND cvr_service_order_id = $5 AND cvr_vehicle_unit IS NULL
        AND cvr_vehicle IS NULL AND cvr_vehicle_plate IS NULL AND cvr_customer_name IS NULL
    `, [row.id, copy.unit, copy.vehicle, copy.customerName, row.cvr_service_order_id])
    updated += result.rowCount ?? 0
  }

  console.log(apply
    ? `Actualizados: ${updated}. Sin Unidad en CVR: ${withoutUnit}. Sin orden en CVR: ${missing}. Con error: ${failed}.`
    : `Sin Unidad en CVR: ${withoutUnit}. Sin orden en CVR: ${missing}. Con error: ${failed}. Ejecuta con --apply --confirm-host=${databaseHost} para escribir.`)
} finally {
  await client.end()
}
if (failed > 0) process.exit(2)

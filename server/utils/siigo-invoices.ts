import {
  buildSiigoInvoiceDraftPayload as buildDraftPayload,
  isSiigoInvoiceWriteEnabled,
  siigoInvoiceDraftInputSchema,
  type SiigoInvoiceOrderSource
} from '@rafamedtech/nuxt-shared/siigo-mexico'
import * as z from 'zod'
import type { AssignHistoricalSiigoInvoiceInput } from '~/types/siigo-invoices'

export {
  assertHistoricalInvoiceMatchesOrder,
  assertInvoiceReferences,
  isSiigoInvoiceWriteEnabled,
  isUsableFiscalRfc,
  missingInvoiceCustomerFields,
  normalizeCreatedInvoice,
  normalizeHistoricalInvoiceDetail,
  normalizeHistoricalInvoiceOptions,
  normalizeInvoiceCostCenters,
  normalizeInvoiceDocumentTypes,
  normalizeInvoicePaymentTypes,
  normalizeInvoiceProduct,
  normalizeSiigoSellers,
  normalizeSiigoWarehouses
} from '@rafamedtech/nuxt-shared/siigo-mexico'

export const createOrderSiigoInvoiceSchema = siigoInvoiceDraftInputSchema.extend({
  confirmation: z.literal('CREAR_BORRADOR_SIIGO')
})

export const assignHistoricalSiigoInvoiceSchema = z.object({
  version: z.number().int().positive(),
  invoiceId: z.string().uuid(),
  confirmation: z.literal('ASIGNAR_FACTURA_HISTORICA')
}) satisfies z.ZodType<AssignHistoricalSiigoInvoiceInput>

export function siigoInvoiceWritesEnabled() {
  return isSiigoInvoiceWriteEnabled(
    useRuntimeConfig().siigo.invoiceWritesEnabled as boolean | string | null | undefined
  )
}

type DraftPayloadOptions = Omit<Parameters<typeof buildDraftPayload>[0], 'order' | 'source'> & {
  order: Omit<SiigoInvoiceOrderSource, 'reference'> & { folio: number }
}

export function buildSiigoInvoiceDraftPayload({ order: { folio, ...order }, ...options }: DraftPayloadOptions) {
  return buildDraftPayload({
    ...options,
    order: { ...order, reference: `Pedido PED-${String(folio).padStart(6, '0')}` }
  })
}

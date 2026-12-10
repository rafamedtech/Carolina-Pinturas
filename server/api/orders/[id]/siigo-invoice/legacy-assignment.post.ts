import type { SalesOrderDetail } from '~/types/orders'
import { requireRole } from '../../../../utils/auth'
import { getOrder } from '../../../../utils/orders'
import { usePrisma } from '../../../../utils/prisma'
import { eventMoney, recordOrderEvent } from '../../../../utils/order-events'
import { getSiigoCustomerDetail } from '../../../../utils/siigo-customer-detail'
import { siigoRequest } from '../../../../utils/siigo'
import {
  assignHistoricalSiigoInvoiceSchema,
  assertHistoricalInvoiceMatchesOrder,
  isUsableFiscalRfc,
  normalizeHistoricalInvoiceDetail
} from '../../../../utils/siigo-invoices'
import { siigoJson } from '../../../../utils/siigo-persistence'

export default eventHandler(async (event): Promise<SalesOrderDetail> => {
  const user = await requireRole(event, ['admin'])
  const orderId = getRouterParam(event, 'id')
  if (!orderId) {
    throw createError({ statusCode: 400, statusMessage: 'Falta el identificador del pedido.' })
  }

  const parsed = assignHistoricalSiigoInvoiceSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Selecciona y confirma una factura histórica válida.',
      data: parsed.error.flatten()
    })
  }

  const order = await getOrder(orderId, user)
  if (order.status.key === 'borrador') {
    throw createError({ statusCode: 409, statusMessage: 'Convierte la cotización en pedido antes de asignar una factura.' })
  }
  if (order.cvrWorkshop === 'carroceria') {
    throw createError({ statusCode: 422, statusMessage: 'Los pedidos internos de Carrocería no se facturan.' })
  }

  const customer = await getSiigoCustomerDetail(order.customer.id)
  const customerRfc = customer.rfc_id || customer.identification || null
  if (!customerRfc || !isUsableFiscalRfc(customerRfc)) {
    throw createError({ statusCode: 422, statusMessage: 'El cliente del pedido no tiene un RFC fiscal válido en Siigo.' })
  }

  const invoice = normalizeHistoricalInvoiceDetail(
    await siigoRequest<unknown>(`/v1/invoices/${encodeURIComponent(parsed.data.invoiceId)}`)
  )
  assertHistoricalInvoiceMatchesOrder(invoice, {
    customerId: order.customer.id,
    customerRfc,
    total: order.total
  })

  try {
    await usePrisma().$transaction(async (tx) => {
      const reserved = await tx.salesOrder.updateMany({
        where: { id: orderId, version: parsed.data.version },
        data: { version: { increment: 1 } }
      })
      if (!reserved.count) {
        throw createError({ statusCode: 409, statusMessage: 'El pedido cambió. Actualiza e intenta nuevamente.' })
      }
      const current = await tx.salesOrder.findUnique({
        where: { id: orderId },
        select: {
          siigoReference: true,
          siigoInvoice: { select: { status: true, siigoInvoiceId: true, nubeInvoiceCode: true } }
        }
      })
      if (!current) throw createError({ statusCode: 404, statusMessage: 'No se encontró el pedido.' })
      // Una factura existente validada resuelve un resultado incierto sin
      // reintentar la creación fiscal. Sólo una creación en curso bloquea.
      if (current.siigoInvoice?.status === 'pending') {
        throw createError({ statusCode: 409, statusMessage: 'Hay una creación de factura en curso. Espera a que termine antes de asignar una factura existente.' })
      }

      const invoiceData = {
        status: 'created',
        siigoInvoiceId: invoice.id,
        siigoInvoiceName: invoice.name,
        nubeInvoiceCode: current.siigoInvoice?.siigoInvoiceId === invoice.id ? current.siigoInvoice.nubeInvoiceCode : null,
        documentTypeId: invoice.documentTypeId,
        sellerId: invoice.sellerId,
        paymentTypeId: invoice.paymentTypeId,
        costCenterId: invoice.costCenterId,
        warehouseId: invoice.warehouseId,
        invoiceNumber: invoice.invoiceNumber,
        useCfdi: invoice.useCfdi,
        paymentMethod: invoice.paymentMethod,
        invoiceDate: new Date(`${invoice.date}T00:00:00.000Z`),
        dueDate: new Date(`${invoice.dueDate}T00:00:00.000Z`),
        total: invoice.total,
        lastError: null,
        rawPayload: siigoJson(invoice.raw),
        createdByName: user.name,
        createdByEmail: user.email,
        createdByRole: user.role,
        requestedAt: new Date()
      }
      if (current.siigoInvoice) {
        await tx.salesOrderSiigoInvoice.update({ where: { orderId }, data: invoiceData })
      } else {
        await tx.salesOrderSiigoInvoice.create({ data: { orderId, ...invoiceData } })
      }
      await tx.salesOrder.update({
        where: { id: orderId },
        data: {
          requiresInvoice: true,
          siigoReference: invoice.id,
          registeredInSiigoAt: new Date(),
          updatedByEmail: user.email
        }
      })
      await recordOrderEvent(tx, orderId, user, {
        type: 'factura_siigo_asignada',
        summary: `Factura de Siigo asignada · ${invoice.name ?? invoice.id}`,
        changes: [{ label: 'Total', before: null, after: eventMoney(invoice.total) }],
        // Mismo instante que la factura: el historial no la repite como solicitud nueva.
        at: invoiceData.requestedAt
      })
    })
  } catch (error) {
    if ((error as { code?: string }).code === 'P2002') {
      throw createError({ statusCode: 409, statusMessage: 'La factura ya está asociada a otro pedido.' })
    }
    throw error
  }

  return getOrder(orderId, user)
})

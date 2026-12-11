import { cvrExpenseSyncRequest, syncCvrOrderExpense } from '../utils/cvr-order-expense-sync'

/**
 * CVR-23 · Tras una respuesta exitosa que cambia un pedido de Carrocería, avisa a CVR para que
 * ajuste el gasto de la orden de trabajo. El aviso tiene tiempo límite y nunca cambia la respuesta.
 */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('beforeResponse', async (event, response) => {
    if (getResponseStatus(event) >= 400) return
    const request = cvrExpenseSyncRequest(event.method, event.path, response?.body)
    if (!request) return
    try {
      await syncCvrOrderExpense(request)
    } catch (error) {
      console.warn(`[cvr-gastos] No se pudo preparar el aviso a CVR del pedido ${request.orderId}.`, error)
    }
  })
})

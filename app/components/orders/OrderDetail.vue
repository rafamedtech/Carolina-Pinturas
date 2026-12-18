<script setup lang="ts">
import { createCurrencyFormatter } from '@rafamedtech/nuxt-shared/utils'
import { formatDate } from '~/utils/datetime'
import type { DropdownMenuItem } from '@nuxt/ui'
import type { OrderStatus, SalesOrderDetail } from '~/types/orders'
import {
  canCreateOrders,
  canLinkCvrServiceOrder,
  canLinkCvrServiceOrderOnDelivered,
  canManageOrderLogistics,
  canChangeLinkedCvrServiceOrder,
  editableOrderStatusKeys
} from '~/utils/roleAccess'
import {
  orderPaymentStatusColor,
  orderPaymentStatusLabel
} from '~/utils/orderPayment'
import { igualacionStatusIcons, orderListReturnPath, orderListTabs } from '~/utils/orderNavigation'
import { tableReturnQuery, tableTabBreadcrumb } from '~/utils/tableQuery'

const props = defineProps<{
  orderId: string
}>()

const route = useRoute()
const selectedStatus = shallowRef('')
const statusNote = shallowRef('')
const savingStatus = shallowRef(false)
const selectedRepartidor = shallowRef('')
const savingRepartidor = shallowRef(false)
const hiddenSeguimientoStatusKeys = new Set(['borrador', 'ingresado', 'cancelado'])
const toast = useToast()
const { user, canWrite } = useAuth()
const {
  data: order,
  status,
  error,
  refresh
} = useFetch<SalesOrderDetail>(
  () => `/api/orders/${encodeURIComponent(props.orderId)}`,
  { server: false, key: `sales-order-${props.orderId}`, lazy: true }
)
const { data: statuses } = useFetch<OrderStatus[]>('/api/orders/statuses', {
  server: false,
  key: 'order-statuses',
  lazy: true,
  default: () => []
})
const { data: repartidores } = useRepartidoresCatalog()

watch(() => order.value?.status.key, (value) => {
  selectedStatus.value = value || ''
}, { immediate: true })

watch(() => order.value?.repartidor?.id, (value) => {
  selectedRepartidor.value = value || ''
}, { immediate: true })

const repartidorUnchanged = computed(() => selectedRepartidor.value === (order.value?.repartidor?.id || ''))
const statusUnchanged = computed(() => selectedStatus.value === (order.value?.status.key || ''))

// A borrador order is a quotation document; once it advances to ingresado /
// confirmado (or later) it becomes a regular order with delivery logistics.
const isQuote = computed(() => order.value?.status.key === 'borrador')
const isCounterSale = computed(() => Boolean(order.value?.isCounterSale))
const detailTitle = computed(() => isQuote.value ? 'Detalle de la cotización' : 'Detalle del pedido')

// The document opens in a clean new tab (no controls); ?action triggers print /
// pdf there so those actions live here, not on the client-facing document.
function openCotizacion(action?: 'pdf') {
  const query = action ? `?action=${action}` : ''
  window.open(`/ventas/${props.orderId}/cotizacion${query}`, '_blank', 'noopener')
}
const { printTicket } = useTicketPrinter()
const printerSettingsOpen = shallowRef(false)
const paymentsOpen = shallowRef(false)
const siigoInvoiceOpen = shallowRef(false)
const historicalInvoiceOpen = shallowRef(false)
const checkingSiigoInvoice = shallowRef(false)
const markingInvoiceRequired = shallowRef(false)
const cancelOrderOpen = shallowRef(false)
const returnOrderOpen = shallowRef(false)
const mayManageLogistics = computed(() =>
  Boolean(user.value && canManageOrderLogistics(user.value.role))
)
const mayCancelOrder = computed(() =>
  Boolean(
    order.value
    && !isQuote.value
    && mayManageLogistics.value
    && order.value.status.key !== 'cancelado'
  )
)
const mayEditOrder = computed(() =>
  Boolean(user.value && canCreateOrders(user.value.role) && !isQuote.value)
)
const orderIsDelivered = computed(() => order.value?.status.key === 'entregado')
// Pedido interno de Carrocería: se surte a una OT de CVR, no se factura y se entrega en mostrador.
// El pago se conserva para registrarlo cuando el cliente del taller liquide la OT.
const isBodyShopOrder = computed(() => order.value?.cvrWorkshop === 'carroceria')
const isInternalOrder = computed(() => Boolean(order.value?.customer.isInternalOrderCustomer))
const showWorkshopJob = computed(() => Boolean(order.value && (order.value.cvrWorkshop || order.value.cvrServiceOrder)))
const mayLinkCvrServiceOrder = computed(() => Boolean(
  user.value
  && canWrite.value
  && canLinkCvrServiceOrder(user.value.role)
  && (!orderIsDelivered.value || canLinkCvrServiceOrderOnDelivered(user.value.role))
))
const mayReturnOrder = computed(() => (orderIsDelivered.value || Boolean(order.value?.status.key === 'cancelado' && order.value.inventoryDispatched)) && ['admin', 'mostrador'].includes(user.value?.role ?? ''))
const mayChangeStatus = computed(() => canWrite.value && !isQuote.value && (!orderIsDelivered.value || user.value?.role === 'admin'))
const mayChangeRepartidor = computed(() => mayManageLogistics.value && !orderIsDelivered.value)
const mayEditItemAmounts = computed(() => user.value?.role === 'admin')
const mayDeleteOrderItems = computed(() => Boolean(
  order.value
  && !isQuote.value
  && mayEditItemAmounts.value
  && !order.value.invoiceCreated
  && !['en_camino', 'entregado'].includes(order.value.status.key)
))
const documentOptions = computed<DropdownMenuItem[][]>(() => {
  const documentActions: DropdownMenuItem[] = [
    { label: 'Ver documento', icon: 'i-lucide-eye', onSelect: () => openCotizacion() },
    { label: 'Descargar PDF', icon: 'i-lucide-download', onSelect: () => openCotizacion('pdf') }
  ]

  if (mayEditOrder.value && order.value) {
    documentActions.unshift({
      label: 'Editar pedido',
      icon: 'i-lucide-pencil',
      disabled: orderIsDelivered.value && user.value?.role !== 'admin',
      to: {
        path: `/ventas/${order.value.id}/editar`,
        query: { returnTo: backPath.value }
      }
    })
  }

  const groups: DropdownMenuItem[][] = [documentActions]

  if (canWrite.value && !isQuote.value) {
    groups.push([
      { label: 'Imprimir ticket', icon: 'i-lucide-receipt', onSelect: () => { if (order.value) printTicket(order.value) } }
    ])
  }

  if (mayReturnOrder.value) {
    groups.push([{
      label: 'Registrar devolución',
      icon: 'i-lucide-package-open',
      onSelect: () => { returnOrderOpen.value = true }
    }])
  }

  if (mayCancelOrder.value) {
    groups.push([{
      label: 'Cancelar pedido',
      icon: 'i-lucide-ban',
      color: 'error',
      onSelect: () => { cancelOrderOpen.value = true }
    }])
  }

  return groups
})

const mayManagePayment = mayManageLogistics
const mayViewPayments = computed(() => mayManagePayment.value || user.value?.role === 'consulta')
const paymentButtonColor = computed(() => {
  if (!order.value) return 'neutral'
  return orderPaymentStatusColor(order.value.paymentStatus, order.value.orderDate)
})
const mayAssignHistoricalInvoice = computed(() =>
  Boolean(user.value?.role === 'admin' && !isQuote.value && !isBodyShopOrder.value)
)
// Admin conserva el menú (impresora) aunque el pedido de Carrocería no permita asignar factura.
const mayUseAdminMenu = computed(() => Boolean(user.value?.role === 'admin' && !isQuote.value))
const mayEditQuote = computed(() =>
  Boolean(user.value && canCreateOrders(user.value.role))
)
const invoiceActionBusy = computed(() =>
  markingInvoiceRequired.value || checkingSiigoInvoice.value
)
const adminOptions = computed<DropdownMenuItem[][]>(() => [[
  ...(mayAssignHistoricalInvoice.value
    ? [{
        label: 'Asignar factura',
        icon: 'i-lucide-link',
        disabled: invoiceActionBusy.value,
        onSelect: () => { historicalInvoiceOpen.value = true }
      }]
    : []),
  {
    label: 'Impresora de tickets…',
    icon: 'i-lucide-printer',
    onSelect: () => { printerSettingsOpen.value = true }
  }
]])
const availableStatuses = computed(() => {
  if (!user.value) return []

  const editableKeys = editableOrderStatusKeys(user.value.role)
  const permittedStatuses = !editableKeys
    ? statuses.value
    : statuses.value.filter(status =>
        status.key === order.value?.status.key || editableKeys.includes(status.key)
      )

  // El estado actual se conserva aunque esté oculto para que el select muestre su nombre y no la clave.
  return permittedStatuses.filter(status =>
    status.key === order.value?.status.key || !hiddenSeguimientoStatusKeys.has(status.key)
  )
})
const defaultBackPath = computed(() =>
  user.value?.role === 'igualaciones' ? '/igualaciones' : '/ventas'
)
const backPath = computed(() =>
  orderListReturnPath(route.query.returnTo, defaultBackPath.value)
)
const ordersBreadcrumbPath = computed(() => {
  if (isQuote.value && defaultBackPath.value === '/ventas' && typeof route.query.returnTo !== 'string') {
    return '/ventas?view=cotizacion'
  }
  return /^\/(ventas|igualaciones)(?:[?#]|$)/.test(backPath.value) ? backPath.value : defaultBackPath.value
})
const ordersBreadcrumbTab = computed(() => {
  const query = tableReturnQuery(ordersBreadcrumbPath.value)
  if (ordersBreadcrumbPath.value.startsWith('/igualaciones')) {
    const view = query.get('view')
    if (view === 'mostrador' || view === 'vendedor') return tableTabBreadcrumb(orderListTabs, view, 'all')
    const status = statuses.value.find(item => item.key === query.get('status') && Object.hasOwn(igualacionStatusIcons, item.key))
    if (status) return { label: status.label, icon: igualacionStatusIcons[status.key] }
    return tableTabBreadcrumb(orderListTabs, 'all', 'all')
  }
  return tableTabBreadcrumb(orderListTabs, query.get('view'), 'all')
})
const savingChanges = computed(() =>
  savingRepartidor.value || savingStatus.value
)
const hasChanges = computed(() =>
  (mayChangeRepartidor.value && !repartidorUnchanged.value)
  || (mayChangeStatus.value && !statusUnchanged.value)
)

const currency = computed(() => createCurrencyFormatter(order.value?.currencyCode || 'MXN'))
const errorMessage = computed(() =>
  error.value?.data?.statusMessage || 'No fue posible cargar el pedido.'
)

function formatCurrency(value: number | undefined) {
  return currency.value.format(value || 0)
}

function onOrderCancelled(updatedOrder: SalesOrderDetail) {
  order.value = updatedOrder
  selectedStatus.value = updatedOrder.status.key
  statusNote.value = ''
}

function onHistoricalInvoiceAssigned(updatedOrder: SalesOrderDetail) {
  order.value = updatedOrder
  selectedStatus.value = updatedOrder.status.key
}

const repartidorOptions = computed(() => repartidores.value.map(repartidor => ({
  label: repartidor.nombre,
  description: repartidor.telefono || undefined,
  value: repartidor.id
})))

async function updateRepartidor() {
  if (
    !mayChangeRepartidor.value
    || !order.value
    || repartidorUnchanged.value
    || !selectedRepartidor.value
  ) return
  savingRepartidor.value = true

  try {
    order.value = await $fetch<SalesOrderDetail>(
      `/api/orders/${encodeURIComponent(props.orderId)}/repartidor`,
      {
        method: 'PATCH',
        body: {
          repartidorId: selectedRepartidor.value,
          version: order.value.version
        }
      }
    )
    toast.add({
      title: 'Repartidor actualizado',
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
  } catch (fetchError: unknown) {
    const response = fetchError as { data?: { statusMessage?: string }, message?: string }
    toast.add({
      title: 'No se pudo actualizar el repartidor',
      description: response.data?.statusMessage || response.message || 'Intenta de nuevo.',
      color: 'error',
      icon: 'i-lucide-circle-alert'
    })
    await refresh()
  } finally {
    savingRepartidor.value = false
  }
}

async function updateStatus() {
  if (!order.value || !mayChangeStatus.value || selectedStatus.value === order.value.status.key) return
  savingStatus.value = true

  try {
    order.value = await $fetch<SalesOrderDetail>(
      `/api/orders/${encodeURIComponent(props.orderId)}/status`,
      {
        method: 'PATCH',
        body: {
          statusKey: selectedStatus.value,
          note: statusNote.value || null,
          version: order.value.version
        }
      }
    )
    statusNote.value = ''
    toast.add({
      title: 'Estado actualizado',
      description: `El pedido ahora está ${order.value.status.label.toLowerCase()}.`,
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
  } catch (fetchError: unknown) {
    const response = fetchError as { data?: { statusMessage?: string }, message?: string }
    toast.add({
      title: 'No se pudo actualizar el estado',
      description: response.data?.statusMessage || response.message || 'Intenta de nuevo.',
      color: 'error',
      icon: 'i-lucide-circle-alert'
    })
    await refresh()
  } finally {
    savingStatus.value = false
  }
}

async function saveChanges() {
  if (!hasChanges.value || savingChanges.value) return

  await updateRepartidor()
  await updateStatus()
}

async function startInvoiceFlow() {
  if (!order.value || invoiceActionBusy.value) return
  if (order.value.invoiceCreated) return

  if (order.value.requiresInvoice) {
    siigoInvoiceOpen.value = true
    return
  }

  markingInvoiceRequired.value = true
  try {
    order.value = await $fetch<SalesOrderDetail>(
      `/api/orders/${encodeURIComponent(props.orderId)}/invoice-requirement`,
      {
        method: 'PATCH',
        body: { version: order.value.version }
      }
    )
    siigoInvoiceOpen.value = true
  } catch (fetchError: unknown) {
    const response = fetchError as { data?: { statusMessage?: string }, message?: string }
    toast.add({
      title: 'No se pudo solicitar la factura',
      description: response.data?.statusMessage || response.message || 'Intenta de nuevo.',
      color: 'error',
      icon: 'i-lucide-circle-alert'
    })
    await refresh()
  } finally {
    markingInvoiceRequired.value = false
  }
}

// A quote is presented to the customer as a clean document; converting it turns
// it into a regular order (ingresado) and brings back the management sections.
const converting = shallowRef(false)
async function convertToPedido() {
  if (!order.value || converting.value) return
  converting.value = true

  try {
    order.value = await $fetch<SalesOrderDetail>(
      `/api/orders/${encodeURIComponent(props.orderId)}/status`,
      {
        method: 'PATCH',
        body: {
          statusKey: 'ingresado',
          note: 'Cotización convertida en pedido.',
          version: order.value.version
        }
      }
    )
    selectedStatus.value = order.value.status.key
    toast.add({
      title: 'Cotización convertida en pedido',
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
  } catch (fetchError: unknown) {
    const response = fetchError as { data?: { statusMessage?: string }, message?: string }
    toast.add({
      title: 'No se pudo convertir la cotización',
      description: response.data?.statusMessage || response.message || 'Intenta de nuevo.',
      color: 'error',
      icon: 'i-lucide-circle-alert'
    })
    await refresh()
  } finally {
    converting.value = false
  }
}
</script>

<template>
  <UDashboardPanel id="order-detail">
    <template #header>
      <DashboardNavbar :title="detailTitle" :actions-menu="false">
        <template #leading>
          <UButton
            :to="backPath"
            icon="i-lucide-arrow-left"
            color="neutral"
            variant="ghost"
            aria-label="Volver a pedidos"
          />
        </template>
        <template #right>
          <UButton
            label="Actualizar"
            icon="i-lucide-refresh-cw"
            color="neutral"
            variant="outline"
            aria-label="Actualizar"
            :ui="{ label: 'hidden sm:inline' }"
            :loading="['idle', 'pending'].includes(status)"
            @click="() => refresh()"
          />
        </template>
      </DashboardNavbar>
      <DetailBreadcrumbs
        :items="[
          { label: ordersBreadcrumbPath.startsWith('/igualaciones') ? 'Igualaciones' : 'Pedidos', icon: 'i-lucide-shopping-cart', to: ordersBreadcrumbPath.split('?')[0] },
          { ...ordersBreadcrumbTab, to: ordersBreadcrumbPath },
          { label: order?.number || detailTitle }
        ]"
      />
    </template>

    <template #body>
      <UAlert
        v-if="error"
        color="warning"
        variant="subtle"
        title="Pedido no disponible"
        :description="errorMessage"
        icon="i-lucide-database-zap"
      />

      <template v-else-if="order">
        <div
          class="grid grid-cols-2 items-center gap-4 [grid-template-areas:'info_estados'_'acciones_acciones'] lg:grid-cols-[1fr_auto] lg:[grid-template-areas:'info_acciones']"
        >
          <div class="[grid-area:info]">
            <p class="flex items-center gap-1.5 text-sm text-muted">
              <UIcon v-if="isQuote" name="i-lucide-file-text" class="size-4" />
              {{ formatDate(order.orderDate) }}
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <h1 class="text-xl font-semibold text-primary">
                {{ order.number }}
              </h1>
              <OrdersOrderStatusBadge class="hidden lg:inline-flex" :status="order.status" />
            </div>
          </div>
          <div class="[grid-area:estados] flex flex-col items-end gap-2 lg:hidden">
            <OrdersOrderStatusBadge :status="order.status" />
          </div>
          <div class="[grid-area:acciones] flex flex-wrap items-center gap-4 lg:justify-end">
            <UButton
              v-if="!isQuote && (!isBodyShopOrder || order.invoiceCreated) && mayManagePayment && order.requiresInvoice"
              :label="order.invoiceCreated ? 'Facturado' : 'Facturar'"
              :icon="order.invoiceCreated ? 'i-lucide-check' : 'i-lucide-file-plus-2'"
              :color="order.invoiceCreated ? 'success' : 'neutral'"
              variant="subtle"
              :loading="invoiceActionBusy"
              :disabled="invoiceActionBusy || order.invoiceCreated"
              @click="startInvoiceFlow"
            />
            <UButton
              v-if="!isQuote && mayViewPayments"
              :label="orderPaymentStatusLabel(order.paymentStatus)"
              icon="i-lucide-hand-coins"
              :color="paymentButtonColor"
              variant="subtle"
              @click="paymentsOpen = true"
            />
            <UDropdownMenu :items="documentOptions">
              <UButton
                label="Opciones"
                icon="i-lucide-settings"
                trailing-icon="i-lucide-chevron-down"
                color="neutral"
                variant="outline"
              />
            </UDropdownMenu>
            <UDropdownMenu v-if="mayUseAdminMenu" :items="adminOptions">
              <UButton
                label="Admin"
                icon="i-lucide-shield-user"
                trailing-icon="i-lucide-chevron-down"
                color="neutral"
                variant="outline"
              />
            </UDropdownMenu>
            <OrdersPrinterSettingsModal v-if="user?.role === 'admin'" v-model:open="printerSettingsOpen" />
            <OrdersOrderReturnModal
              v-if="mayReturnOrder && returnOrderOpen"
              :key="order.id"
              v-model:open="returnOrderOpen"
              :order-id="order.id"
              :order-number="order.number"
            />
            <OrdersOrderCancelModal
              v-if="mayCancelOrder"
              v-model:open="cancelOrderOpen"
              :order-id="order.id"
              :order-number="order.number"
              :version="order.version"
              :inventory-dispatched="Boolean(order.inventoryDispatched)"
              @cancelled="onOrderCancelled"
              @failed="() => refresh()"
            />
            <UModal
              v-if="!isQuote && mayViewPayments"
              v-model:open="paymentsOpen"
              :title="`Pagos · ${order.number}`"
              :description="canWrite ? 'Consulta los pagos recibidos o registra un nuevo pago para este pedido.' : 'Consulta los pagos recibidos de este pedido.'"
              scrollable
              :ui="{ content: 'max-w-3xl' }"
            >
              <template #body>
                <OrdersPaymentsOrderPaymentsCard
                  :order-id="order.id"
                  @created="() => refresh()"
                  @voided="() => refresh()"
                />
              </template>
            </UModal>
            <OrdersSiigoOrderSiigoInvoiceCard
              v-if="!isQuote && (!isBodyShopOrder || order.invoiceCreated) && mayManagePayment"
              :key="order.siigoReference || order.id"
              v-model:open="siigoInvoiceOpen"
              v-model:checking="checkingSiigoInvoice"
              :order-id="order.id"
              @created="() => refresh()"
              @checked="() => refresh()"
            />
            <OrdersSiigoOrderHistoricalInvoiceModal
              v-if="mayAssignHistoricalInvoice"
              v-model:open="historicalInvoiceOpen"
              :order-id="order.id"
              :invoice-id="order.siigoReference"
              :version="order.version"
              @assigned="onHistoricalInvoiceAssigned"
            />
            <UButton
              v-if="isQuote && mayEditQuote"
              :to="{
                path: `/ventas/${order.id}/editar`,
                query: { returnTo: backPath }
              }"
              label="Editar cotización"
              icon="i-lucide-pencil"
              color="neutral"
              variant="outline"
            />
            <UButton
              v-if="isQuote && mayManageLogistics"
              label="Convertir en pedido"
              icon="i-lucide-package-check"
              :loading="converting"
              @click="convertToPedido"
            />
            <UButton
              v-if="!isQuote"
              label="Guardar"
              icon="i-lucide-save"
              :loading="savingChanges"
              :disabled="savingChanges || !hasChanges"
              @click="saveChanges"
            />
          </div>
        </div>

        <div
          class="grid gap-4 [grid-template-areas:'cliente'_'items'_'totales'_'seguimiento'] lg:grid-cols-2 lg:[grid-template-areas:'cliente_seguimiento'_'items_items'_'totales_totales']"
        >
          <div class="[grid-area:cliente] grid content-start gap-4">
            <OrdersOrderWorkshopJobCard
              v-if="showWorkshopJob"
              :order-id="order.id"
              :version="order.version"
              :cvr-workshop="order.cvrWorkshop"
              :cvr-service-order="order.cvrServiceOrder"
              :can-edit="mayLinkCvrServiceOrder"
              :can-change-linked-order="canChangeLinkedCvrServiceOrder(user?.role)"
              @saved="() => refresh()"
            />
            <UCard>
              <template #header>
                <div class="flex items-center justify-between gap-2">
                  <h2 class="font-semibold text-primary">
                    {{ isBodyShopOrder ? 'Pedido interno' : isQuote ? 'Cliente' : 'Cliente y entrega' }}
                  </h2>
                </div>
              </template>
              <dl class="grid gap-4 sm:grid-cols-2">
                <div>
                  <dt class="text-sm text-muted">
                    Cliente
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ order.customer.name }}
                  </dd>
                </div>
                <div v-if="!isCounterSale && !isBodyShopOrder">
                  <dt class="text-sm text-muted">
                    RFC
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ order.customer.rfc || '—' }}
                  </dd>
                </div>
                <div v-if="!isCounterSale && !isBodyShopOrder">
                  <dt class="text-sm text-muted">
                    Teléfono
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ order.customer.phone || '—' }}
                  </dd>
                </div>
                <div v-if="!isCounterSale && !isBodyShopOrder">
                  <dt class="text-sm text-muted">
                    Domicilio
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ order.customer.address || '—' }}
                  </dd>
                </div>
                <div v-if="!isQuote && !isCounterSale && !isBodyShopOrder">
                  <dt class="text-sm text-muted">
                    Fecha de entrega
                  </dt>
                  <dd class="mt-1 text-sm font-medium">
                    {{ formatDate(order.promisedDate) }}
                  </dd>
                </div>
                <div v-if="!isQuote">
                  <dt class="text-sm text-muted">
                    Fecha de pago
                  </dt>
                  <dd class="mt-1 text-sm font-medium">
                    {{ formatDate(order.paymentDate) }}
                  </dd>
                </div>
                <div v-if="!isQuote && !isInternalOrder">
                  <dt class="text-sm text-muted">
                    Vendedor
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ order.vendedor.name }}
                  </dd>
                </div>
                <div v-if="!isQuote && !isCounterSale && !isBodyShopOrder">
                  <dt class="text-sm text-muted">
                    Repartidor
                  </dt>
                  <dd class="mt-1">
                    <USelect
                      v-if="mayChangeRepartidor"
                      v-model="selectedRepartidor"
                      :items="repartidorOptions"
                      value-key="value"
                      :disabled="savingRepartidor"
                      placeholder="Selecciona un repartidor"
                      class="w-full max-w-xs"
                    />
                    <span v-else class="font-medium">
                      {{ order.repartidor?.name || 'Sin asignar' }}
                    </span>
                  </dd>
                </div>
              </dl>
              <div v-if="order.observations" class="mt-4 border-t border-default pt-4">
                <p class="text-sm text-muted">
                  Observaciones
                </p>
                <p class="mt-1 whitespace-pre-wrap break-words">
                  {{ order.observations }}
                </p>
              </div>
              <div v-if="order.tags.length" class="mt-4 border-t border-default pt-4">
                <p class="text-sm text-muted">
                  Etiquetas
                </p>
                <div class="mt-2 flex flex-wrap gap-2">
                  <UBadge
                    v-for="tag in order.tags"
                    :key="tag"
                    color="neutral"
                    variant="subtle"
                    size="md"
                    :label="tag"
                  />
                </div>
              </div>
            </UCard>
          </div>

          <div class="[grid-area:seguimiento] grid content-start gap-4">
            <OrdersOrderStatusPanel
              v-model:status-key="selectedStatus"
              v-model:note="statusNote"
              :order="order"
              :statuses="availableStatuses"
              :saving="savingStatus"
              :entries="order.timeline"
              :editable="canWrite && !isQuote"
              :disabled="!mayChangeStatus"
            />
            <OrdersOrderCreditCard
              v-if="!isQuote && mayViewPayments"
              :order-id="order.id"
              :version="order.version"
              @saved="() => refresh()"
            />
          </div>

          <OrdersOrderDetailItems
            class="[grid-area:items]"
            :items="order.items"
            :currency-code="order.currencyCode"
            :order-id="order.id"
            :version="order.version"
            :editable="!isQuote && mayManageLogistics"
            :amounts-editable="mayEditItemAmounts"
            :deletable="mayDeleteOrderItems"
            :inventory-dispatched="Boolean(order.inventoryDispatched)"
            :quantity-editable="!order.inventoryLocked"
            @updated="order = $event"
            @deleted="refresh()"
          />

          <div class="[grid-area:totales] grid items-start gap-4 lg:grid-cols-2">
            <UCard class="lg:col-start-2">
              <template #header>
                <h2 class="font-semibold text-primary">
                  Totales
                </h2>
              </template>
              <dl class="space-y-3">
                <div class="flex justify-between gap-4">
                  <dt class="text-muted">
                    Subtotal
                  </dt>
                  <dd class="font-medium">
                    {{ formatCurrency(order.subtotal) }}
                  </dd>
                </div>
                <div v-if="order.discountTotal > 0" class="flex justify-between gap-4">
                  <dt class="text-muted">
                    Descuento
                  </dt>
                  <dd class="font-medium text-error">
                    -{{ formatCurrency(order.discountTotal) }}
                  </dd>
                </div>
                <div class="flex justify-between gap-4">
                  <dt class="text-muted">
                    IVA (8%)
                  </dt>
                  <dd class="font-medium">
                    {{ formatCurrency(order.taxTotal) }}
                  </dd>
                </div>
                <div class="flex justify-between gap-4 border-t border-default pt-3">
                  <dt class="font-semibold text-primary">
                    Total
                  </dt>
                  <dd class="font-semibold text-primary">
                    {{ formatCurrency(order.total) }}
                  </dd>
                </div>
              </dl>
            </UCard>
          </div>
        </div>
      </template>

      <div
        v-else-if="['idle', 'pending'].includes(status)"
        class="flex flex-col gap-6"
      >
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div class="flex flex-col gap-2">
            <USkeleton class="motion-reduce:animate-none h-4 w-24" />
            <USkeleton class="motion-reduce:animate-none h-7 w-48" />
            <USkeleton class="motion-reduce:animate-none h-4 w-32" />
          </div>
          <USkeleton class="motion-reduce:animate-none h-8 w-28 rounded-full" />
        </div>
        <USkeleton class="motion-reduce:animate-none h-40 w-full rounded-lg" />
        <ListLoading label="Cargando pedido…" />
      </div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
import { normalizeSearchText } from '@rafamedtech/nuxt-shared/utils'
import { igualacionStatusIcons, orderListTabs } from '~/utils/orderNavigation'
import type { DropdownMenuItem } from '@nuxt/ui'
import type { ListLayoutConfig } from '~/types/list'
import { tableQueryField, tableQueryText, tableQueryPage, tableQueryRange, tableQueryBoolean } from '~/utils/tableQuery'
import type { OrderDateRange, OrderStatus, SalesOrderListItem, SalesOrderListResponse } from '~/types/orders'
import type { CsvColumn } from '@rafamedtech/nuxt-shared/utils'
import { ORDER_PAYMENT_METHODS, orderHasPaymentStatus, orderPaymentStatusLabel } from '~/utils/orderPayment'
import { canCreateInternalOrders, canCreateOrders, canViewInternalOrders } from '~/utils/roleAccess'

const props = withDefaults(defineProps<{
  title?: string
  igualacion?: boolean
}>(), {
  title: 'Pedidos',
  igualacion: false
})

const route = useRoute()
const { user } = useAuth()
const ORDER_VIEW_KEYS = [
  'all',
  'cotizacion',
  'mostrador',
  'vendedor',
  'pendiente_pago',
  'entregado',
  'facturacion',
  'cancelado',
  'internos'
] as const
const IGUALACION_VIEW_KEYS = ['mostrador', 'vendedor']
const canViewInternal = computed(() => canViewInternalOrders(user.value?.role))
function selectionFromQuery(query: typeof route.query) {
  const queryValue = (value: unknown) => typeof value === 'string' ? value : ''
  return props.igualacion
    ? IGUALACION_VIEW_KEYS.includes(queryValue(query.view))
      ? queryValue(query.view)
      : queryValue(query.status) || 'all'
    : ORDER_VIEW_KEYS.includes(queryValue(query.view) as typeof ORDER_VIEW_KEYS[number])
      && (queryValue(query.view) !== 'internos' || canViewInternal.value)
      ? queryValue(query.view)
      : 'all'
}
const filter = shallowRef('')
const selectedTab = shallowRef(selectionFromQuery(route.query))
const isPendingPaymentView = computed(() => !props.igualacion && selectedTab.value === 'pendiente_pago')
const isDeliveredView = computed(() => !props.igualacion && selectedTab.value === 'entregado')
const isInternalCustomersView = computed(() => !props.igualacion && selectedTab.value === 'internos')
const selectedStatus = computed(() =>
  props.igualacion && selectedTab.value !== 'all' && !IGUALACION_VIEW_KEYS.includes(selectedTab.value)
    ? selectedTab.value
    : undefined
)
const selectedView = computed(() =>
  selectedTab.value !== 'all'
  && !isInternalCustomersView.value
  && (!props.igualacion || IGUALACION_VIEW_KEYS.includes(selectedTab.value))
    ? selectedTab.value
    : undefined
)
const selectedQueryView = computed(() => isInternalCustomersView.value ? 'internos' : selectedView.value)
const paymentStatusKey = shallowRef('all')
const paymentMethodKey = shallowRef('all')
const hideCancelled = shallowRef(false)
const hideQuotes = shallowRef(false)
const hideOrderQueryBoolean = {
  parse: (value: unknown) => value == null ? isPendingPaymentView.value : tableQueryBoolean.parse(value),
  serialize: (value: boolean) => value === isPendingPaymentView.value ? undefined : String(value)
}
const dateRange = shallowRef<OrderDateRange | null>(null)
const page = shallowRef(1)
const pageSize = 25
const canCreate = computed(() => Boolean(user.value && canCreateOrders(user.value.role)))
const customerManagerOpen = shallowRef(false)
const internalOrderTypeOpen = shallowRef(false)
const canCreateInternal = computed(() => canCreateInternalOrders(user.value?.role))

const { returnTo } = useTableQuery([
  tableQueryField('search', filter, tableQueryText()),
  {
    read: (query) => { selectedTab.value = selectionFromQuery(query) },
    write: () => ({ status: selectedStatus.value, view: selectedQueryView.value })
  },
  tableQueryField('payment_status', paymentStatusKey, tableQueryText('all')),
  tableQueryField('payment_method', paymentMethodKey, tableQueryText('all')),
  tableQueryField('hide_cancelled', hideCancelled, hideOrderQueryBoolean),
  tableQueryField('hide_quotes', hideQuotes, hideOrderQueryBoolean),
  tableQueryRange(dateRange),
  tableQueryField('page', page, tableQueryPage)
], { page, resetOn: [filter, selectedTab, paymentStatusKey, paymentMethodKey, hideCancelled, hideQuotes, dateRange] })

watch(isPendingPaymentView, (isPending) => {
  if (isPending) {
    hideCancelled.value = true
    hideQuotes.value = true
  }
}, { flush: 'sync' })

watch(canViewInternal, (canView) => {
  if (!canView && selectedTab.value === 'internos') selectedTab.value = 'all'
})

const debouncedFilter = refDebounced(computed(() => normalizeSearchText(filter.value)), 300)

const dateFrom = computed(() => dateRange.value?.start && dateRange.value?.end
  ? dateRange.value.start.toString()
  : undefined)
const dateTo = computed(() => dateRange.value?.start && dateRange.value?.end
  ? dateRange.value.end.toString()
  : undefined)
const {
  data: orders,
  status,
  error,
  refresh
} = useFetch<SalesOrderListResponse>('/api/orders', {
  server: false,
  lazy: true,
  query: {
    page,
    page_size: pageSize,
    search: debouncedFilter,
    status: selectedStatus,
    view: selectedView,
    payment_status: computed(() => paymentStatusKey.value === 'all' ? undefined : paymentStatusKey.value),
    payment_method: computed(() => paymentMethodKey.value === 'all' ? undefined : paymentMethodKey.value),
    hide_cancelled: computed(() => hideCancelled.value ? 'true' : undefined),
    hide_quotes: computed(() => hideQuotes.value ? 'true' : undefined),
    date_from: dateFrom,
    date_to: dateTo,
    igualacion: props.igualacion ? 'true' : undefined,
    internal_customers: computed(() => isInternalCustomersView.value ? 'true' : undefined)
  },
  default: () => ({
    results: [],
    filteredTotal: 0,
    pagination: {
      page: 1,
      pageSize,
      totalResults: 0,
      totalPages: 0
    }
  })
})
const { data: statuses } = useFetch<OrderStatus[]>('/api/orders/statuses', {
  lazy: true,
  server: false,
  key: 'order-statuses',
  default: () => []
})

const errorMessage = computed(() =>
  apiErrorMessage(error.value) || 'No fue posible cargar los pedidos.'
)
const loading = computed(() => status.value === 'idle' || status.value === 'pending')

const csvColumns = computed<CsvColumn<SalesOrderListItem>[]>(() => {
  const columns: CsvColumn<SalesOrderListItem>[] = [
    { key: 'number', label: 'Pedido' },
    { key: 'orderDate', label: 'Fecha', value: row => formatDate(row.orderDate) },
    { key: 'promisedDate', label: 'Fecha prometida', value: row => row.promisedDate ? formatDate(row.promisedDate) : '' },
    { key: 'customer', label: 'Cliente', value: row => row.customer.name },
    { key: 'rfc', label: 'RFC', value: row => row.customer.rfc ?? '' },
    { key: 'itemCount', label: 'Partidas', value: row => row.itemCount }
  ]

  if (props.igualacion) {
    columns.push({
      key: 'igualaciones',
      label: 'Igualaciones',
      value: row => (row.partidas ?? [])
        .filter(item => item.isIgualacion)
        .map(item => `${item.quantity} x ${item.code}`)
        .join(' | ')
    })
  } else {
    columns.push(
      { key: 'paymentStatus', label: 'Estado de pago', value: row => orderHasPaymentStatus(row.status.key) ? orderPaymentStatusLabel(row.paymentStatus) : '—' },
      isPendingPaymentView.value
        ? { key: 'balance', label: 'Saldo pendiente', value: row => row.balance ?? '' }
        : { key: 'total', label: 'Total', value: row => row.total }
    )
  }

  if (isInternalCustomersView.value) {
    columns.push(
      { key: 'cvrServiceOrder', label: 'Orden de trabajo', value: row => row.cvrServiceOrder?.folio ?? '' },
      { key: 'cvrVehicle', label: 'Vehículo', value: row => row.cvrServiceOrder?.vehicle ?? '' },
      { key: 'cvrVehicleUnit', label: 'Unidad', value: row => row.cvrServiceOrder?.unit || row.cvrServiceOrder?.vehicle || '' },
      { key: 'cvrCustomer', label: 'Cliente del taller', value: row => row.cvrServiceOrder?.customerName ?? '' },
      { key: 'material', label: 'Material', value: row => (row.partidas ?? []).map(item => `${item.quantity} x ${item.name}`).join(' | ') },
      { key: 'tags', label: 'Etiquetas', value: row => (row.tags ?? []).join(', ') }
    )
  }

  if (isDeliveredView.value) {
    columns.push(
      { key: 'repartidorName', label: 'Repartidor', value: row => row.repartidorName || 'Sin asignar' },
      { key: 'deliveredAt', label: 'Fecha de entrega', value: row => formatDate(row.deliveredAt) }
    )
  } else {
    columns.push({ key: 'status', label: 'Estado', value: row => row.status.label })
  }

  columns.push(
    { key: 'createdAt', label: 'Creado', value: row => formatDateTime(row.createdAt) },
    { key: 'updatedAt', label: 'Última actualización', value: row => formatDateTime(row.updatedAt) }
  )

  if (selectedTab.value === 'facturacion') {
    columns.push({ key: 'invoiceCreated', label: 'Estado de facturación', value: row => row.invoiceCreated ? 'Facturado' : 'Sin facturar' })
  }

  return columns
})

function fetchAllOrders() {
  return fetchAllPages<SalesOrderListItem>('/api/orders', {
    search: debouncedFilter.value || undefined,
    status: selectedStatus.value,
    view: selectedView.value,
    payment_status: paymentStatusKey.value === 'all' ? undefined : paymentStatusKey.value,
    payment_method: paymentMethodKey.value === 'all' ? undefined : paymentMethodKey.value,
    hide_cancelled: hideCancelled.value ? 'true' : undefined,
    hide_quotes: hideQuotes.value ? 'true' : undefined,
    date_from: dateFrom.value,
    date_to: dateTo.value,
    igualacion: props.igualacion ? 'true' : undefined,
    internal_customers: isInternalCustomersView.value ? 'true' : undefined
  })
}

const statusTabItems = computed(() => {
  if (!props.igualacion) {
    const items = orderListTabs.filter(item => item.value !== 'internos' || canViewInternal.value)

    return items
  }

  const list = statuses.value.filter(item => Object.hasOwn(igualacionStatusIcons, item.key))
  return [{
    label: 'Todos',
    value: 'all',
    icon: 'i-lucide-list'
  }, {
    label: 'Mostrador',
    value: 'mostrador',
    icon: 'i-lucide-store'
  }, {
    label: 'Vendedor',
    value: 'vendedor',
    icon: 'i-lucide-user-round'
  }, ...list.map(item => ({
    label: item.label,
    value: item.key,
    icon: igualacionStatusIcons[item.key]
  }))]
})
const paymentStatusOptions = [{
  label: 'Todos los pagos',
  value: 'all'
}, ...PAYMENT_STATUSES.map(item => ({
  label: item.label,
  value: item.key as string
}))]

const paymentMethodOptions = [{
  label: 'Todos los métodos',
  value: 'all'
}, ...ORDER_PAYMENT_METHODS.map(item => ({
  label: item.label,
  value: item.key as string
}))]

const newOrderItems = computed<DropdownMenuItem[][]>(() => [[
  {
    label: 'Cotización',
    icon: 'i-lucide-file-text',
    to: {
      path: '/ventas/nueva-cotizacion',
      query: { returnTo: returnTo.value }
    }
  },
  {
    label: 'Venta mostrador',
    icon: 'i-lucide-store',
    to: {
      path: '/ventas/nuevo-pedido',
      query: {
        tipo: 'mostrador',
        returnTo: returnTo.value
      }
    }
  },
  {
    label: 'Venta a domicilio',
    icon: 'i-lucide-truck',
    to: {
      path: '/ventas/nuevo-pedido',
      query: {
        tipo: 'domicilio',
        returnTo: returnTo.value
      }
    }
  },
  ...(canCreateInternal.value
    ? [{
        label: 'Pedido interno',
        icon: 'i-lucide-building-2',
        onSelect: () => { internalOrderTypeOpen.value = true }
      }]
    : [])
]])

const filterValues = useListFilterBindings({ paymentStatus: paymentStatusKey, paymentMethod: paymentMethodKey, hideCancelled, hideQuotes })
const { columns, sorting, columnVisibility, selectedOrder, detailOpen, openOrder } = useOrderListTable({
  returnTo,
  columnVisibilityKey: () => `cp:${user.value?.id ?? 'anonymous'}:${props.igualacion ? 'igualaciones' : 'sales-orders'}:column-visibility`,
  tab: selectedTab,
  igualacion: props.igualacion,
  internal: isInternalCustomersView,
  pendingPayment: isPendingPaymentView,
  delivered: isDeliveredView,
  billing: () => !props.igualacion && selectedTab.value === 'facturacion'
})
const listConfig = computed<ListLayoutConfig>(() => ({
  id: props.igualacion ? 'igualaciones' : 'sales-orders', title: props.title,
  empty: props.igualacion ? 'No hay igualaciones para mostrar.' : 'No hay pedidos para mostrar.',
  search: { placeholder: isInternalCustomersView.value ? 'Buscar pedido, orden de trabajo o Unidad' : 'Buscar pedido o cliente' }, dateFilter: { subject: props.igualacion ? 'igualaciones' : 'pedidos' },
  tabs: statusTabItems.value,
  filters: [
    { key: 'paymentStatus', label: 'Estado de pago', type: 'select', defaultValue: 'all', items: paymentStatusOptions },
    { key: 'paymentMethod', label: 'Método de pago', type: 'select', defaultValue: 'all', items: paymentMethodOptions },
    { key: 'hideCancelled', label: 'Ocultar cancelados', type: 'checkbox', defaultValue: isPendingPaymentView.value },
    { key: 'hideQuotes', label: 'Ocultar cotizaciones', type: 'checkbox', defaultValue: isPendingPaymentView.value }
  ],
  create: !props.igualacion && canCreate.value ? { items: newOrderItems.value } : undefined,
  pagination: { mode: 'server', label: props.igualacion ? 'igualaciones' : 'pedidos', pageSize }
}))
</script>

<template>
  <ListLayout
    v-model:search="filter"
    v-model:date-range="dateRange"
    v-model:filters="filterValues"
    v-model:tab="selectedTab"
    v-model:page="page"
    v-model:sorting="sorting"
    v-model:column-visibility="columnVisibility"
    :config="listConfig"
    :data="orders.results"
    :columns="columns"
    :loading="loading"
    :error="Boolean(error)"
    error-title="Pedidos no disponibles"
    :error-message="errorMessage"
    :total-results="orders.pagination.totalResults"
    :filtered-total="igualacion ? undefined : orders.filteredTotal"
    @refresh="refresh()"
  >
    <template #actions>
      <UButton
        v-if="isInternalCustomersView && user?.role === 'admin'"
        label="Gestionar clientes"
        icon="i-lucide-users-round"
        color="neutral"
        variant="outline"
        :ui="{ label: 'hidden sm:inline' }"
        @click="customerManagerOpen = true"
      />
      <AppCsvExportButton
        :filename="igualacion ? 'igualaciones' : 'pedidos'"
        :columns="csvColumns"
        :fetch-all="fetchAllOrders"
        :disabled="loading"
      />
    </template>
    <template #mobile="{ rows }">
      <OrdersOrderListCards
        :orders="rows"
        :loading="false"
        :igualacion="igualacion"
        :internal="isInternalCustomersView"
        :return-to="returnTo"
        @open="openOrder"
      />
    </template>
    <template #overlays>
      <OrdersOrderListPreviewModal v-model:open="detailOpen" :order="selectedOrder" :return-to="returnTo" />
      <OrdersInternalOrderCustomersModal v-if="user?.role === 'admin'" v-model:open="customerManagerOpen" @saved="refresh()" />
      <OrdersInternalOrderTypeModal v-if="canCreateInternal" v-model:open="internalOrderTypeOpen" :return-to="returnTo" />
    </template>
  </ListLayout>
</template>

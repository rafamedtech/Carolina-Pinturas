<script setup lang="ts">
import { purchasePayablesTabs } from '~/utils/purchaseFormat'
import type { ListLayoutConfig } from '~/types/list'
import type { TableColumn } from '@nuxt/ui'
import { tableQueryField, tableQueryText, tableQueryBoolean, tableQueryPage } from '~/utils/tableQuery'
import type { PayableInvoiceView } from '~/types/purchases'
import { formatDate, mexicoToday } from '~/utils/datetime'
import type { PayablePeriod, PayableRow } from '~/utils/purchasePayables'
import { payableRows, inPayablePeriod, payableBalance, payableMoney, payableReference, payableTiming } from '~/utils/purchasePayables'

const { canWrite } = useAuth()
const { data, error, status: requestStatus, refresh } = useFetch<{ results: PayableInvoiceView[] }>('/api/purchases/payables', { lazy: true, server: false })
const paying = shallowRef(false)
const payingProvider = shallowRef<string>()
const creatingOpening = shallowRef(false)
const openingDetailId = shallowRef<string>()
const openingDetail = computed(() => allRows.value.find(row => row.id === openingDetailId.value))
const openingOpen = computed({ get: () => Boolean(openingDetailId.value), set: (value) => {
  if (!value) openingDetailId.value = undefined
} })
const page = shallowRef(1)
const status = shallowRef('pendiente')
const search = shallowRef('')
const grouped = shallowRef(false)
const currency = shallowRef<'MXN' | 'USD'>('MXN')
const period = shallowRef<PayablePeriod>('all')
const today = shallowRef(mexicoToday())
// Actualizar el corte si la pestaña permanece abierta durante el cambio de día.
useIntervalFn(() => {
  today.value = mexicoToday()
}, 60_000)
const { returnTo } = useTableQuery([
  tableQueryField('search', search, tableQueryText()),
  tableQueryField('status', status, tableQueryText('pendiente', ['all', 'pendiente', 'vencida', 'liquidada'])),
  tableQueryField('currency', currency, tableQueryText('MXN', ['MXN', 'USD'])),
  tableQueryField('period', period, tableQueryText('all', ['all', 'week', 'month', 'overdue'])),
  tableQueryField('grouped', grouped, tableQueryBoolean),
  tableQueryField('page', page, tableQueryPage)
], { page, resetOn: [search, status, grouped, currency, period] })
const loading = computed(() => ['idle', 'pending'].includes(requestStatus.value))
const allRows = computed(() => payableRows(data.value?.results ?? [], today.value))
const currencyRows = computed(() => allRows.value.filter(row => row.currencyCode === currency.value))
const rows = computed(() => {
  const query = search.value.trim().toLocaleLowerCase('es-MX')
  return currencyRows.value.filter(row =>
    (status.value === 'all' || (status.value === 'pendiente' ? row.balance > 0 : row.status === status.value))
    && inPayablePeriod(row, period.value, today.value)
    && `${row.providerName} ${payableReference(row)}`.toLocaleLowerCase('es-MX').includes(query))
})
const balance = computed(() => payableBalance(rows.value))
const NuxtLink = resolveComponent('NuxtLink')
function payablePath(row: PayableRow) {
  return row.orderId ? { path: `/compras/${row.orderId}`, query: { returnTo: returnTo.value } } : undefined
}
function payableLink(row: PayableRow, label: string, className: string, ariaLabel?: string) {
  const to = payablePath(row)
  if (to) return h(NuxtLink, { to, 'class': className, 'aria-label': ariaLabel }, () => label)
  return h('button', { 'type': 'button', 'class': `${className} text-left`, 'aria-label': ariaLabel, 'onClick': () => openDetail(row.id) }, label)
}
function openDetail(id: string) {
  openingDetailId.value = id
}
function payProvider(providerId?: string) {
  payingProvider.value = providerId
  paying.value = true
}

const columns: TableColumn<PayableRow>[] = [
  { accessorKey: 'folio', header: 'Factura / orden', cell: ({ row }) => payableLink(row.original, payableReference(row.original), 'font-medium text-highlighted underline decoration-muted underline-offset-4 hover:decoration-primary') },
  { accessorKey: 'providerName', header: 'Proveedor' },
  { accessorKey: 'dueDate', header: 'Vencimiento', cell: ({ row }) => h('div', [h('p', { class: 'tabular-nums' }, formatDate(row.original.dueDate)), h('p', { class: `mt-1 text-xs ${row.original.balance > 0 && row.original.daysUntilDue <= 0 ? 'text-error' : 'text-muted'}` }, payableTiming(row.original))]) },
  { accessorKey: 'amount', header: 'Importe', cell: ({ row }) => h('span', { class: 'tabular-nums' }, payableMoney(row.original.amount)) },
  { id: 'paid', accessorFn: row => row.amount - row.balance, header: 'Abonado', cell: ({ getValue }) => h('span', { class: 'tabular-nums text-muted' }, payableMoney(getValue<number>())) },
  { accessorKey: 'balance', header: 'Saldo pendiente', cell: ({ row }) => h('span', { class: 'font-semibold tabular-nums' }, `${payableMoney(row.original.balance)} ${row.original.currencyCode}`) },
  { id: 'actions', header: 'Gestión', cell: ({ row }) => payableLink(row.original, row.original.orderId ? 'Ver compra →' : 'Ver factura →', 'text-sm font-medium text-primary hover:underline', row.original.orderId ? `Ver compra OC-${row.original.orderFolio}, factura ${row.original.folio}` : `Ver factura de apertura ${row.original.folio}`) }
]
const filterValues = useListFilterBindings({ grouped })
const listConfig = computed<ListLayoutConfig>(() => ({
  id: 'purchase-payables', title: 'Cuentas por pagar', empty: 'Sin facturas para estos filtros. Cambia el periodo, la moneda o la búsqueda.',
  search: { placeholder: 'Buscar proveedor, factura u orden' },
  tabs: purchasePayablesTabs,
  filters: [{ key: 'grouped', label: 'Agrupar por proveedor', type: 'checkbox', defaultValue: false }],
  pagination: grouped.value ? undefined : { mode: 'client', label: 'facturas', pageSize: 25 }
}))
const periodLabels: Record<PayablePeriod, string> = { all: 'Todos los vencimientos', week: 'Por vencer esta semana', month: 'Por vencer este mes', overdue: 'Vencidas' }
function selectPeriod(value: PayablePeriod) {
  period.value = value
  status.value = 'pendiente'
}
function selectProvider(name: string) {
  search.value = name
  period.value = 'all'
  status.value = 'pendiente'
}
function clear() {
  period.value = 'all'
  currency.value = 'MXN'
}
// Los históricos liquidados no deben quedar ocultos por un filtro de vencimientos abiertos.
watch(status, (value) => {
  if (value !== 'pendiente') period.value = 'all'
})
</script>

<template>
  <ListLayout
    v-model:search="search"
    v-model:tab="status"
    v-model:filters="filterValues"
    v-model:page="page"
    :config="listConfig"
    :data="rows"
    :columns="columns"
    :loading="loading"
    :error="Boolean(error)"
    error-title="No se pudieron cargar las cuentas por pagar."
    :has-extra-filters="period !== 'all' || currency !== 'MXN'"
    @refresh="refresh()"
    @clear="clear"
  >
    <template #actions="{ close }">
      <UButton
        v-if="canWrite"
        label="Registrar abono"
        icon="i-lucide-banknote"
        @click="payProvider(); close()"
      />
      <UButton
        v-if="canWrite"
        label="Factura de apertura"
        icon="i-lucide-file-plus"
        color="neutral"
        variant="outline"
        @click="creatingOpening = true; close()"
      />
      <UButton
        to="/compras/estados-de-cuenta"
        label="Estados de cuenta"
        icon="i-lucide-file-check"
        color="neutral"
        variant="ghost"
      />
      <UButton
        to="/compras"
        label="Ver compras"
        icon="i-lucide-arrow-up-right"
        color="neutral"
        variant="ghost"
      />
      <USelect
        v-model="currency"
        :items="[{ label: 'Pesos · MXN', value: 'MXN' }, { label: 'Dólares · USD', value: 'USD' }]"
        aria-label="Moneda de cuentas por pagar"
        class="w-36 sm:w-44"
      />
    </template>
    <template #before>
      <PurchasesPayablesOverview
        :rows="currencyRows"
        :today="today"
        :currency="currency"
        :period="period"
        :loading="loading"
        :failed="Boolean(error)"
        @select="selectPeriod"
        @provider="selectProvider"
      />
      <div class="flex flex-wrap items-center justify-between gap-3 border-t border-default pt-5">
        <div>
          <h2 class="font-semibold">
            Detalle de facturas
          </h2><p class="mt-1 text-xs text-muted">
            {{ periodLabels[period] }} · Ordenadas por vencimiento, de más antiguo a más reciente
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-3">
          <UButton
            v-if="period !== 'all'"
            label="Quitar periodo"
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            @click="period = 'all'"
          />
          <span v-if="!loading && !error" class="text-sm tabular-nums">{{ rows.length }} {{ rows.length === 1 ? 'factura' : 'facturas' }} <span class="mx-2 text-muted">/</span> <strong>{{ payableMoney(balance) }} {{ currency }}</strong></span>
        </div>
      </div>
    </template>
    <template v-if="grouped" #content>
      <PurchasesPayablesProviders
        :rows="rows"
        :return-to="returnTo"
        :can-pay="canWrite"
        @pay="payProvider"
        @opening="openingDetailId = $event"
      />
    </template>
    <template #record="{ row }">
      <ListRecordCard
        :title="payableReference(row)"
        :to="payablePath(row)"
        :actionable="!row.orderId"
        :aria-label="row.orderId ? `Ver compra OC-${row.orderFolio}, factura ${row.folio}` : `Ver factura de apertura ${row.folio}`"
        :fields="[
          { label: 'Proveedor', value: row.providerName, fullWidth: true },
          { label: 'Vencimiento', value: formatDate(row.dueDate) },
          { label: 'Estado del vencimiento', value: payableTiming(row) },
          { label: 'Importe', value: payableMoney(row.amount) },
          { label: 'Abonado', value: payableMoney(row.amount - row.balance) }
        ]"
        summary-label="Saldo pendiente"
        :summary-value="`${payableMoney(row.balance)} ${row.currencyCode}`"
        @select="openingDetailId = row.id"
      />
    </template>
    <template #overlays>
      <PurchasesPayablePaymentModal
        v-model:open="paying"
        :rows="currencyRows"
        :currency="currency"
        :initial-provider-id="payingProvider"
        @saved="refresh()"
      />
      <PurchasesOpeningInvoiceModal v-model:open="creatingOpening" :currency="currency" @saved="currency = $event; refresh()" />
      <PurchasesOpeningInvoiceDetail v-model:open="openingOpen" :invoice="openingDetail" @saved="refresh()" />
    </template>
  </ListLayout>
</template>

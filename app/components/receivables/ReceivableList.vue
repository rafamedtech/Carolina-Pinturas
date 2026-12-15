<script setup lang="ts">
import { canManageReceivables } from '~/utils/roleAccess'
import type { TableColumn } from '@nuxt/ui'
import type { CsvColumn } from '@rafamedtech/nuxt-shared/utils'
import type { ListLayoutConfig } from '~/types/list'
import type { ReceivablePerson, ReceivableRow, ReceivablesResponse } from '#shared/types/receivables'
import { formatDate, mexicoToday } from '~/utils/datetime'
import { tableQueryField, tableQueryPage, tableQueryText } from '~/utils/tableQuery'
import { receivableBucketLabel, receivableMoney, receivableTabs, receivableTiming } from '~/utils/receivables'

const { user } = useAuth()
const mayRegisterReceipts = computed(() => canManageReceivables(user.value?.role))
const search = shallowRef('')
const status = shallowRef('open')
const asOf = shallowRef('')
const collectorId = shallowRef('all')
const currency = shallowRef<'MXN' | 'USD'>('MXN')
const page = shallowRef(1)
const receiptOpen = shallowRef(false)
const { returnTo } = useTableQuery([
  tableQueryField('search', search, tableQueryText()),
  tableQueryField('status', status, tableQueryText('open', ['open', 'all'])),
  tableQueryField('asOf', asOf, tableQueryText()),
  tableQueryField('collector', collectorId, tableQueryText('all')),
  tableQueryField('currency', currency, tableQueryText('MXN', ['MXN', 'USD'])),
  tableQueryField('page', page, tableQueryPage)
], { page, resetOn: [search, status, asOf, collectorId, currency] })

const { data, error, status: requestStatus, refresh } = useFetch<ReceivablesResponse>('/api/receivables', {
  server: false,
  lazy: true,
  query: {
    status,
    asOf: computed(() => asOf.value || undefined),
    collectorId: computed(() => collectorId.value === 'all' ? undefined : collectorId.value)
  }
})
const { data: people } = useFetch<{ results: ReceivablePerson[] }>('/api/receivables/people', {
  server: false,
  lazy: true,
  key: 'receivable-people',
  default: () => ({ results: [] })
})

const loading = computed(() => ['idle', 'pending'].includes(requestStatus.value))
const effectiveAsOf = computed(() => data.value?.asOf ?? (asOf.value || mexicoToday()))
const currencyRows = computed(() => (data.value?.results ?? []).filter(row => row.currencyCode === currency.value))
const rows = computed(() => {
  const query = search.value.trim().toLocaleLowerCase('es-MX')
  if (!query) return currencyRows.value
  return currencyRows.value.filter(row => `${row.customerName} ${row.orderNumber}`.toLocaleLowerCase('es-MX').includes(query))
})
const totals = computed(() => data.value?.totals.find(item => item.currencyCode === currency.value) ?? null)

const NuxtLink = resolveComponent('NuxtLink')
function orderPath(row: ReceivableRow) {
  return { path: `/ventas/${row.orderId}`, query: { returnTo: returnTo.value } }
}
function bucketColor(row: ReceivableRow) {
  if (row.balance <= 0) return 'success'
  if (row.bucket === 'no_credit') return 'warning'
  if (row.bucket === 'current') return 'neutral'
  return 'error'
}

const UBadge = resolveComponent('UBadge')
const columns: TableColumn<ReceivableRow>[] = [
  { accessorKey: 'orderNumber', header: 'Pedido', cell: ({ row }) => h(NuxtLink, { to: orderPath(row.original), class: 'font-medium text-highlighted underline decoration-muted underline-offset-4 hover:decoration-primary' }, () => row.original.orderNumber) },
  { accessorKey: 'customerName', header: 'Cliente' },
  { accessorKey: 'issueDate', header: 'Emisión', cell: ({ row }) => h('span', { class: 'tabular-nums' }, formatDate(row.original.issueDate)) },
  { id: 'dueDate', accessorFn: row => row.dueDate ?? '', header: 'Vencimiento', cell: ({ row }) => h('div', [
    h('p', { class: 'tabular-nums' }, row.original.dueDate ? formatDate(row.original.dueDate) : '—'),
    h('p', { class: `mt-1 text-xs ${(row.original.daysOverdue ?? 0) > 0 && row.original.balance > 0 ? 'text-error' : 'text-muted'}` }, receivableTiming(row.original))
  ]) },
  { id: 'collector', accessorFn: row => row.credit?.collector.name ?? '', header: 'Responsable', cell: ({ row }) => row.original.credit?.collector.name ?? '—' },
  { accessorKey: 'total', header: 'Total', cell: ({ row }) => h('span', { class: 'tabular-nums' }, receivableMoney(row.original.total)) },
  { accessorKey: 'paid', header: 'Cobrado', cell: ({ row }) => h('span', { class: 'tabular-nums text-muted' }, receivableMoney(row.original.paid)) },
  { accessorKey: 'balance', header: 'Saldo', cell: ({ row }) => h('span', { class: 'font-semibold tabular-nums' }, `${receivableMoney(row.original.balance)} ${row.original.currencyCode}`) },
  { id: 'bucket', accessorFn: row => row.bucket, header: 'Antigüedad', cell: ({ row }) => h(UBadge, { color: bucketColor(row.original), variant: 'subtle', label: row.original.balance > 0 ? receivableBucketLabel(row.original.bucket) : 'Liquidado' }) }
]

const csvColumns: CsvColumn<ReceivableRow>[] = [
  { key: 'orderNumber', label: 'Pedido', value: row => row.orderNumber },
  { key: 'customerName', label: 'Cliente', value: row => row.customerName },
  { key: 'issueDate', label: 'Emisión', value: row => formatDate(row.issueDate) },
  { key: 'dueDate', label: 'Vencimiento', value: row => row.dueDate ? formatDate(row.dueDate) : '' },
  { key: 'daysOverdue', label: 'Días vencido', value: row => row.daysOverdue ?? '' },
  { key: 'bucket', label: 'Antigüedad', value: row => receivableBucketLabel(row.bucket) },
  { key: 'authorizedBy', label: 'Autorizó', value: row => row.credit?.authorizedBy.name ?? '' },
  { key: 'collector', label: 'Responsable', value: row => row.credit?.collector.name ?? '' },
  { key: 'total', label: 'Total', value: row => row.total },
  { key: 'paid', label: 'Cobrado', value: row => row.paid },
  { key: 'balance', label: 'Saldo', value: row => row.balance },
  { key: 'currencyCode', label: 'Moneda', value: row => row.currencyCode }
]

const filterValues = useListFilterBindings({ asOf, collectorId })
const listConfig = computed<ListLayoutConfig>(() => ({
  id: 'receivables',
  title: 'Cobranza',
  empty: 'Sin pedidos por cobrar para estos filtros. Cambia la fecha, el responsable, la moneda o la búsqueda.',
  search: { placeholder: 'Buscar cliente o pedido' },
  tabs: receivableTabs,
  filters: [
    { key: 'asOf', label: 'Saldo al', type: 'date', defaultValue: '' },
    { key: 'collectorId', label: 'Responsable del cobro', type: 'select', defaultValue: 'all', items: [
      { label: 'Todos los responsables', value: 'all' },
      ...people.value.results.map(person => ({ label: person.name, value: person.id }))
    ] }
  ],
  pagination: { mode: 'client', label: 'pedidos', pageSize: 25 }
}))

function clear() {
  asOf.value = ''
  collectorId.value = 'all'
  currency.value = 'MXN'
}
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
    error-title="No se pudo cargar la cobranza."
    :has-extra-filters="Boolean(asOf) || collectorId !== 'all' || currency !== 'MXN'"
    @refresh="refresh()"
    @clear="clear"
  >
    <template #actions="{ close }">
      <UButton
        v-if="mayRegisterReceipts"
        label="Registrar cobro"
        icon="i-lucide-banknote"
        aria-label="Registrar cobro"
        :ui="{ label: 'hidden sm:inline' }"
        @click="receiptOpen = true; close()"
      />
      <AppCsvExportButton
        :filename="`cobranza-${currency}-${effectiveAsOf}`"
        :columns="csvColumns"
        :rows="rows"
        :disabled="loading"
      />
      <USelect
        v-model="currency"
        :items="[{ label: 'MXN', value: 'MXN' }, { label: 'USD', value: 'USD' }]"
        aria-label="Moneda de la cobranza"
        class="w-24"
      />
    </template>
    <template #before>
      <ReceivablesReceivableOverview
        :totals="totals"
        :as-of="effectiveAsOf"
        :currency="currency"
        :loading="loading"
        :failed="Boolean(error)"
      />
    </template>
    <template #record="{ row }">
      <ListRecordCard
        :title="row.orderNumber"
        :eyebrow="formatDate(row.issueDate)"
        :to="orderPath(row)"
        :aria-label="`Ver pedido ${row.orderNumber} de ${row.customerName}`"
        :fields="[
          { label: 'Cliente', value: row.customerName, fullWidth: true },
          { label: 'Vencimiento', value: row.dueDate ? formatDate(row.dueDate) : '—' },
          { label: 'Estado', value: receivableTiming(row) },
          { label: 'Responsable', value: row.credit?.collector.name ?? '—' },
          { label: 'Total', value: receivableMoney(row.total) }
        ]"
        summary-label="Saldo"
        :summary-value="`${receivableMoney(row.balance)} ${row.currencyCode}`"
      >
        <template #trailing>
          <UBadge
            :color="bucketColor(row)"
            variant="subtle"
            :label="row.balance > 0 ? receivableBucketLabel(row.bucket) : 'Liquidado'"
          />
        </template>
      </ListRecordCard>
    </template>
    <template #overlays>
      <ReceivablesReceiptModal
        v-if="mayRegisterReceipts"
        v-model:open="receiptOpen"
        :currency="currency"
        @saved="refresh()"
      />
    </template>
  </ListLayout>
</template>

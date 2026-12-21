<script setup lang="ts">
import type { CsvColumn } from '@rafamedtech/nuxt-shared/utils'
import type { ListLayoutConfig } from '~/types/list'
import type { OrderDateRange } from '~/types/orders'
import type { InternalExpenseCreateInput } from '#shared/schemas/internal-expense'
import type { InternalExpenseListResponse, InternalExpenseRecord } from '#shared/types/internal-expense'
import type { ExpenseCreateRequest, ExpenseKind } from '~/utils/expense'
import { EXPENSE_TABS, expenseCreateItems, formatMxn, internalExpenseProducts } from '~/utils/expense'
import { canWriteInternalExpenses } from '~/utils/roleAccess'
import { tableQueryField, tableQueryPage, tableQueryRange, tableQueryText } from '~/utils/tableQuery'

const tab = defineModel<string>('tab', { required: true })
const createRequest = defineModel<ExpenseCreateRequest | null>('createRequest', { default: null })
const emit = defineEmits<{ create: [kind: ExpenseKind] }>()

const { user, canWrite } = useAuth()
// Registrar y anular mueve existencias: solo admin y mostrador. Vendedor consulta.
const canWriteInternal = computed(() => canWrite.value && canWriteInternalExpenses(user.value?.role))
const toast = useToast()
const filter = shallowRef('')
const status = shallowRef('all')
const dateRange = shallowRef<OrderDateRange | null>(null)
const page = shallowRef(1)
const pageSize = 25
const addOpen = shallowRef(false)
const detailOpen = shallowRef(false)
const saving = shallowRef(false)
const voiding = shallowRef(false)
const submitError = shallowRef('')
const voidError = shallowRef('')
const selected = shallowRef<InternalExpenseRecord | null>(null)

// Claves propias (`gi_*`): cada pestaña de /gastos conserva sus filtros sin heredar los de la otra.
useTableQuery([
  tableQueryField('gi_search', filter, tableQueryText()),
  tableQueryField('gi_estado', status, tableQueryText('all', ['all', 'vigente', 'anulado'])),
  tableQueryRange(dateRange, 'gi_date_from', 'gi_date_to'),
  tableQueryField('gi_page', page, tableQueryPage)
], { page, resetOn: [filter, status, dateRange] })

const debouncedFilter = refDebounced(filter, 300)
const dateFrom = computed(() => dateRange.value?.start && dateRange.value?.end ? dateRange.value.start.toString() : undefined)
const dateTo = computed(() => dateRange.value?.start && dateRange.value?.end ? dateRange.value.end.toString() : undefined)
const listQuery = computed(() => ({
  search: debouncedFilter.value || undefined,
  status: status.value === 'all' ? undefined : status.value,
  date_from: dateFrom.value,
  date_to: dateTo.value
}))

const { data: catalog, status: fetchStatus, error, refresh } = useFetch<InternalExpenseListResponse>('/api/internal-expenses', {
  server: false,
  lazy: true,
  query: computed(() => ({ ...listQuery.value, page: page.value, page_size: pageSize })),
  default: () => ({ results: [], filteredTotal: 0, pagination: { page: 1, pageSize, totalResults: 0, totalPages: 0 } })
})
const loading = computed(() => fetchStatus.value === 'idle' || fetchStatus.value === 'pending')
const errorMessage = computed(() => apiErrorMessage(error.value) || 'No fue posible cargar los gastos internos.')
const { columns } = useInternalExpenseListTable()

const csvColumns: CsvColumn<InternalExpenseRecord>[] = [
  { key: 'folio', label: 'Folio', value: row => `GI-${row.folio}` },
  { key: 'date', label: 'Fecha', value: row => formatDate(row.date) },
  { key: 'reason', label: 'Motivo' },
  { key: 'products', label: 'Productos', value: row => internalExpenseProducts(row) },
  { key: 'warehouse', label: 'Almacén' },
  { key: 'status', label: 'Estado', value: row => row.status === 'anulado' ? 'Anulado' : 'Vigente' },
  { key: 'createdBy', label: 'Registró', value: row => row.createdBy.name },
  { key: 'totalCost', label: 'Costo MXN', value: row => row.totalCost ?? '' }
]
function fetchAllInternalExpenses() {
  return fetchAllPages<InternalExpenseRecord>('/api/internal-expenses', listQuery.value)
}

watch(createRequest, (request) => {
  if (request?.kind !== 'internos') return
  createRequest.value = null
  openAdd()
}, { immediate: true })

function openAdd() {
  if (!canWriteInternal.value) return
  submitError.value = ''
  addOpen.value = true
}

function openDetail(expense: InternalExpenseRecord) {
  selected.value = expense
  voidError.value = ''
  detailOpen.value = true
}

function messageOf(caught: unknown) {
  const fetchError = caught as { data?: { statusMessage?: string }, message?: string }
  return fetchError.data?.statusMessage || fetchError.message || 'Intenta nuevamente.'
}

async function createExpense(input: InternalExpenseCreateInput) {
  if (saving.value) return
  saving.value = true
  submitError.value = ''
  try {
    const expense = await $fetch<InternalExpenseRecord>('/api/internal-expenses', { method: 'POST', body: input })
    addOpen.value = false
    toast.add({
      title: 'Gasto interno registrado',
      description: `GI-${expense.folio}: se descontó del inventario${expense.totalCost === null ? '' : ` por ${formatMxn(expense.totalCost)}`}.`,
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
    if (page.value === 1) await refresh()
    else page.value = 1
  } catch (caught) {
    submitError.value = messageOf(caught)
  } finally {
    saving.value = false
  }
}

async function voidExpense(reason: string) {
  if (!selected.value || voiding.value) return
  voiding.value = true
  voidError.value = ''
  try {
    const expense = await $fetch<InternalExpenseRecord>(`/api/internal-expenses/${selected.value.id}/void`, {
      method: 'POST',
      body: { requestId: crypto.randomUUID(), reason }
    })
    selected.value = expense
    detailOpen.value = false
    toast.add({ title: 'Gasto interno anulado', description: `GI-${expense.folio}: la existencia regresó al almacén.`, color: 'success', icon: 'i-lucide-circle-check' })
    await refresh()
  } catch (caught) {
    voidError.value = messageOf(caught)
  } finally {
    voiding.value = false
  }
}

const filterValues = useListFilterBindings({ status })
const listConfig = computed<ListLayoutConfig>(() => ({
  id: 'internal-expenses',
  title: 'Gastos',
  empty: 'No hay gastos internos para mostrar.',
  search: { placeholder: 'Buscar folio, motivo o producto' },
  dateFilter: { subject: 'gastos internos' },
  filters: [
    { key: 'status', label: 'Estado', type: 'select', defaultValue: 'all', items: [{ label: 'Todos', value: 'all' }, { label: 'Vigentes', value: 'vigente' }, { label: 'Anulados', value: 'anulado' }] }
  ],
  tabs: EXPENSE_TABS,
  tabsLabel: 'Tipo de gasto',
  create: canWrite.value ? { label: 'Agregar gasto', items: expenseCreateItems(kind => emit('create', kind), canWriteInternal.value) } : undefined,
  pagination: { mode: 'server', label: 'gastos internos', totalLabel: 'Costo vigente:', pageSize }
}))
</script>

<template>
  <ListLayout
    v-model:search="filter"
    v-model:date-range="dateRange"
    v-model:filters="filterValues"
    v-model:page="page"
    v-model:tab="tab"
    :config="listConfig"
    :data="catalog.results"
    :columns="columns"
    :loading="loading"
    :error="Boolean(error)"
    error-title="Gastos internos no disponibles"
    :error-message="errorMessage"
    :total-results="catalog.pagination.totalResults"
    :filtered-total="catalog.filteredTotal ?? undefined"
    :on-select="(_event, row) => openDetail(row.original)"
    @refresh="refresh()"
  >
    <template #actions>
      <AppCsvExportButton
        filename="gastos-internos"
        :columns="csvColumns"
        :fetch-all="fetchAllInternalExpenses"
        :disabled="loading"
      />
    </template>
    <template #mobile="{ rows }">
      <ExpensesInternalExpenseListCards :expenses="rows" @select="openDetail" />
    </template>
    <template #overlays>
      <ExpensesInternalExpenseAddModal
        v-if="canWriteInternal"
        v-model:open="addOpen"
        :saving="saving"
        :submit-error="submitError"
        @submit="createExpense"
      />
      <ExpensesInternalExpenseDetailModal
        v-model:open="detailOpen"
        :expense="selected"
        :can-void="canWriteInternal"
        :voiding="voiding"
        :submit-error="voidError"
        @void="voidExpense"
      />
    </template>
  </ListLayout>
</template>

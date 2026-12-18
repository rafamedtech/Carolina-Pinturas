<script setup lang="ts">
import { h } from 'vue'
import { UBadge } from '#components'
import type { ListLayoutConfig } from '~/types/list'
import { tableQueryField, tableQueryText, tableQueryPage } from '~/utils/tableQuery'
import type { TableColumn, TableRow } from '@nuxt/ui'
import type { SiigoCustomer } from '~/types/siigo'
import type { CsvColumn } from '@rafamedtech/nuxt-shared/utils'
import { customerCatalogTabs, customerCatalogRoles, customerCatalogRoleLabel, addCustomerToCatalog, filterCustomerCatalog } from '~/utils/customerCatalog'
import { customerTypology, customerTypologyLabel, CUSTOMER_TYPOLOGY_COLORS } from '~/utils/customerTypology'

const filter = shallowRef('')
const view = shallowRef('all')
const page = shallowRef(1)
const pageSize = 25
const { returnTo } = useTableQuery([
  tableQueryField('search', filter, tableQueryText()),
  tableQueryField('view', view, tableQueryText('all', customerCatalogTabs.map(tab => tab.value))),
  tableQueryField('page', page, tableQueryPage)
], { page, resetOn: [filter, view] })
const router = useRouter()
const toast = useToast()
const { canWrite } = useAuth()
const {
  data,
  status,
  error,
  refreshing,
  refresh
} = useCustomersCatalog()

const createOpen = shallowRef(false)

function onCustomerCreated(customer: SiigoCustomer) {
  data.value = addCustomerToCatalog(data.value, customer)
}

const loading = computed(() => ['idle', 'pending'].includes(status.value))
const records = computed(() => filterCustomerCatalog(data.value?.results || [], view.value, filter.value))

const csvColumns: CsvColumn<SiigoCustomer>[] = [
  { key: 'rfc_id', label: 'RFC', value: row => row.rfc_id || '' },
  { key: 'name', label: 'Nombre', value: row => row.name?.filter(Boolean).join(' ') || '' },
  { key: 'commercial_name', label: 'Alias', value: row => row.commercial_name || '' },
  { key: 'role', label: 'Rol', value: customerCatalogRoleLabel },
  { key: 'typology', label: 'Tipo', value: customerTypologyLabel },
  { key: 'requires_invoice', label: 'Requiere factura', value: row => row.internal?.requires_invoice === true ? 'Sí' : 'No' },
  { key: 'email', label: 'Correo', value: row => row.contacts?.[0]?.email || '' },
  { key: 'phone', label: 'Teléfono', value: row => row.phones?.map(phone => phone.number).filter(Boolean).join(', ') || '' },
  { key: 'active', label: 'Estado', value: row => row.active === false ? 'Inactivo' : 'Activo' }
]

const columns = computed<TableColumn<SiigoCustomer>[]>(() => [{
  accessorKey: 'rfc_id',
  header: 'RFC',
  cell: ({ row }) => row.getValue('rfc_id') || '—'
}, {
  id: 'name',
  accessorFn: row => row.name?.filter(Boolean).join(' '),
  header: 'Nombre',
  cell: ({ row }) => row.original.name?.filter(Boolean).join(' ') || '—'
}, {
  id: 'commercial_name',
  accessorFn: row => row.commercial_name,
  header: 'Alias',
  cell: ({ row }) => row.original.commercial_name || '—'
}, {
  id: 'role',
  accessorFn: customerCatalogRoleLabel,
  header: 'Rol',
  cell: ({ row }) => customerCatalogRoleLabel(row.original)
}, {
  id: 'typology',
  accessorFn: customerTypologyLabel,
  header: 'Tipo',
  cell: ({ row }) => {
    const typology = customerTypology(row.original)
    return typology
      ? h(UBadge, { color: CUSTOMER_TYPOLOGY_COLORS[typology], variant: 'subtle' }, () => customerTypologyLabel(row.original))
      : '—'
  }
}, {
  id: 'email',
  accessorFn: row => row.contacts?.[0]?.email,
  header: 'Correo',
  cell: ({ row }) => row.original.contacts?.[0]?.email || '—'
}, {
  id: 'phone',
  accessorFn: row => row.phones?.map(phone => phone.number).filter(Boolean).join(', '),
  header: 'Teléfono',
  cell: ({ row }) => row.original.phones?.map(phone => phone.number).filter(Boolean).join(', ') || '—'
}, {
  accessorKey: 'active',
  header: 'Estado',
  cell: ({ row }) => row.getValue('active') === false ? 'Inactivo' : 'Activo'
}])

const message = computed(() =>
  error.value?.data?.statusMessage || 'No fue posible cargar los clientes y proveedores.'
)

function recordPath(record: SiigoCustomer) {
  const roles = customerCatalogRoles(record)
  return {
    path: `${view.value === 'proveedores' || (!roles.customer && roles.supplier) ? '/proveedores' : '/clientes'}/${encodeURIComponent(record.id)}`,
    query: { returnTo: returnTo.value }
  }
}

function openRecord(_: Event, row: TableRow<SiigoCustomer>) {
  router.push(recordPath(row.original))
}

async function reloadRecords() {
  try {
    await refresh()
    toast.add({
      title: 'Clientes y proveedores actualizados',
      description: 'La información se volvió a consultar directamente en Siigo.',
      color: 'success'
    })
  } catch (refreshError: unknown) {
    toast.add({
      title: 'No se pudo consultar Siigo',
      description: (refreshError as { data?: { statusMessage?: string } }).data?.statusMessage
        || 'Intenta nuevamente.',
      color: 'error'
    })
  }
}
const listConfig = computed<ListLayoutConfig>(() => ({
  id: 'customers',
  title: 'Clientes y proveedores',
  empty: 'No hay registros que coincidan con esta vista y búsqueda.',
  search: { placeholder: 'Buscar por nombre, RFC o correo' },
  tabs: customerCatalogTabs,
  create: canWrite.value
    ? { label: 'Nuevo registro', icon: 'i-lucide-user-plus' }
    : undefined,
  pagination: { mode: 'client', label: 'registros', pageSize }
}))
</script>

<template>
  <ListLayout
    v-model:search="filter"
    v-model:page="page"
    v-model:tab="view"
    :config="listConfig"
    :data="records"
    :columns="columns"
    :loading="loading || refreshing"
    :error="Boolean(error)"
    :error-message="message"
    @refresh="reloadRecords"
    @create="createOpen = true"
    @select="openRecord"
  >
    <template #actions>
      <AppCsvExportButton
        :filename="view === 'all' ? 'clientes-y-proveedores' : view"
        :columns="csvColumns"
        :rows="records"
        :disabled="loading"
      />
    </template>
    <template #overlays>
      <CustomersCustomerCreateModal
        v-model:open="createOpen"
        :customers="data?.results"
        @created="onCustomerCreated"
      />
    </template>
    <template #record="{ row }">
      <ListRecordCard
        :title="row.name?.filter(Boolean).join(' ') || '—'"
        :eyebrow="row.rfc_id || undefined"
        :to="recordPath(row)"
        :fields="[
          { label: 'Alias', value: row.commercial_name, fullWidth: true },
          { label: 'Rol', value: customerCatalogRoleLabel(row) },
          { label: 'Tipo', value: customerTypologyLabel(row) },
          { label: 'Correo', value: row.contacts?.[0]?.email, fullWidth: true },
          { label: 'Teléfono', value: row.phones?.map(phone => phone.number).filter(Boolean).join(', '), fullWidth: true }
        ]"
      >
        <template #trailing>
          <UBadge :color="row.active === false ? 'neutral' : 'success'" variant="subtle">
            {{ row.active === false ? 'Inactivo' : 'Activo' }}
          </UBadge>
        </template>
      </ListRecordCard>
    </template>
  </ListLayout>
</template>

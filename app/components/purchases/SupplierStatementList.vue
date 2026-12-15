<script setup lang="ts">
import { h, resolveComponent } from 'vue'
import type { TableColumn } from '@nuxt/ui'
import { readApiErrorMessage } from '@rafamedtech/nuxt-shared/utils'
import type { ListLayoutConfig } from '~/types/list'
import type { SupplierStatementSummary } from '~/types/purchases'
import { formatDate, mexicoToday } from '~/utils/datetime'
import { purchaseMoney } from '~/utils/purchaseFormat'

const { canWrite } = useAuth()
const toast = useToast()
const { data, error, status, refresh } = useFetch<{ results: SupplierStatementSummary[] }>('/api/purchases/statements', { lazy: true, server: false })
const loading = computed(() => ['idle', 'pending'].includes(status.value))
const search = shallowRef('')
const rows = computed(() => {
  const query = search.value.trim().toLocaleLowerCase('es-MX')
  return (data.value?.results ?? []).filter(row => `${row.providerName} ${row.reference ?? ''}`.toLocaleLowerCase('es-MX').includes(query))
})
const NuxtLink = resolveComponent('NuxtLink')
const UBadge = resolveComponent('UBadge')
const path = (row: SupplierStatementSummary) => `/compras/estados-de-cuenta/${row.id}`
const columns: TableColumn<SupplierStatementSummary>[] = [
  { accessorKey: 'statementDate', header: 'Corte', cell: ({ row }) => h(NuxtLink, { to: path(row.original), class: 'font-medium text-highlighted underline decoration-muted underline-offset-4 hover:decoration-primary tabular-nums' }, () => formatDate(row.original.statementDate)) },
  { accessorKey: 'providerName', header: 'Proveedor' },
  { accessorKey: 'reference', header: 'Referencia', cell: ({ row }) => row.original.reference || '—' },
  { accessorKey: 'providerBalance', header: 'Saldo del proveedor', cell: ({ row }) => h('span', { class: 'tabular-nums' }, purchaseMoney(row.original.providerBalance, row.original.currencyCode)) },
  { id: 'status', header: 'Estado', cell: ({ row }) => row.original.voidedAt ? h(UBadge, { label: 'Anulado', color: 'neutral', variant: 'subtle' }) : h(UBadge, { label: 'Vigente', color: 'success', variant: 'subtle' }) }
]
const listConfig = computed<ListLayoutConfig>(() => ({
  id: 'supplier-statements', title: 'Estados de cuenta de proveedores', empty: 'Sin estados de cuenta. Registra el saldo que reporta el proveedor para conciliarlo.',
  search: { placeholder: 'Buscar proveedor o referencia' },
  pagination: { mode: 'client', label: 'estados de cuenta', pageSize: 25 }
}))
const page = shallowRef(1)

const creating = shallowRef(false)
const busy = shallowRef(false)
const formError = shallowRef('')
const form = reactive({ providerId: '', currencyCode: 'MXN' as 'MXN' | 'USD', statementDate: mexicoToday(), providerBalance: 0, reference: '', notes: '' })
watch(creating, (value) => {
  if (!value) return
  Object.assign(form, { providerId: '', currencyCode: 'MXN', statementDate: mexicoToday(), providerBalance: 0, reference: '', notes: '' })
  formError.value = ''
})
async function create() {
  if (!form.providerId || busy.value) return
  busy.value = true
  formError.value = ''
  try {
    const { id } = await $fetch<{ id: string }>('/api/purchases/statements', { method: 'POST', body: form })
    toast.add({ title: 'Estado de cuenta registrado', color: 'success' })
    creating.value = false
    await navigateTo(`/compras/estados-de-cuenta/${id}`)
  } catch (e) {
    formError.value = readApiErrorMessage(e, ['data.statusMessage']) || 'No se pudo registrar el estado de cuenta.'
  } finally { busy.value = false }
}
</script>

<template>
  <ListLayout
    v-model:search="search"
    v-model:page="page"
    :config="listConfig"
    :data="rows"
    :columns="columns"
    :loading="loading"
    :error="Boolean(error)"
    error-title="No se pudieron cargar los estados de cuenta."
    @refresh="refresh()"
  >
    <template #actions="{ close }">
      <UButton
        v-if="canWrite"
        label="Nuevo estado de cuenta"
        icon="i-lucide-file-plus"
        @click="creating = true; close()"
      />
      <UButton
        to="/compras/cuentas-por-pagar"
        label="Cuentas por pagar"
        icon="i-lucide-wallet"
        color="neutral"
        variant="outline"
        :ui="{ label: 'hidden sm:inline' }"
      />
    </template>
    <template #record="{ row }">
      <ListRecordCard
        :title="row.providerName"
        :to="path(row)"
        :fields="[
          { label: 'Corte', value: formatDate(row.statementDate) },
          { label: 'Referencia', value: row.reference || '—' },
          { label: 'Estado', value: row.voidedAt ? 'Anulado' : 'Vigente' }
        ]"
        summary-label="Saldo del proveedor"
        :summary-value="purchaseMoney(row.providerBalance, row.currencyCode)"
      />
    </template>
    <template #overlays>
      <UModal v-model:open="creating" title="Nuevo estado de cuenta" description="Captura el saldo final del PDF del proveedor; después marcas cada factura y abono.">
        <template #body>
          <form id="supplier-statement" class="grid gap-4 sm:grid-cols-2" @submit.prevent="create">
            <UFormField label="Proveedor" required class="sm:col-span-2">
              <PurchasesPayableSupplierSelect v-model="form.providerId" />
            </UFormField>
            <UFormField label="Fecha de corte">
              <PurchasesPurchaseDate v-model="form.statementDate" />
            </UFormField>
            <UFormField label="Moneda">
              <USelect v-model="form.currencyCode" :items="[{ label: 'Pesos · MXN', value: 'MXN' }, { label: 'Dólares · USD', value: 'USD' }]" class="w-full" />
            </UFormField>
            <UFormField :label="`Saldo según el proveedor (${form.currencyCode})`" hint="Negativo si queda a favor" class="sm:col-span-2">
              <UInputNumber
                v-model="form.providerBalance"
                :step="0.01"
                :step-snapping="false"
                :format-options="{ minimumFractionDigits: 2, maximumFractionDigits: 2 }"
                :increment="false"
                :decrement="false"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Referencia" hint="Opcional">
              <UInput v-model="form.reference" :maxlength="120" class="w-full" />
            </UFormField>
            <UFormField label="Notas" hint="Opcional" class="sm:col-span-2">
              <UTextarea
                v-model="form.notes"
                :maxlength="2000"
                :rows="2"
                class="w-full"
              />
            </UFormField>
            <UAlert
              v-if="formError"
              :title="formError"
              color="error"
              variant="subtle"
              icon="i-lucide-circle-alert"
              class="sm:col-span-2"
            />
          </form>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton
              label="Cancelar"
              color="neutral"
              variant="outline"
              :disabled="busy"
              @click="creating = false"
            />
            <UButton
              type="submit"
              form="supplier-statement"
              label="Registrar"
              icon="i-lucide-save"
              :loading="busy"
              :disabled="!form.providerId || !form.statementDate"
            />
          </div>
        </template>
      </UModal>
    </template>
  </ListLayout>
</template>

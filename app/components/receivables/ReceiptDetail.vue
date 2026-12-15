<script setup lang="ts">
import { canManageReceivables } from '~/utils/roleAccess'
import type { TableColumn } from '@nuxt/ui'
import { readApiErrorMessage } from '@rafamedtech/nuxt-shared/utils'
import type { ReceiptApplicationView, ReceiptView } from '#shared/types/receivables'
import { formatDate, formatDateTime } from '~/utils/datetime'
import { paymentMethodLabel } from '~/utils/orderPayment'
import { receivableMoney } from '~/utils/receivables'

const props = defineProps<{ receiptId: string }>()
const { user } = useAuth()
const toast = useToast()
const { data: receipt, error: loadError, status: loadStatus, refresh } = useFetch<ReceiptView>(
  () => `/api/receivables/receipts/${encodeURIComponent(props.receiptId)}`,
  { lazy: true, server: false }
)
// `idle` cuenta como carga: SSR no pide (`server: false`) y así coincide con la hidratación.
const loading = computed(() => ['idle', 'pending'].includes(loadStatus.value))
const mayVoid = computed(() => canManageReceivables(user.value?.role) && receipt.value && !receipt.value.voidedAt)
const voidOpen = shallowRef(false)
const voiding = shallowRef(false)
const voidError = shallowRef('')
const voidReason = shallowRef('')
const money = (value: number) => `${receivableMoney(value)} ${receipt.value?.currencyCode ?? ''}`.trim()

const fields = computed(() => {
  const value = receipt.value
  if (!value) return []
  return [
    { key: 'customer', label: 'Cliente', value: value.customerName, fullWidth: true },
    { key: 'date', label: 'Fecha del cobro', value: formatDate(value.date) },
    { key: 'amount', label: 'Importe', value: money(value.amount) },
    { key: 'method', label: 'Forma de pago', value: paymentMethodLabel(value.paymentMethod) },
    { key: 'reference', label: 'Referencia', value: value.reference },
    { key: 'createdBy', label: 'Registró', value: `${value.createdByName} · ${formatDateTime(value.createdAt)}` },
    { key: 'observations', label: 'Observaciones', value: value.observations, fullWidth: true }
  ]
})

const NuxtLink = resolveComponent('NuxtLink')
const columns: TableColumn<ReceiptApplicationView>[] = [
  { accessorKey: 'orderNumber', header: 'Pedido', cell: ({ row }) => h(NuxtLink, { to: `/ventas/${row.original.orderId}`, class: 'font-medium text-highlighted underline decoration-muted underline-offset-4 hover:decoration-primary' }, () => row.original.orderNumber) },
  { accessorKey: 'amount', header: 'Importe aplicado', cell: ({ row }) => h('span', { class: `tabular-nums ${row.original.voidedAt ? 'text-muted line-through' : ''}` }, [money(row.original.amount), row.original.voidedAt ? h('span', { class: 'sr-only' }, ' (anulado)') : null]) }
]

async function voidReceipt() {
  const reason = voidReason.value.trim()
  if (!receipt.value || voiding.value || reason.length < 3) return
  voiding.value = true
  voidError.value = ''
  try {
    receipt.value = await $fetch<ReceiptView>(`/api/receivables/receipts/${encodeURIComponent(receipt.value.id)}/void`, { method: 'POST', body: { reason } })
    voidOpen.value = false
    toast.add({ title: 'Cobro anulado', description: 'Los pedidos recuperaron su saldo.', color: 'success', icon: 'i-lucide-circle-check' })
  } catch (e) {
    voidError.value = readApiErrorMessage(e, ['data.statusMessage']) || 'No se pudo anular el cobro.'
  } finally {
    voiding.value = false
  }
}
watch(voidOpen, (value) => {
  if (!value) return
  voidError.value = ''
  voidReason.value = ''
})
</script>

<template>
  <UDashboardPanel id="receivable-receipt">
    <template #header>
      <DashboardNavbar :title="receipt ? `Cobro · ${receipt.customerName}` : 'Cobro'">
        <template #leading>
          <UButton
            to="/cobranza"
            icon="i-lucide-arrow-left"
            color="neutral"
            variant="ghost"
            aria-label="Volver a cobranza"
          />
        </template>
        <template #trailing>
          <UBadge
            v-if="receipt?.voidedAt"
            label="Anulado"
            color="neutral"
            variant="subtle"
          />
        </template>
        <template #right="{ close }">
          <UButton
            label="Actualizar"
            icon="i-lucide-refresh-cw"
            color="neutral"
            variant="ghost"
            :ui="{ label: 'hidden sm:inline' }"
            :loading="loading"
            @click="refresh()"
          />
          <UButton
            v-if="mayVoid"
            label="Anular"
            icon="i-lucide-ban"
            color="error"
            variant="ghost"
            :ui="{ label: 'hidden sm:inline' }"
            @click="voidOpen = true; close()"
          />
        </template>
      </DashboardNavbar>
      <DetailBreadcrumbs
        :items="[
          { label: 'Cobranza', icon: 'i-lucide-hand-coins', to: '/cobranza' },
          { label: receipt ? `Cobro del ${formatDate(receipt.date)}` : 'Cobro' }
        ]"
      />
    </template>

    <template #body>
      <ListLoading v-if="!receipt && loading" label="Cargando cobro…" />
      <UAlert
        v-if="loadError"
        title="No se pudo cargar el cobro."
        :description="loadError.data?.statusMessage"
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
      />
      <div v-if="receipt" class="flex flex-col gap-4">
        <UAlert
          v-if="receipt.voidedAt"
          :title="`Anulado: “${receipt.voidReason}”`"
          :description="`${receipt.voidedByEmail} · ${formatDateTime(receipt.voidedAt)}. Sus pagos ya no cuentan en el saldo de los pedidos.`"
          color="neutral"
          variant="subtle"
          icon="i-lucide-ban"
        />
        <div class="grid gap-4 lg:grid-cols-2">
          <DetailCard title="Cobro" icon="i-lucide-banknote">
            <DetailFields :fields="fields" />
          </DetailCard>
          <DetailCard title="Pedidos pagados" icon="i-lucide-shopping-bag">
            <DetailTable
              :data="receipt.applications"
              :columns="columns"
              :get-row-id="row => row.paymentId"
              empty="Este cobro no tiene pedidos."
            >
              <template #record="{ row }">
                <ListRecordCard
                  :title="row.orderNumber"
                  :to="`/ventas/${row.orderId}`"
                  :aria-label="`Ver pedido ${row.orderNumber}`"
                  summary-label="Importe aplicado"
                  :summary-value="row.voidedAt ? `${money(row.amount)} · anulado` : money(row.amount)"
                />
              </template>
            </DetailTable>
          </DetailCard>
        </div>
      </div>
      <DestructiveConfirmModal
        v-model:open="voidOpen"
        title="Anular cobro"
        description="Se anulan todos sus pagos y cada pedido recupera su saldo. El cobro se conserva con su motivo."
        cancel-label="Conservar cobro"
        confirm-label="Anular cobro"
        confirm-icon="i-lucide-ban"
        :loading="voiding"
        :error="voidError"
        :confirm-disabled="voidReason.trim().length < 3"
        @confirm="voidReceipt"
      >
        <template v-if="receipt" #context>
          <UAlert
            color="warning"
            variant="subtle"
            icon="i-lucide-triangle-alert"
            title="¿Seguro que deseas anular este cobro?"
            :description="`${money(receipt.amount)} · ${receipt.customerName} · ${receipt.applications.length} ${receipt.applications.length === 1 ? 'pedido' : 'pedidos'}`"
          />
        </template>
        <template #reason="{ loading: confirming }">
          <UFormField label="Motivo" required hint="Mínimo 3 caracteres">
            <UTextarea
              v-model="voidReason"
              :maxlength="1000"
              :rows="3"
              :disabled="confirming"
              :ui="{ base: 'resize-none' }"
              class="w-full"
            />
          </UFormField>
        </template>
      </DestructiveConfirmModal>
    </template>
  </UDashboardPanel>
</template>

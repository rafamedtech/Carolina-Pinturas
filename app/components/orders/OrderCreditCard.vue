<script setup lang="ts">
import { canManageReceivables } from '~/utils/roleAccess'
import { createCurrencyFormatter } from '@rafamedtech/nuxt-shared/utils'
import type { OrderCreditContext } from '#shared/types/receivables'
import { formatDate, mexicoToday } from '~/utils/datetime'
import { daysBetween } from '#shared/utils/receivables'
import { receivableTiming } from '~/utils/receivables'

const props = defineProps<{ orderId: string, version: number }>()
const emit = defineEmits<{ saved: [] }>()
const { user } = useAuth()
const mayEdit = computed(() => canManageReceivables(user.value?.role))
const editing = shallowRef(false)

const { data: context, status, error, refresh } = useFetch<OrderCreditContext>(
  () => `/api/orders/${encodeURIComponent(props.orderId)}/credit`,
  { server: false, lazy: true, key: `order-credit-${props.orderId}` }
)
// Pagos, partidas o estado cambian la versión del pedido y el saldo.
watch(() => props.version, () => refresh())

const delivered = computed(() => ['entregado', 'facturado'].includes(context.value?.statusKey ?? ''))
const visible = computed(() => {
  const value = context.value
  if (!value || ['borrador', 'cancelado'].includes(value.statusKey)) return false
  return Boolean(value.credit) || (value.balance > 0 && (delivered.value || mayEdit.value))
})
const money = computed(() => createCurrencyFormatter(context.value?.currencyCode || 'MXN'))
const timing = computed(() => {
  const credit = context.value?.credit
  if (!credit || !context.value || context.value.balance <= 0) return null
  const daysOverdue = daysBetween(credit.dueDate, mexicoToday())
  const label = receivableTiming({ balance: context.value.balance, daysOverdue, credit })
  return { label, color: daysOverdue > 0 ? 'error' as const : daysOverdue === 0 ? 'warning' as const : 'neutral' as const }
})
const fields = computed(() => {
  const value = context.value
  if (!value?.credit) return []
  return [
    { key: 'authorizedBy', label: 'Autorizó', value: value.credit.authorizedBy.name },
    { key: 'collector', label: 'Responsable del cobro', value: value.credit.collector.name },
    { key: 'issueDate', label: 'Emisión', value: formatDate(value.credit.issueDate) },
    { key: 'dueDate', label: 'Vencimiento', value: formatDate(value.credit.dueDate) },
    { key: 'balance', label: 'Saldo', value: money.value.format(value.balance) },
    { key: 'notes', label: 'Notas', value: value.credit.notes, fullWidth: true }
  ]
})

// Guardar el crédito no cambia la versión del pedido: se recarga aquí.
async function onSaved() {
  await refresh()
  emit('saved')
}
</script>

<template>
  <DetailCard
    v-if="visible || (status === 'error' && error)"
    title="Crédito y cobranza"
    icon="i-lucide-handshake"
  >
    <UAlert
      v-if="error"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      title="No fue posible cargar el crédito"
      :description="error.statusMessage || 'Intenta de nuevo.'"
      :actions="[{ label: 'Reintentar', icon: 'i-lucide-refresh-cw', color: 'neutral', variant: 'outline', onClick: () => { void refresh() } }]"
    />
    <template v-else-if="context">
      <template v-if="context.credit">
        <div v-if="timing" class="mb-3">
          <UBadge :color="timing.color" variant="subtle" :label="timing.label" />
        </div>
        <DetailFields :fields="fields" />
      </template>
      <UAlert
        v-else
        :color="delivered ? 'warning' : 'neutral'"
        variant="subtle"
        icon="i-lucide-wallet"
        :title="delivered ? 'Saldo sin crédito' : 'Sin crédito'"
        :description="`Saldo pendiente ${money.format(context.balance)}. ${delivered ? 'Registra quién autorizó el crédito y quién sigue el cobro.' : 'Puedes registrar el crédito antes de la entrega.'}`"
      />
      <div v-if="mayEdit" class="mt-4 flex justify-end">
        <AppButton
          :intent="context.credit ? 'secondary' : 'primary'"
          :label="context.credit ? 'Editar crédito' : 'Registrar crédito'"
          :icon="context.credit ? 'i-lucide-pencil' : 'i-lucide-plus'"
          size="sm"
          @click="editing = true"
        />
      </div>
      <OrdersOrderCreditModal
        v-if="mayEdit"
        v-model:open="editing"
        :context="context"
        @saved="onSaved"
      />
    </template>
  </DetailCard>
</template>

<script setup lang="ts">
import { createCurrencyFormatter, readApiErrorMessage } from '@rafamedtech/nuxt-shared/utils'
import type { OrderPayment } from '~/types/siigo-payments'
import { paymentMethodLabel } from '~/utils/orderPayment'
import { formatDate } from '~/utils/datetime'

const props = defineProps<{
  orderId: string
  payment: OrderPayment
}>()

const emit = defineEmits<{
  voided: [payment: OrderPayment]
}>()

const open = defineModel<boolean>('open', { required: true })
const voiding = shallowRef(false)
const reason = shallowRef('')
const errorMessage = ref('')
const toast = useToast()

watch(open, (value) => {
  if (!value) return
  errorMessage.value = ''
  reason.value = ''
})

const currency = computed(() => createCurrencyFormatter(props.payment.currencyCode))

async function voidPayment() {
  if (voiding.value || reason.value.trim().length < 3) return
  voiding.value = true
  errorMessage.value = ''

  try {
    const payment = await $fetch<OrderPayment>(
      `/api/orders/${encodeURIComponent(props.orderId)}/payments/${encodeURIComponent(props.payment.id)}/void`,
      { method: 'POST', body: { reason: reason.value.trim() } }
    )
    open.value = false
    emit('voided', payment)
    toast.add({
      title: 'Pago anulado',
      description: 'El saldo y el estado de pago del pedido fueron actualizados.',
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
  } catch (fetchError: unknown) {
    errorMessage.value = readApiErrorMessage(fetchError) || 'No se pudo anular el pago. Intenta de nuevo.'
  } finally {
    voiding.value = false
  }
}
</script>

<template>
  <DestructiveConfirmModal
    v-model:open="open"
    title="Anular pago"
    description="El pago deja de contar en el saldo del pedido y en los reportes. Se conserva con su motivo."
    cancel-label="Conservar pago"
    confirm-label="Anular pago"
    confirm-icon="i-lucide-ban"
    :loading="voiding"
    :error="errorMessage"
    :confirm-disabled="reason.trim().length < 3"
    @confirm="voidPayment"
  >
    <template #context>
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        title="¿Seguro que deseas anular este pago?"
        :description="`${currency.format(payment.amount)} · ${paymentMethodLabel(payment.paymentMethod)} · ${formatDate(payment.paymentDate)}`"
      />
    </template>
    <template #reason="{ loading }">
      <UFormField label="Motivo" required hint="Mínimo 3 caracteres">
        <UTextarea
          v-model="reason"
          :maxlength="1000"
          :rows="3"
          :disabled="loading"
          :ui="{ base: 'resize-none' }"
          class="w-full"
        />
      </UFormField>
    </template>
  </DestructiveConfirmModal>
</template>

<script setup lang="ts">
type OrderReviewSubmissionIntent = 'draft' | 'save' | 'save-and-pay'

const props = withDefaults(defineProps<{
  editing?: boolean
  isDeliverySale: boolean
  isCounterSale: boolean
  maySaveDraft: boolean
  mayManagePayment: boolean
  saving: boolean
  submissionIntent: OrderReviewSubmissionIntent | null
  sendBlocked: boolean
  sendButtonLabel: string
  documentNoun: string
  /** Falso cuando el flujo no cobra al crear (Carrocería): oculta «Guardar y pagar». */
  allowPayment?: boolean
}>(), {
  editing: false,
  allowPayment: true
})

const emit = defineEmits<{
  edit: []
  submit: [intent: OrderReviewSubmissionIntent]
}>()

// Sin «Guardar y pagar» (p. ej. Carrocería), «Guardar pedido» es la acción principal.
const showSendOrPay = computed(() =>
  !props.isCounterSale || (props.mayManagePayment && props.allowPayment))
</script>

<template>
  <div class="flex w-full flex-col gap-2 sm:flex-row sm:justify-end">
    <UButton
      :label="editing || isCounterSale || isDeliverySale ? 'Editar' : `Editar ${documentNoun}`"
      icon="i-lucide-pencil"
      color="neutral"
      variant="outline"
      class="justify-center"
      :disabled="saving"
      @click="emit('edit')"
    />

    <UButton
      v-if="editing || isDeliverySale"
      :label="editing ? 'Guardar cambios' : 'Enviar'"
      icon="i-lucide-send"
      class="justify-center"
      :loading="saving && submissionIntent === 'save'"
      :disabled="saving || sendBlocked"
      @click="emit('submit', 'save')"
    />

    <template v-else>
      <UButton
        v-if="isCounterSale || maySaveDraft"
        :label="isCounterSale ? 'Guardar pedido' : 'Guardar cotización'"
        icon="i-lucide-save"
        :color="showSendOrPay ? 'neutral' : 'primary'"
        :variant="showSendOrPay ? 'soft' : 'solid'"
        class="justify-center"
        :loading="saving && (isCounterSale
          ? submissionIntent === 'save'
          : submissionIntent === 'draft')"
        :disabled="saving"
        @click="emit('submit', isCounterSale ? 'save' : 'draft')"
      />
      <UButton
        v-if="showSendOrPay"
        :label="isCounterSale ? 'Guardar y pagar' : sendButtonLabel"
        :icon="isCounterSale ? 'i-lucide-circle-dollar-sign' : 'i-lucide-send'"
        class="justify-center"
        :loading="saving && (isCounterSale
          ? submissionIntent === 'save-and-pay'
          : submissionIntent === 'save')"
        :disabled="saving || sendBlocked"
        @click="emit('submit', isCounterSale ? 'save-and-pay' : 'save')"
      />
    </template>
  </div>
</template>

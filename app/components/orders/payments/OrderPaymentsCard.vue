<script setup lang="ts">
import { formatDate, formatDateTime } from '~/utils/datetime'
import type {
  CreateOrderPaymentInput,
  OrderPayment,
  OrderPaymentContext
} from '~/types/siigo-payments'
import { canDeletePaymentRecord, paymentMethodLabel } from '~/utils/orderPayment'

const props = defineProps<{
  orderId: string
}>()

const emit = defineEmits<{
  created: [payment: OrderPayment]
  voided: [payment: OrderPayment]
}>()

const open = shallowRef(false)
const saving = shallowRef(false)
const voidOpen = shallowRef(false)
const voidingPayment = shallowRef<OrderPayment | null>(null)
const historicalOpen = shallowRef(false)
const historicalPayment = shallowRef<OrderPayment | null>(null)
const toast = useToast()
const { user, canWrite } = useAuth()
const {
  data: context,
  status,
  error,
  refresh
} = useFetch<OrderPaymentContext>(
  () => `/api/orders/${encodeURIComponent(props.orderId)}/payments/context`,
  {
    server: false,
    key: `order-payments-${props.orderId}`,
    lazy: true
  }
)

const errorMessage = computed(() =>
  error.value?.data?.statusMessage || 'No fue posible consultar los pagos del pedido.'
)

const paymentAmounts = computed(() => {
  if (!context.value || status.value === 'pending' || error.value) return undefined

  return {
    total: formatCurrency(context.value.orderTotal),
    paid: formatCurrency(context.value.paidTotal),
    balance: formatCurrency(context.value.balance)
  }
})

function formatCurrency(value: number, currency = 'MXN') {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency
  }).format(value)
}

function paymentTitle(payment: OrderPayment) {
  if (payment.siigo) {
    return payment.siigo.voucherName || `Recepción Siigo pendiente · ${payment.siigo.invoiceName}`
  }
  return payment.reference || paymentMethodLabel(payment.paymentMethod)
}

const mayVoidPayments = computed(() => user.value?.role === 'admin')
const mayAssignHistoricalReceipts = computed(() => user.value?.role === 'admin')

function paymentCanBeVoided(payment: OrderPayment) {
  return !payment.voidedAt && !payment.receiptId && canDeletePaymentRecord(
    payment.provider,
    payment.externalStatus,
    payment.siigo?.voucherId
  )
}

function voidTooltip(payment: OrderPayment) {
  if (payment.receiptId) return 'Este pago pertenece a un cobro de varios pedidos: anúlalo desde el cobro.'
  return paymentCanBeVoided(payment)
    ? 'Anular pago'
    : 'Los pagos vinculados con Siigo no se pueden anular desde la aplicación.'
}

function openVoidPayment(payment: OrderPayment) {
  if (!mayVoidPayments.value || !paymentCanBeVoided(payment)) return
  voidingPayment.value = payment
  voidOpen.value = true
}

function paymentHasHistoricalSiigoAction(payment: OrderPayment) {
  return Boolean(
    mayAssignHistoricalReceipts.value
    && !payment.voidedAt
    && context.value?.siigo.assignedInvoiceId
    && context.value.siigo.assignedInvoiceStamped
    && (!payment.siigo?.invoiceId || payment.siigo.invoiceId === context.value.siigo.assignedInvoiceId)
    && !payment.siigo?.voucherId
    && (
      (payment.provider === 'local' && payment.externalStatus === 'not_applicable')
      || (payment.provider === 'siigo' && ['failed', 'unknown'].includes(payment.externalStatus))
    )
  )
}

function openHistoricalSiigoPayment(payment: OrderPayment) {
  if (!paymentHasHistoricalSiigoAction(payment)) return
  historicalPayment.value = payment
  historicalOpen.value = true
}

async function onPaymentVoided(payment: OrderPayment) {
  await refresh()
  voidingPayment.value = null
  emit('voided', payment)
}

async function onHistoricalPaymentAssigned(payment: OrderPayment) {
  historicalOpen.value = false
  historicalPayment.value = null
  await refresh()
  emit('created', payment)
}

async function createPayment(input: CreateOrderPaymentInput) {
  if (saving.value) return
  saving.value = true

  try {
    const payment = await $fetch<OrderPayment>(
      `/api/orders/${encodeURIComponent(props.orderId)}/payments`,
      {
        method: 'POST',
        body: input
      }
    )
    open.value = false
    await refresh()
    emit('created', payment)

    if (payment.provider === 'siigo' && payment.externalStatus !== 'synced') {
      toast.add({
        title: payment.externalStatus === 'unknown'
          ? 'Pago guardado; resultado de Siigo incierto'
          : 'Pago guardado; falta sincronizar con Siigo',
        description: payment.externalError || 'No vuelvas a crear el pago. Revisa su estado antes de reintentar Siigo.',
        color: 'warning',
        icon: 'i-lucide-triangle-alert',
        duration: 9000
      })
      return
    }

    toast.add({
      title: payment.provider === 'siigo' ? 'Pago registrado y enviado a Siigo' : 'El pago fue registrado',
      description: payment.provider === 'siigo'
        ? payment.siigo?.voucherName || 'La recepción quedó vinculada.'
        : undefined,
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
  } catch (fetchError: unknown) {
    const response = fetchError as { data?: { statusMessage?: string }, message?: string }
    toast.add({
      title: 'No se pudo registrar el pago',
      description: response.data?.statusMessage || response.message || 'Revisa los datos e intenta nuevamente.',
      color: 'error',
      icon: 'i-lucide-circle-alert',
      duration: 8000
    })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <PaymentSummary
      v-if="context"
      :amounts="paymentAmounts"
      total-label="Pedido"
      balance-label="Pendiente"
      balance-color="error"
      layout="columns"
    >
      <template v-if="canWrite" #actions>
        <AppButton
          label="Agregar pago"
          icon="i-lucide-plus"
          size="md"
          :disabled="context.balance <= 0"
          @click="open = true"
        />
      </template>
    </PaymentSummary>

    <div v-if="status === 'pending'" class="space-y-3">
      <USkeleton class="h-16 w-full" />
      <USkeleton class="h-16 w-full" />
    </div>

    <UAlert
      v-else-if="error"
      color="error"
      variant="subtle"
      icon="i-lucide-database-zap"
      title="No fue posible cargar los pagos"
      :description="errorMessage"
    />

    <template v-else-if="context">
      <ul v-if="context.payments.length" class="divide-y divide-default">
        <li
          v-for="payment in context.payments"
          :key="payment.id"
          class="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
        >
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <p class="text-sm font-medium" :class="payment.voidedAt ? 'text-muted line-through' : 'text-primary'">
                {{ formatDate(payment.paymentDate) }}
              </p>
              <UBadge
                v-if="payment.voidedAt"
                color="error"
                variant="subtle"
                label="Anulado"
              />
              <UButton
                v-if="payment.receiptId"
                :to="`/cobranza/cobros/${payment.receiptId}`"
                label="Cobro"
                icon="i-lucide-receipt"
                color="neutral"
                variant="link"
                size="xs"
                :aria-label="`Ver el cobro de varios pedidos de ${formatCurrency(payment.amount, payment.currencyCode)}`"
              />
              <UTooltip
                v-if="paymentHasHistoricalSiigoAction(payment)"
                text="Asignar pago timbrado"
              >
                <UButton
                  aria-label="Asignar pago timbrado"
                  icon="i-lucide-link"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  @click="openHistoricalSiigoPayment(payment)"
                />
              </UTooltip>
              <UBadge
                v-if="payment.provider === 'siigo'"
                color="primary"
                variant="subtle"
                :label="payment.externalStatus === 'synced' ? 'Timbrado' : 'Siigo'"
              />
              <UBadge
                v-if="payment.provider === 'siigo' && payment.externalStatus !== 'synced'"
                color="warning"
                variant="subtle"
                :label="payment.externalStatus === 'unknown' ? 'Por verificar' : 'No sincronizado'"
              />
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
              <span>{{ paymentMethodLabel(payment.paymentMethod) }}</span>
              <span>
                <template v-if="payment.siigo || payment.reference">
                  · {{ paymentTitle(payment) }}
                </template>
                <template v-if="payment.siigo || context.siigo.assignedInvoice">
                  · Factura {{ payment.siigo?.invoiceName || context.siigo.assignedInvoice?.name }}
                </template>
              </span>
            </div>
            <p class="mt-1 text-xs text-dimmed">
              Registró {{ payment.createdBy.name }}
            </p>
            <p v-if="payment.voidedAt" class="mt-1 text-xs text-error">
              Anuló {{ payment.voidedByEmail }} el {{ formatDateTime(payment.voidedAt) }} · {{ payment.voidReason }}
            </p>
            <p v-if="payment.externalError" class="mt-1 text-xs text-warning">
              {{ payment.externalError }}
            </p>
          </div>
          <div class="flex items-center gap-1">
            <UBadge
              :color="payment.voidedAt ? 'neutral' : 'success'"
              variant="subtle"
              :class="payment.voidedAt ? 'line-through' : undefined"
              :label="formatCurrency(payment.amount, payment.currencyCode)"
            />
            <UTooltip
              v-if="mayVoidPayments && !payment.voidedAt"
              :text="voidTooltip(payment)"
            >
              <span class="inline-flex">
                <UButton
                  icon="i-lucide-ban"
                  color="error"
                  variant="ghost"
                  size="xs"
                  :disabled="!paymentCanBeVoided(payment)"
                  :aria-label="`Anular pago de ${formatCurrency(payment.amount, payment.currencyCode)}`"
                  @click="openVoidPayment(payment)"
                />
              </span>
            </UTooltip>
          </div>
        </li>
      </ul>

      <p v-else class="text-sm text-muted">
        Este pedido todavía no tiene pagos registrados.
      </p>

      <OrdersPaymentsOrderPaymentsModal
        v-model:open="open"
        :context="context"
        :saving="saving"
        @submit="createPayment"
      />
      <OrdersPaymentsOrderPaymentVoidModal
        v-if="voidingPayment"
        v-model:open="voidOpen"
        :order-id="orderId"
        :payment="voidingPayment"
        @voided="onPaymentVoided"
      />
      <OrdersPaymentsOrderHistoricalReceiptModal
        v-if="historicalPayment"
        v-model:open="historicalOpen"
        :order-id="orderId"
        :payment-id="historicalPayment.id"
        @assigned="onHistoricalPaymentAssigned"
      />
    </template>
  </div>
</template>

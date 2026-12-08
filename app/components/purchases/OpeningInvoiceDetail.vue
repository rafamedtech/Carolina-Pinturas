<script setup lang="ts">
import { readApiErrorMessage } from '@rafamedtech/nuxt-shared/utils'
import { paymentMethodLabel } from '~/utils/orderPayment'
import { invoiceStatus, purchaseDateLabel, purchaseMoney } from '~/utils/purchaseFormat'
import type { PayableRow } from '~/utils/purchasePayables'
import { PAYABLES_OPENING_CUTOFF } from '#shared/schemas/payables'
import { formatDate } from '~/utils/datetime'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ invoice?: PayableRow }>()
const emit = defineEmits<{ saved: [] }>()
const { canWrite } = useAuth()
const toast = useToast()
const voiding = shallowRef<{ kind: 'invoice' } | { kind: 'payment', id: string, shared: boolean }>()
const busy = shallowRef(false)
const error = shallowRef('')
const openingLabel = formatDate(new Date(Date.parse(`${PAYABLES_OPENING_CUTOFF}T00:00:00Z`) - 86400000).toISOString().slice(0, 10))
const money = (value: number) => purchaseMoney(value, props.invoice?.currencyCode ?? 'MXN')
const canVoidInvoice = computed(() => canWrite.value && props.invoice && !props.invoice.voidedAt && !props.invoice.payments.some(p => !p.voidedAt))
watch(open, () => {
  error.value = ''
})

async function confirmVoid(reason: string) {
  const target = voiding.value
  if (!target || !props.invoice || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const url = target.kind === 'invoice' ? `/api/purchases/opening-invoices/${props.invoice.id}/void` : `/api/purchases/payments/${target.id}/void`
    await $fetch(url, { method: 'POST', body: { reason } })
    toast.add({ title: target.kind === 'invoice' ? 'Factura anulada' : 'Abono y gasto anulados', color: 'success' })
    voiding.value = undefined
    open.value = false
    emit('saved')
  } catch (e) {
    error.value = readApiErrorMessage(e, ['data.statusMessage']) || 'No se pudo anular.'
  } finally { busy.value = false }
}
</script>

<template>
  <UModal v-model:open="open" :title="invoice ? `Factura ${invoice.folio}` : 'Factura'" :description="`Saldo inicial al ${openingLabel}, sin orden de compra.`">
    <template #body>
      <div v-if="invoice" class="space-y-4 text-sm">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium">{{ invoice.providerName }}</span>
          <UBadge
            :label="invoiceStatus(invoice.status).label"
            :color="invoiceStatus(invoice.status).color"
            variant="subtle"
            size="sm"
          />
        </div>
        <dl class="grid grid-cols-2 gap-3">
          <div>
            <dt class="text-muted">
              Fecha
            </dt><dd>{{ purchaseDateLabel(invoice.date) }}</dd>
          </div>
          <div>
            <dt class="text-muted">
              Vencimiento
            </dt><dd>{{ purchaseDateLabel(invoice.dueDate) }}</dd>
          </div>
          <div>
            <dt class="text-muted">
              Saldo inicial
            </dt><dd class="font-semibold tabular-nums">
              {{ money(invoice.amount) }}
            </dd>
          </div>
          <div>
            <dt class="text-muted">
              Saldo actual
            </dt><dd class="font-semibold tabular-nums">
              {{ money(invoice.balance) }}
            </dd>
          </div>
        </dl>
        <div>
          <p class="mb-2 font-medium">
            Abonos
          </p>
          <p v-if="!invoice.payments.length" class="text-muted">
            Sin abonos.
          </p>
          <ul v-else class="divide-y divide-default rounded-lg border border-default">
            <li
              v-for="payment in invoice.payments"
              :key="payment.id"
              class="flex items-center justify-between gap-3 px-3 py-2"
              :class="payment.voidedAt ? 'opacity-60' : ''"
            >
              <div class="min-w-0">
                <p class="font-medium tabular-nums" :class="payment.voidedAt ? 'line-through' : ''">
                  {{ money(payment.amount) }}
                </p>
                <p class="text-muted">
                  {{ purchaseDateLabel(payment.date) }} · {{ paymentMethodLabel(payment.method) }}<template v-if="payment.shared">
                    · Parte de un abono de {{ money(payment.paymentTotal) }}
                  </template>
                </p>
                <p v-if="payment.voidedAt" class="text-muted italic">
                  Anulado: “{{ payment.voidReason }}”
                </p>
              </div>
              <UButton
                v-if="canWrite && !payment.voidedAt"
                label="Anular"
                icon="i-lucide-undo-2"
                color="error"
                variant="ghost"
                size="sm"
                :disabled="busy"
                @click="voiding = { kind: 'payment', id: payment.id, shared: payment.shared }"
              />
            </li>
          </ul>
        </div>
        <UAlert
          v-if="error"
          :title="error"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
        />
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-between gap-2">
        <UButton
          v-if="canVoidInvoice"
          label="Anular factura"
          icon="i-lucide-ban"
          color="error"
          variant="ghost"
          :disabled="busy"
          @click="voiding = { kind: 'invoice' }"
        />
        <UButton
          label="Cerrar"
          color="neutral"
          variant="outline"
          class="ms-auto"
          @click="open = false"
        />
      </div>
    </template>
  </UModal>
  <PurchasesPurchaseReasonModal
    :open="Boolean(voiding)"
    :title="voiding?.kind === 'payment' ? 'Anular abono' : 'Anular factura'"
    :description="voiding?.kind === 'payment' ? (voiding.shared ? 'El abono pagó varias facturas: se anula completo en todas, junto con su gasto.' : 'Se anulará el abono y el gasto asociado.') : `La factura ${invoice?.folio} quedará anulada.`"
    :confirm-label="voiding?.kind === 'payment' ? 'Anular abono y gasto' : 'Anular factura'"
    :busy="busy"
    :error="error"
    @update:open="!$event && (voiding = undefined, error = '')"
    @confirm="confirmVoid"
  />
</template>

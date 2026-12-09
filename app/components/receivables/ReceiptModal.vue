<script setup lang="ts">
import Decimal from 'decimal.js'
import { readApiErrorMessage } from '@rafamedtech/nuxt-shared/utils'
import type { ReceiptCreateResult, ReceivablesResponse } from '#shared/types/receivables'
import { formatDate, mexicoToday } from '~/utils/datetime'
import { SIIGO_PAYMENT_METHODS } from '~/utils/orderPayment'
import type { PaymentFormKey } from '#shared/utils/paymentMethods'
import { distributeReceipt, receivableMoney, receivableTiming } from '~/utils/receivables'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ currency: 'MXN' | 'USD' }>()
const emit = defineEmits<{ saved: [result: ReceiptCreateResult] }>()
const toast = useToast()
const router = useRouter()

// Saldos de hoy, independientes de la fecha consultada en el listado.
const { data, status: requestStatus, error: loadError, execute } = useFetch<ReceivablesResponse>('/api/receivables', {
  server: false,
  immediate: false,
  query: { status: 'open' },
  key: 'receivables-receipt-modal'
})
const customerId = shallowRef<string>()
const total = shallowRef(0)
const date = shallowRef(mexicoToday())
const method = shallowRef<PaymentFormKey>('transferencia')
const reference = shallowRef('')
const observations = shallowRef('')
const amounts = ref<Record<string, number>>({})
const unapplied = shallowRef(0)
const busy = shallowRef(false)
const error = shallowRef('')
// Se genera al abrir (cliente); setup también corre en SSR.
let requestId = ''

const openRows = computed(() => (data.value?.results ?? []).filter(row => row.currencyCode === props.currency && row.balance > 0))
const customers = computed(() => {
  const map = new Map<string, { label: string, value: string, balance: Decimal }>()
  for (const row of openRows.value) {
    const item = map.get(row.customerId) ?? { label: row.customerName, value: row.customerId, balance: new Decimal(0) }
    item.balance = item.balance.plus(row.balance)
    map.set(row.customerId, item)
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label, 'es-MX'))
    .map(item => ({ label: item.label, value: item.value, description: `${receivableMoney(item.balance.toNumber())} pendiente` }))
})
const orders = computed(() => openRows.value.filter(row => row.customerId === customerId.value))
const applied = computed(() => orders.value.reduce((sum, row) => sum.plus(amounts.value[row.orderId] || 0), new Decimal(0)).toNumber())
const methodItems = SIIGO_PAYMENT_METHODS.map(item => ({ label: `${item.cfdiCode} - ${item.label}`, value: item.key }))
const blocker = computed(() => {
  if (!customerId.value) return 'Selecciona un cliente.'
  const over = orders.value.find(row => (amounts.value[row.orderId] || 0) > row.balance)
  if (over) return `El importe aplicado a ${over.orderNumber} supera su saldo.`
  if (!(applied.value > 0)) return 'Captura el importe del cobro.'
  if (!date.value) return 'Captura la fecha del cobro.'
  if (date.value > mexicoToday()) return 'La fecha del cobro no puede ser posterior a hoy.'
  const early = orders.value.find(row => (amounts.value[row.orderId] || 0) > 0 && row.orderDate > date.value)
  if (early) return `La fecha del cobro es anterior a ${early.orderNumber}.`
  return ''
})

function distribute() {
  const { applications, remainder } = distributeReceipt(total.value || 0, orders.value)
  amounts.value = Object.fromEntries(applications.map(item => [item.orderId, item.amount]))
  unapplied.value = remainder
}
function editLine(orderId: string, value: number | null | undefined) {
  amounts.value = { ...amounts.value, [orderId]: value ?? 0 }
  total.value = applied.value
  unapplied.value = 0
}
function fillCustomer() {
  total.value = orders.value.reduce((sum, row) => sum.plus(row.balance), new Decimal(0)).toNumber()
  distribute()
}
watch(customerId, fillCustomer)
watch(open, async (value) => {
  if (!value) return
  customerId.value = undefined
  date.value = mexicoToday()
  method.value = 'transferencia'
  reference.value = ''
  observations.value = ''
  amounts.value = {}
  total.value = 0
  unapplied.value = 0
  error.value = ''
  requestId = crypto.randomUUID()
  await execute()
})

async function save() {
  if (blocker.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const applications = orders.value
      .filter(row => (amounts.value[row.orderId] || 0) > 0)
      .map(row => ({ orderId: row.orderId, amount: amounts.value[row.orderId]! }))
    const result = await $fetch<ReceiptCreateResult>('/api/receivables/receipts', {
      method: 'POST',
      body: {
        requestId,
        customerId: customerId.value,
        currencyCode: props.currency,
        date: date.value,
        paymentMethod: method.value,
        amount: applied.value,
        reference: reference.value.trim() || null,
        observations: observations.value.trim() || null,
        applications
      }
    })
    toast.add({
      title: result.repeated ? 'El cobro ya estaba registrado' : 'Cobro registrado',
      description: `${receivableMoney(applied.value)} ${props.currency} · ${applications.length} ${applications.length === 1 ? 'pedido' : 'pedidos'}`,
      color: 'success',
      icon: 'i-lucide-circle-check',
      actions: [{ label: 'Ver cobro', onClick: () => {
        void router.push(`/cobranza/cobros/${result.id}`)
      } }]
    })
    open.value = false
    emit('saved', result)
  } catch (e) {
    // Se conserva el requestId: reintentar con los mismos datos no duplica el cobro.
    error.value = readApiErrorMessage(e, ['data.statusMessage']) || 'No se pudo registrar el cobro. Reintenta: no se duplicará.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Registrar cobro"
    :description="`Dinero recibido del cliente en ${currency}, aplicado a uno o varios de sus pedidos.`"
    :ui="{ content: 'sm:max-w-2xl' }"
  >
    <template #body>
      <div v-if="requestStatus === 'idle' || requestStatus === 'pending'" class="space-y-3">
        <USkeleton class="h-10 w-full" />
        <USkeleton class="h-24 w-full" />
      </div>
      <UAlert
        v-else-if="loadError"
        title="No se pudieron cargar los saldos."
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
      />
      <UAlert
        v-else-if="!customers.length"
        :title="`No hay clientes con saldo pendiente en ${currency}.`"
        color="neutral"
        variant="subtle"
        icon="i-lucide-check-check"
      />
      <form
        v-else
        id="receivable-receipt"
        class="grid gap-4 sm:grid-cols-2"
        @submit.prevent="save"
      >
        <UFormField label="Cliente" required class="sm:col-span-2">
          <USelectMenu
            v-model="customerId"
            :items="customers"
            value-key="value"
            placeholder="Cliente con saldo pendiente"
            :search-input="{ placeholder: 'Buscar cliente' }"
            class="w-full"
          />
        </UFormField>
        <UFormField :label="`Importe recibido (${currency})`" hint="Se reparte del pedido que vence primero">
          <UInputNumber
            v-model="total"
            :min="0"
            :step="0.01"
            :step-snapping="false"
            :format-options="{ minimumFractionDigits: 2, maximumFractionDigits: 2 }"
            :increment="false"
            :decrement="false"
            :disabled="!customerId"
            class="w-full"
            @update:model-value="distribute"
          />
        </UFormField>
        <UFormField label="Fecha del cobro" required>
          <PurchasesPurchaseDate v-model="date" />
        </UFormField>
        <UFormField label="Forma de pago" required>
          <USelectMenu
            v-model="method"
            :items="methodItems"
            value-key="value"
            class="w-full"
          />
        </UFormField>
        <UFormField label="Referencia">
          <UInput v-model="reference" :maxlength="250" class="w-full" />
        </UFormField>
        <UFormField label="Observaciones" class="sm:col-span-2">
          <UTextarea
            v-model="observations"
            :maxlength="2500"
            :rows="2"
            :ui="{ base: 'resize-none' }"
            class="w-full"
          />
        </UFormField>

        <div v-if="customerId" class="sm:col-span-2">
          <p class="mb-2 text-sm font-medium">
            Aplicación por pedido
          </p>
          <ul class="divide-y divide-default rounded-lg border border-default">
            <li v-for="row in orders" :key="row.orderId" class="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-sm">
              <div class="min-w-0">
                <p class="font-medium">
                  {{ row.orderNumber }} <span class="text-muted">· {{ formatDate(row.orderDate) }}</span>
                </p>
                <p class="text-xs" :class="(row.daysOverdue ?? 0) > 0 ? 'text-error' : 'text-muted'">
                  {{ receivableTiming(row) }} · Saldo {{ receivableMoney(row.balance) }}
                </p>
              </div>
              <UInputNumber
                :model-value="amounts[row.orderId]"
                :min="0"
                :max="row.balance"
                :step="0.01"
                :step-snapping="false"
                :format-options="{ minimumFractionDigits: 2, maximumFractionDigits: 2 }"
                :increment="false"
                :decrement="false"
                :aria-label="`Importe aplicado a ${row.orderNumber}`"
                class="w-36"
                @update:model-value="editLine(row.orderId, $event)"
              />
            </li>
          </ul>
          <div class="mt-2 flex flex-wrap justify-between gap-2 text-sm">
            <span class="text-muted">{{ orders.filter(row => (amounts[row.orderId] || 0) > 0).length }} pedidos</span>
            <span>Total del cobro: <strong class="tabular-nums">{{ receivableMoney(applied) }}</strong></span>
          </div>
          <p v-if="unapplied > 0" class="mt-1 text-xs text-warning">
            {{ receivableMoney(unapplied) }} superan el saldo del cliente y no se aplican; se registra {{ receivableMoney(applied) }}.
          </p>
        </div>
        <UAlert
          v-if="error"
          :title="error"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          class="sm:col-span-2"
        />
      </form>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap items-center justify-end gap-2">
        <span v-if="blocker && customers.length" role="status" class="me-auto text-xs text-muted">{{ blocker }}</span>
        <AppButton
          intent="secondary"
          label="Cancelar"
          :disabled="busy"
          @click="open = false"
        />
        <AppButton
          type="submit"
          form="receivable-receipt"
          label="Registrar cobro"
          icon="i-lucide-banknote"
          :loading="busy"
          :disabled="Boolean(blocker)"
        />
      </div>
    </template>
  </UModal>
</template>

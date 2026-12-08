<script setup lang="ts">
import Decimal from 'decimal.js'
import { readApiErrorMessage } from '@rafamedtech/nuxt-shared/utils'
import { mexicoToday } from '~/utils/datetime'
import { PAYMENT_METHODS } from '~/utils/orderPayment'
import { purchaseDateLabel, purchaseMoney } from '~/utils/purchaseFormat'
import type { PayableRow } from '~/utils/purchasePayables'
import { distributePayment, payableBalance, payableReference } from '~/utils/purchasePayables'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ rows: PayableRow[], currency: 'MXN' | 'USD', initialProviderId?: string }>()
const emit = defineEmits<{ saved: [] }>()
const toast = useToast()
const providerId = shallowRef('')
const total = shallowRef(0)
const date = shallowRef(mexicoToday())
const method = shallowRef<'efectivo' | 'transferencia' | 'tarjeta' | 'cheque' | 'otro'>('transferencia')
const exchangeRate = shallowRef(1)
const amounts = ref<Record<string, number>>({})
const busy = shallowRef(false)
const error = shallowRef('')
let requestId = crypto.randomUUID()

const providers = computed(() => {
  const map = new Map<string, { label: string, value: string, balance: number }>()
  for (const row of props.rows.filter(r => r.balance > 0)) {
    const item = map.get(row.providerId) ?? { label: row.providerName, value: row.providerId, balance: 0 }
    item.balance = new Decimal(item.balance).plus(row.balance).toNumber()
    map.set(row.providerId, item)
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label, 'es-MX'))
    .map(p => ({ ...p, description: `${purchaseMoney(p.balance, props.currency)} pendiente` }))
})
const invoices = computed(() => props.rows.filter(r => r.providerId === providerId.value && r.balance > 0))
const applied = computed(() => invoices.value.reduce((sum, row) => sum.plus(amounts.value[row.id] || 0), new Decimal(0)).toNumber())
const unapplied = shallowRef(0)
const invalidLine = computed(() => invoices.value.find(row => (amounts.value[row.id] || 0) > row.balance))
const money = (value: number) => purchaseMoney(value, props.currency)
const blocker = computed(() => {
  if (!providerId.value) return 'Selecciona un proveedor.'
  if (invalidLine.value) return `El abono a ${invalidLine.value.folio} supera su saldo.`
  if (!(applied.value > 0)) return 'Captura el importe del abono.'
  if (date.value > mexicoToday()) return 'La fecha del abono no puede ser posterior a hoy.'
  const early = invoices.value.find(row => (amounts.value[row.id] || 0) > 0 && row.date > date.value)
  if (early) return `La fecha del abono es anterior a la factura ${early.folio}.`
  if (props.currency === 'USD' && !(exchangeRate.value > 0)) return 'Captura el tipo de cambio.'
  return ''
})

function distribute() {
  const { applications, remainder } = distributePayment(total.value || 0, invoices.value)
  amounts.value = Object.fromEntries(applications.map(a => [a.invoiceId, a.amount]))
  unapplied.value = remainder
}
/** Al editar una factura a mano, el importe pagado es la suma aplicada. */
function editLine(invoiceId: string, value: number | null | undefined) {
  amounts.value = { ...amounts.value, [invoiceId]: value ?? 0 }
  total.value = applied.value
  unapplied.value = 0
}
watch(open, (value) => {
  if (!value) return
  providerId.value = props.initialProviderId && providers.value.some(p => p.value === props.initialProviderId) ? props.initialProviderId : ''
  date.value = mexicoToday()
  method.value = 'transferencia'
  exchangeRate.value = 1
  error.value = ''
  requestId = crypto.randomUUID()
  fillProvider()
})
function fillProvider() {
  total.value = payableBalance(invoices.value)
  distribute()
}
watch(providerId, fillProvider)

async function save() {
  if (blocker.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/purchases/payments', { method: 'POST', body: {
      requestId, providerId: providerId.value, currencyCode: props.currency, date: date.value, method: method.value,
      exchangeRate: props.currency === 'MXN' ? 1 : exchangeRate.value,
      applications: invoices.value.filter(row => (amounts.value[row.id] || 0) > 0).map(row => ({ invoiceId: row.id, amount: amounts.value[row.id]! }))
    } })
    toast.add({ title: 'Abono registrado', description: `${money(applied.value)} · también se registró el gasto.`, color: 'success' })
    open.value = false
    emit('saved')
  } catch (e) {
    error.value = readApiErrorMessage(e, ['data.statusMessage']) || 'No se pudo registrar el abono. Recarga para comprobar el estado antes de reintentar.'
  } finally { busy.value = false }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Registrar abono"
    :description="`Un pago al proveedor en ${currency}, repartido entre sus facturas. Genera un solo gasto.`"
    :ui="{ content: 'sm:max-w-2xl' }"
  >
    <template #body>
      <UAlert
        v-if="!providers.length"
        :title="`No hay proveedores con saldo pendiente en ${currency}.`"
        description="Cambia de moneda o registra antes la factura."
        color="neutral"
        variant="subtle"
        icon="i-lucide-check-check"
      />
      <form
        v-else
        id="payable-payment"
        class="grid gap-4 sm:grid-cols-2"
        @submit.prevent="save"
      >
        <UFormField label="Proveedor" required class="sm:col-span-2">
          <USelectMenu
            v-model="providerId"
            :items="providers"
            value-key="value"
            placeholder="Proveedor con saldo pendiente"
            :search-input="{ placeholder: 'Buscar proveedor' }"
            class="w-full"
          />
        </UFormField>
        <UFormField :label="`Importe pagado (${currency})`" hint="Se reparte de la factura que vence primero">
          <UInputNumber
            v-model="total"
            :min="0"
            :step="0.01"
            :step-snapping="false"
            :format-options="{ minimumFractionDigits: 2, maximumFractionDigits: 2 }"
            :increment="false"
            :decrement="false"
            :disabled="!providerId"
            class="w-full"
            @update:model-value="distribute"
          />
        </UFormField>
        <UFormField label="Fecha del abono">
          <PurchasesPurchaseDate v-model="date" />
        </UFormField>
        <UFormField label="Método">
          <USelect v-model="method" :items="PAYMENT_METHODS.map(m => ({ label: m.label, value: m.key }))" class="w-full" />
        </UFormField>
        <UFormField v-if="currency === 'USD'" label="Tipo de cambio a MXN" required>
          <UInputNumber
            v-model="exchangeRate"
            :min="0.000001"
            :step="0.01"
            :step-snapping="false"
            :format-options="{ maximumFractionDigits: 6 }"
            :increment="false"
            :decrement="false"
            class="w-full"
          />
        </UFormField>

        <div v-if="providerId" class="sm:col-span-2">
          <p class="mb-2 text-sm font-medium">
            Aplicación por factura
          </p>
          <ul class="divide-y divide-default rounded-lg border border-default">
            <li v-for="row in invoices" :key="row.id" class="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-sm">
              <div class="min-w-0">
                <p class="font-medium">
                  {{ payableReference(row) }}
                </p>
                <p class="text-xs" :class="row.daysUntilDue < 0 ? 'text-error' : 'text-muted'">
                  Vence {{ purchaseDateLabel(row.dueDate) }} · Saldo {{ money(row.balance) }}
                </p>
              </div>
              <UInputNumber
                :model-value="amounts[row.id]"
                :min="0"
                :max="row.balance"
                :step="0.01"
                :step-snapping="false"
                :format-options="{ minimumFractionDigits: 2, maximumFractionDigits: 2 }"
                :increment="false"
                :decrement="false"
                :aria-label="`Abono a factura ${row.folio}`"
                class="w-36"
                @update:model-value="editLine(row.id, $event)"
              />
            </li>
          </ul>
          <div class="mt-2 flex flex-wrap justify-between gap-2 text-sm">
            <span class="text-muted">{{ invoices.filter(row => (amounts[row.id] || 0) > 0).length }} facturas</span>
            <span>Total aplicado: <strong class="tabular-nums">{{ money(applied) }}</strong></span>
          </div>
          <p v-if="unapplied > 0" class="mt-1 text-xs text-warning">
            {{ money(unapplied) }} superan el saldo del proveedor y no se aplican; se registra {{ money(applied) }}.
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
        <span v-if="blocker && providers.length" class="me-auto text-xs text-muted">{{ blocker }}</span>
        <UButton
          label="Cancelar"
          color="neutral"
          variant="outline"
          :disabled="busy"
          @click="open = false"
        />
        <UButton
          type="submit"
          form="payable-payment"
          label="Registrar abono y gasto"
          icon="i-lucide-banknote"
          :loading="busy"
          :disabled="Boolean(blocker)"
        />
      </div>
    </template>
  </UModal>
</template>

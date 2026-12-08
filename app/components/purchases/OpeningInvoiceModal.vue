<script setup lang="ts">
import { readApiErrorMessage } from '@rafamedtech/nuxt-shared/utils'
import { PAYABLES_OPENING_CUTOFF } from '#shared/schemas/payables'
import { formatDate } from '~/utils/datetime'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ currency: 'MXN' | 'USD' }>()
const emit = defineEmits<{ saved: [currency: 'MXN' | 'USD'] }>()
const toast = useToast()
// Último día antes del arranque: fecha sugerida de la factura y de su saldo.
const lastDay = new Date(Date.parse(`${PAYABLES_OPENING_CUTOFF}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)
const cutoffLabel = formatDate(PAYABLES_OPENING_CUTOFF)
const lastDayLabel = formatDate(lastDay)
const form = reactive({ providerId: '', currencyCode: 'MXN' as 'MXN' | 'USD', folio: '', date: lastDay, dueDate: lastDay, amount: 0 })
const busy = shallowRef(false)
const error = shallowRef('')
const blocker = computed(() => {
  if (!form.providerId) return 'Selecciona un proveedor.'
  if (!form.folio.trim()) return 'Captura el folio.'
  if (!form.date || form.date >= PAYABLES_OPENING_CUTOFF) return `La factura debe ser anterior al ${cutoffLabel}.`
  if (!form.dueDate || form.dueDate < form.date) return 'El vencimiento no puede ser anterior a la factura.'
  if (!(form.amount > 0)) return 'Captura el saldo pendiente.'
  return ''
})
watch(open, (value) => {
  if (!value) return
  Object.assign(form, { providerId: '', currencyCode: props.currency, folio: '', date: lastDay, dueDate: lastDay, amount: 0 })
  error.value = ''
})
async function save() {
  if (blocker.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/purchases/opening-invoices', { method: 'POST', body: { ...form, folio: form.folio.trim() } })
    toast.add({ title: 'Factura de apertura registrada', description: `Factura ${form.folio.trim()} · ${form.currencyCode}`, color: 'success' })
    open.value = false
    emit('saved', form.currencyCode)
  } catch (e) {
    error.value = readApiErrorMessage(e, ['data.statusMessage']) || 'No se pudo registrar la factura.'
  } finally { busy.value = false }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Factura de apertura"
    :description="`Factura abierta al ${lastDayLabel} sin orden de compra. Captura solo el saldo pendiente a esa fecha.`"
  >
    <template #body>
      <form id="opening-invoice" class="grid gap-4 sm:grid-cols-2" @submit.prevent="save">
        <UFormField label="Proveedor" required class="sm:col-span-2">
          <PurchasesPayableSupplierSelect v-model="form.providerId" />
        </UFormField>
        <UFormField label="Folio" required>
          <UInput v-model="form.folio" :maxlength="100" class="w-full" />
        </UFormField>
        <UFormField label="Moneda">
          <USelect v-model="form.currencyCode" :items="[{ label: 'Pesos · MXN', value: 'MXN' }, { label: 'Dólares · USD', value: 'USD' }]" class="w-full" />
        </UFormField>
        <UFormField label="Fecha de la factura" :hint="`Antes del ${cutoffLabel}`">
          <PurchasesPurchaseDate v-model="form.date" />
        </UFormField>
        <UFormField label="Vencimiento">
          <PurchasesPurchaseDate v-model="form.dueDate" />
        </UFormField>
        <UFormField :label="`Saldo pendiente (${form.currencyCode})`" required class="sm:col-span-2">
          <UInputNumber
            v-model="form.amount"
            :min="0"
            :step="0.01"
            :step-snapping="false"
            :format-options="{ minimumFractionDigits: 2, maximumFractionDigits: 2 }"
            :increment="false"
            :decrement="false"
            class="w-full"
          />
        </UFormField>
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
        <span v-if="blocker" class="me-auto text-xs text-muted">{{ blocker }}</span>
        <UButton
          label="Cancelar"
          color="neutral"
          variant="outline"
          :disabled="busy"
          @click="open = false"
        />
        <UButton
          type="submit"
          form="opening-invoice"
          label="Registrar factura"
          icon="i-lucide-file-plus"
          :loading="busy"
          :disabled="Boolean(blocker)"
        />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { readApiErrorMessage } from '@rafamedtech/nuxt-shared/utils'
import type { OrderCreditContext, ReceivablePerson } from '#shared/types/receivables'

const props = defineProps<{ context: OrderCreditContext }>()
const emit = defineEmits<{ saved: [context: OrderCreditContext] }>()
const open = defineModel<boolean>('open', { required: true })
const toast = useToast()

const { data: people, status: peopleStatus } = useFetch<{ results: ReceivablePerson[] }>('/api/receivables/people', {
  server: false,
  lazy: true,
  key: 'receivable-people',
  default: () => ({ results: [] })
})
const personItems = computed(() => people.value.results.map(person => ({ label: person.name, value: person.id })))

const authorizedById = shallowRef<string>()
const collectorId = shallowRef<string>()
const issueDate = shallowRef('')
const dueDate = shallowRef('')
const notes = shallowRef('')
const busy = shallowRef(false)
const error = shallowRef('')
const editing = computed(() => Boolean(props.context.credit))

watch(open, (value) => {
  if (!value) return
  const credit = props.context.credit
  authorizedById.value = credit?.authorizedBy.id
  collectorId.value = credit?.collector.id
  issueDate.value = credit?.issueDate ?? props.context.deliveredDate ?? ''
  dueDate.value = credit?.dueDate ?? props.context.invoiceDueDate ?? ''
  notes.value = credit?.notes ?? ''
  error.value = ''
}, { immediate: true })

const blocker = computed(() => {
  if (!authorizedById.value) return 'Selecciona quién autorizó el crédito.'
  if (!collectorId.value) return 'Selecciona quién sigue el cobro.'
  if (!issueDate.value) return 'Captura la fecha de emisión.'
  if (!dueDate.value) return 'Captura el vencimiento.'
  if (dueDate.value < issueDate.value) return 'El vencimiento no puede ser anterior a la emisión.'
  return ''
})

async function save() {
  if (blocker.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const saved = await $fetch<OrderCreditContext>(`/api/orders/${encodeURIComponent(props.context.orderId)}/credit`, {
      method: editing.value ? 'PATCH' : 'POST',
      body: {
        authorizedById: authorizedById.value,
        collectorId: collectorId.value,
        issueDate: issueDate.value,
        dueDate: dueDate.value,
        notes: notes.value.trim() || null
      }
    })
    toast.add({ title: editing.value ? 'Crédito actualizado' : 'Crédito registrado', color: 'success', icon: 'i-lucide-circle-check' })
    open.value = false
    emit('saved', saved)
  } catch (e) {
    error.value = readApiErrorMessage(e, ['data.statusMessage']) || 'No se pudo guardar el crédito.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="editing ? `Editar crédito · ${context.orderNumber}` : `Registrar crédito · ${context.orderNumber}`"
    description="Quién autorizó el crédito, quién sigue el cobro y cuándo vence."
  >
    <template #body>
      <form id="order-credit" class="grid gap-4 sm:grid-cols-2" @submit.prevent="save">
        <UFormField label="Autorizó" required>
          <USelectMenu
            v-model="authorizedById"
            :items="personItems"
            value-key="value"
            :loading="peopleStatus === 'pending'"
            placeholder="Selecciona un usuario"
            class="w-full"
          />
        </UFormField>
        <UFormField label="Responsable del cobro" required>
          <USelectMenu
            v-model="collectorId"
            :items="personItems"
            value-key="value"
            :loading="peopleStatus === 'pending'"
            placeholder="Selecciona un usuario"
            class="w-full"
          />
        </UFormField>
        <UFormField label="Emisión" required :hint="context.deliveredDate ? 'Por omisión, la entrega' : undefined">
          <PurchasesPurchaseDate v-model="issueDate" />
        </UFormField>
        <UFormField label="Vencimiento" required :hint="context.invoiceDueDate ? 'Por omisión, el de la factura PPD' : undefined">
          <PurchasesPurchaseDate v-model="dueDate" />
        </UFormField>
        <UFormField label="Notas" class="sm:col-span-2">
          <UTextarea
            v-model="notes"
            :maxlength="1000"
            :rows="2"
            :ui="{ base: 'resize-none' }"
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
        <AppButton
          intent="secondary"
          label="Cancelar"
          :disabled="busy"
          @click="open = false"
        />
        <AppButton
          type="submit"
          form="order-credit"
          :label="editing ? 'Guardar crédito' : 'Registrar crédito'"
          icon="i-lucide-handshake"
          :loading="busy"
          :disabled="Boolean(blocker)"
        />
      </div>
    </template>
  </UModal>
</template>

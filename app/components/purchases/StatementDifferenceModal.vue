<script setup lang="ts">
import type { SupplierStatementRow } from '~/types/purchases'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ row?: SupplierStatementRow, label: string, currency: string, busy: boolean, error?: string, money: (value: number) => string }>()
const emit = defineEmits<{ save: [value: { statementAmount: number | null, note: string | null }] }>()
const form = reactive({ statementAmount: 0 as number | null, note: '' })
// Conserva el texto mientras el modal se cierra (evita parpadeo de la descripción).
const description = shallowRef('')
watch(open, (value) => {
  if (!value || !props.row) return
  form.statementAmount = props.row.check?.statementAmount ?? (props.row.charge || props.row.credit)
  form.note = props.row.check?.note ?? ''
  description.value = `${props.label} · registrado ${props.money(props.row.charge || props.row.credit)}`
})
const valid = computed(() => Boolean(form.statementAmount) || Boolean(form.note.trim()))
function save() {
  if (valid.value && !props.busy) emit('save', { statementAmount: form.statementAmount || null, note: form.note.trim() || null })
}
</script>

<template>
  <UModal v-model:open="open" title="Marcar diferencia" :description="description">
    <template #body>
      <form id="statement-difference" class="grid gap-4" @submit.prevent="save">
        <UFormField :label="`Importe en el estado de cuenta (${currency})`" hint="Si no aparece, deja 0 y explica en la nota">
          <UInputNumber
            v-model="form.statementAmount"
            :min="0"
            :step="0.01"
            :step-snapping="false"
            :format-options="{ minimumFractionDigits: 2, maximumFractionDigits: 2 }"
            :increment="false"
            :decrement="false"
            class="w-full"
          />
        </UFormField>
        <UFormField label="Nota" :required="!form.statementAmount">
          <UTextarea
            v-model="form.note"
            :maxlength="500"
            :rows="2"
            class="w-full"
          />
        </UFormField>
        <UAlert
          v-if="error"
          :title="error"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
        />
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          label="Cancelar"
          color="neutral"
          variant="outline"
          :disabled="busy"
          @click="open = false"
        />
        <UButton
          type="submit"
          form="statement-difference"
          label="Guardar diferencia"
          color="warning"
          :loading="busy"
          :disabled="!valid"
        />
      </div>
    </template>
  </UModal>
</template>

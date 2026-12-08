<script setup lang="ts">
const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ defaultDate: string, currency: string, busy: boolean, error?: string }>()
const emit = defineEmits<{ save: [value: { date: string, reference: string | null, description: string, amount: number }] }>()
const form = reactive({ date: '', reference: '', description: '', amount: 0 })
watch(open, (value) => {
  if (value) Object.assign(form, { date: props.defaultDate, reference: '', description: '', amount: 0 })
})
const valid = computed(() => form.description.trim().length >= 3 && Boolean(form.amount) && Boolean(form.date))
function save() {
  if (valid.value && !props.busy) emit('save', { date: form.date, reference: form.reference.trim() || null, description: form.description.trim(), amount: form.amount })
}
</script>

<template>
  <UModal v-model:open="open" title="Partida solo del estado de cuenta" description="Cargo o abono que el proveedor reporta y no está en el sistema.">
    <template #body>
      <form id="statement-extra" class="grid gap-4 sm:grid-cols-2" @submit.prevent="save">
        <UFormField label="Fecha">
          <PurchasesPurchaseDate v-model="form.date" />
        </UFormField>
        <UFormField label="Referencia" hint="Opcional">
          <UInput v-model="form.reference" :maxlength="120" class="w-full" />
        </UFormField>
        <UFormField label="Concepto" required class="sm:col-span-2">
          <UInput v-model="form.description" :maxlength="250" class="w-full" />
        </UFormField>
        <UFormField :label="`Importe (${currency})`" hint="Positivo = cargo; negativo = abono" class="sm:col-span-2">
          <UInputNumber
            v-model="form.amount"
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
          form="statement-extra"
          label="Agregar"
          :loading="busy"
          :disabled="!valid"
        />
      </div>
    </template>
  </UModal>
</template>

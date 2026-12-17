<script setup lang="ts">
import type { SiigoProduct } from '~/types/siigo'

const props = defineProps<{ product: SiigoProduct, triggerClass?: string }>()
const open = defineModel<boolean>('open', { default: false })
const { saving, errorMessage, ambiguous, checking, lookupResults, save, check } = useProductMutation()
const label = computed(() => props.product.active === false ? 'Activar' : 'Desactivar')
// The dialog keeps the action it was opened for: refreshing the product while
// it is open must not turn it into the opposite action.
const activating = shallowRef(false)
watch(open, (value) => {
  if (value) activating.value = props.product.active === false
}, { immediate: true })
// A pending write replaces the dialog with a link; leave it closed so it does
// not reappear by itself once the write is resolved.
watch(() => props.product.internal?.syncPending, (pending) => {
  if (pending) open.value = false
})
const actionLabel = computed(() => activating.value ? 'Activar' : 'Desactivar')
const refreshing = shallowRef(false)
const busy = computed(() => saving.value || refreshing.value)
async function refreshPage() {
  refreshing.value = true
  // Reloads the product shown by the page too, so callers must not request it again.
  // A failed refresh must not invite a second write.
  await refreshNuxtData().catch(() => undefined)
  refreshing.value = false
}
async function confirm() {
  if (busy.value) return
  if (await save({ active: activating.value }, props.product.id)) {
    await refreshPage()
    open.value = false
  }
}
async function checkResult() {
  const confirmed = await check(props.product.id)
  // A lookup by id synchronizes the product without confirming the write, so
  // the page is reloaded in both cases but the dialog only closes when confirmed.
  if (lookupResults.value.length) await refreshPage()
  if (confirmed) open.value = false
}
</script>

<template>
  <AppButton
    v-if="product.internal?.syncPending"
    :to="`/productos/${product.id}/editar`"
    label="Resolver guardado pendiente"
    :class="triggerClass"
    intent="secondary"
  />
  <UModal
    v-else
    v-model:open="open"
    :title="`${actionLabel} producto`"
    :description="`${product.code} · ${product.name}`"
  >
    <AppButton
      :label="label"
      :icon="product.active === false ? 'i-lucide-circle-check' : 'i-lucide-ban'"
      :class="triggerClass"
      class="cursor-pointer"
      intent="secondary"
      :color="product.active === false ? 'neutral' : 'error'"
      variant="subtle"
    />
    <template #body>
      <div class="space-y-4">
        <p>{{ activating ? 'El producto volverá a estar disponible para pedidos nuevos.' : 'El producto dejará de estar disponible para pedidos nuevos. Los pedidos anteriores se conservan.' }}</p>
        <UAlert v-if="errorMessage" :title="errorMessage" color="error" />
        <template v-if="ambiguous">
          <AppButton :to="`/productos/${product.id}/editar`" label="Resolver guardado pendiente" />
          <AppButton label="Consultar resultado en Siigo" :loading="checking || refreshing" @click="checkResult" />
          <p v-for="result in lookupResults" :key="result.id">
            Estado actual: {{ result.active ? 'Activo' : 'Inactivo' }}
          </p>
        </template>
        <div class="flex justify-end gap-3">
          <AppButton
            label="Cerrar"
            intent="secondary"
            :disabled="busy"
            @click="open = false"
          />
          <AppButton
            :label="actionLabel"
            :color="activating ? 'primary' : 'error'"
            :disabled="ambiguous || busy"
            :loading="busy"
            @click="confirm"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>

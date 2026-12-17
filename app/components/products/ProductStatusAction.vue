<script setup lang="ts">
import type { SiigoProduct } from '~/types/siigo'

const props = defineProps<{ product: SiigoProduct, triggerClass?: string }>()
const open = defineModel<boolean>('open', { default: false })
const { saving, errorMessage, ambiguous, checking, lookupResults, save, check, clearPending } = useProductMutation()
const toast = useToast()
const label = computed(() => props.product.active === false ? 'Activar' : 'Desactivar')
// The dialog keeps the action it was opened for: refreshing the product while
// it is open must not turn it into the opposite action. An unconfirmed write
// also keeps it when the dialog is reopened, so the lookup is compared against
// the action that was actually sent.
const activating = shallowRef(false)
const retryMessage = shallowRef('')
watch(open, (value) => {
  if (!value || ambiguous.value) return
  activating.value = props.product.active === false
  retryMessage.value = ''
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
  retryMessage.value = ''
  // An earlier lookup says nothing about the write that starts now.
  lookupResults.value = []
  if (await save({ active: activating.value }, props.product.id)) {
    await refreshPage()
    open.value = false
  }
}
async function checkResult() {
  const confirmed = await check(props.product.id)
  const current = lookupResults.value[0]
  // A failed lookup keeps the dialog blocked.
  if (!current) return
  await refreshPage()
  if (confirmed) {
    open.value = false
    return
  }
  // A lookup by id shows the current data without confirming the write. While
  // a write is still pending it must be resolved before sending another one.
  // The reloaded product reaches the props on the next tick.
  await nextTick()
  if (current.internal?.syncPending || props.product.internal?.syncPending) return
  const applied = (current.active !== false) === activating.value
  // Deactivating also turns off every availability in the app. If that part is
  // missing, the server completes it on retry without writing to Siigo again.
  const incomplete = applied && !activating.value && Object.values(current.internal?.availability ?? {}).some(Boolean)
  clearPending()
  if (applied && !incomplete) {
    open.value = false
    toast.add({ title: activating.value ? 'Producto activado' : 'Producto desactivado', description: 'Siigo confirmó el cambio.', color: 'success' })
    return
  }
  retryMessage.value = incomplete
    ? 'El producto ya está inactivo en Siigo, pero sigue disponible en la aplicación. Vuelve a desactivarlo para completar el cambio.'
    : 'Siigo no aplicó el cambio. Puedes volver a intentarlo.'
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
        <UAlert
          v-if="retryMessage"
          role="alert"
          :title="retryMessage"
          color="warning"
          variant="subtle"
        />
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

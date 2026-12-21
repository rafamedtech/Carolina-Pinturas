<script setup lang="ts">
import { canClearInvoiceRequirement } from '~/utils/roleAccess'

const props = defineProps<{
  requiresInvoice: boolean
  saving: boolean
  /** El cliente factura y se administra en Siigo (interno o «Requiere factura»); solo afecta la advertencia del admin. */
  managedInSiigo?: boolean
  /** Cambia para descartar un interruptor ya movido y volver al valor real, sin remontar el control. */
  resetSignal?: number
}>()

const emit = defineEmits<{
  save: [requiresInvoice: boolean]
}>()

const { canWrite, user } = useAuth()
const selected = shallowRef(props.requiresInvoice)

watch(() => props.requiresInvoice, (value) => {
  selected.value = value
})

watch(() => props.resetSignal, () => {
  selected.value = props.requiresInvoice
})

// Regla única (servidor y UI): el bloqueo aplica solo al paso de true a false, que
// únicamente hace un administrador. Activar no se bloquea para ningún rol de captura.
const isAdmin = computed(() => canClearInvoiceRequirement(user.value?.role))
const locked = computed(() => props.requiresInvoice && !isAdmin.value)
// Desmarcarla vuelve editable al cliente desde Pinturas (domicilio recortado a 20 caracteres).
const adminWarning = computed(() => Boolean(props.managedInSiigo) && props.requiresInvoice && isAdmin.value)
const noteId = useId()
const describedBy = computed(() => (locked.value || adminWarning.value ? noteId : undefined))

const changed = computed(() => selected.value !== props.requiresInvoice)
</script>

<template>
  <div class="flex flex-wrap items-center gap-3">
    <USwitch
      v-model="selected"
      label="Requiere factura"
      :disabled="saving || !canWrite || locked"
      :aria-describedby="describedBy"
    />
    <UButton
      v-if="canWrite && !locked"
      label="Guardar facturación"
      icon="i-lucide-save"
      size="sm"
      variant="outline"
      :loading="saving"
      :disabled="!changed || saving"
      @click="emit('save', selected)"
    />
    <p
      v-if="locked"
      :id="noteId"
      class="w-full text-sm text-muted"
      data-testid="invoice-requirement-locked"
    >
      {{ managedInSiigo ? 'Solo un administrador puede cambiarlo; se administra en Siigo.' : 'Solo un administrador puede dejar de requerir factura.' }}
    </p>
    <p
      v-else-if="adminWarning"
      :id="noteId"
      class="w-full text-sm text-warning"
      data-testid="invoice-requirement-warning"
    >
      Si lo desmarcas, el cliente se podrá editar desde Pinturas y su domicilio volverá a recortarse a 20 caracteres.
    </p>
  </div>
</template>

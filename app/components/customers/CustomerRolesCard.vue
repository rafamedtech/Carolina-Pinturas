<script setup lang="ts">
const props = defineProps<{
  customer: boolean
  supplier: boolean
  editable: boolean
  saving: boolean
  /** Por qué no se pueden cambiar los roles (se enlaza a los interruptores con aria-describedby). */
  lockedMessage?: string
  /** Cambia para descartar interruptores ya movidos y volver a los valores reales. */
  resetSignal?: number
}>()

const emit = defineEmits<{
  save: [roles: { customer: boolean, supplier: boolean }]
}>()

const customerRole = shallowRef(props.customer)
const supplierRole = shallowRef(props.supplier)

watch(() => [props.customer, props.supplier] as const, ([customer, supplier]) => {
  customerRole.value = customer
  supplierRole.value = supplier
})

watch(() => props.resetSignal, () => {
  customerRole.value = props.customer
  supplierRole.value = props.supplier
})

const noteId = useId()
const describedBy = computed(() => (!props.editable && props.lockedMessage ? noteId : undefined))

const valid = computed(() => customerRole.value || supplierRole.value)
const changed = computed(() =>
  customerRole.value !== props.customer || supplierRole.value !== props.supplier
)

function save() {
  if (!valid.value || !changed.value) return
  emit('save', { customer: customerRole.value, supplier: supplierRole.value })
}
</script>

<template>
  <UCard>
    <template #header>
      <div>
        <h2 class="font-semibold text-highlighted">
          Roles en la aplicación
        </h2>
        <p class="mt-1 text-sm text-muted">
          Siigo API no distingue cuando un tercero tiene ambos roles.
        </p>
      </div>
    </template>

    <div class="flex flex-col gap-4">
      <USwitch
        v-model="customerRole"
        label="Cliente"
        description="Aparece en el catálogo de Clientes."
        :disabled="!editable || saving"
        :aria-describedby="describedBy"
      />
      <USwitch
        v-model="supplierRole"
        label="Proveedor"
        description="Aparece en Proveedores y puede asociarse a gastos."
        :disabled="!editable || saving"
        :aria-describedby="describedBy"
      />
      <p
        v-if="!editable && lockedMessage"
        :id="noteId"
        class="text-sm text-muted"
        data-testid="roles-locked"
      >
        {{ lockedMessage }}
      </p>
      <p v-if="!valid" class="text-sm text-error">
        Selecciona al menos un rol.
      </p>
      <UButton
        v-if="editable"
        label="Guardar roles"
        icon="i-lucide-save"
        :loading="saving"
        :disabled="!valid || !changed || saving"
        class="self-start"
        @click="save"
      />
    </div>
  </UCard>
</template>

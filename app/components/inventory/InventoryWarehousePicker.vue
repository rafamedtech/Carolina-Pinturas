<script setup lang="ts">
import type { InventorySettings, InventoryWarehouse } from '#shared/types/inventory'

const props = withDefaults(defineProps<{ disabled?: boolean, readonly?: boolean, description?: string }>(), { disabled: false, readonly: false, description: undefined })
const model = defineModel<string>({ default: '' })
const { data, error, status } = useFetch<{ settings: InventorySettings, warehouses: InventoryWarehouse[] }>('/api/orders/inventory-context', { lazy: true, server: false })
const loading = computed(() => status.value === 'idle' || status.value === 'pending')
const items = computed(() => data.value?.warehouses.map(w => ({ label: `${w.code} · ${w.name}`, value: w.id })) ?? [])
// La lista solo trae almacenes activos: un almacén ya desactivado no se muestra como otro.
const readonlyLabel = computed(() => {
  if (!model.value) return 'Sin almacén asignado'
  return items.value.find(item => item.value === model.value)?.label ?? 'Almacén inactivo'
})
</script>

<template>
  <UFormField
    v-if="loading || data?.settings.enabledAt || error"
    label="Almacén de inventario interno"
    :description="props.description"
    :error="error ? 'No se pudieron cargar los almacenes.' : undefined"
  >
    <USkeleton v-if="props.readonly && loading" class="h-5 w-40" />
    <p v-else-if="props.readonly" class="text-sm font-medium text-highlighted" data-testid="warehouse-readonly">
      {{ readonlyLabel }}
    </p>
    <USelect
      v-else
      v-model="model"
      :items="items"
      placeholder="Selecciona un almacén"
      :loading="loading"
      :disabled="disabled || loading || Boolean(error)"
      class="w-full"
    />
  </UFormField>
</template>

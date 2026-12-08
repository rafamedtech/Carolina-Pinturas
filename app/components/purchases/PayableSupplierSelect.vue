<script setup lang="ts">
import type { SiigoCustomer, SiigoListResponse } from '~/types/siigo'

const model = defineModel<string>({ required: true })
defineProps<{ disabled?: boolean }>()
const { data, error, status, refresh } = useFetch<SiigoListResponse<SiigoCustomer>>('/api/siigo/customers', {
  query: { all: 'true', customer_type: 'Supplier' },
  key: 'payable-suppliers',
  lazy: true,
  server: false
})
const items = computed(() => data.value?.results.filter(p => p.active !== false).map(p => ({
  label: p.commercial_name || p.name.join(' '),
  description: p.rfc_id || p.identification || undefined,
  value: p.id
})) ?? [])
</script>

<template>
  <div v-if="error" class="flex items-center gap-2">
    <p class="text-sm text-error">
      Proveedores de Siigo no disponibles.
    </p>
    <UButton
      label="Reintentar"
      icon="i-lucide-refresh-cw"
      color="neutral"
      variant="outline"
      size="sm"
      @click="refresh()"
    />
  </div>
  <USelectMenu
    v-else
    v-model="model"
    :items="items"
    value-key="value"
    :loading="status === 'idle' || status === 'pending'"
    :disabled="disabled"
    placeholder="Selecciona un proveedor"
    :search-input="{ placeholder: 'Buscar proveedor o RFC' }"
    :filter-fields="['label', 'description']"
    class="w-full"
  />
</template>

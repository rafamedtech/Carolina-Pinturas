<script setup lang="ts">
import type { InventorySettings, InventoryWarehouse } from '#shared/types/inventory'

const { data, status, error: loadError, refresh } = useFetch<{ settings: InventorySettings, warehouses: InventoryWarehouse[] }>('/api/orders/inventory-context', { lazy: true, server: false })
const selected = shallowRef('')
watch(() => data.value?.settings.defaultOrderWarehouseId, (value) => {
  selected.value = value ?? ''
}, { immediate: true })
const { busy, error, run } = useInventoryAction(() => refresh())
const items = computed(() => data.value?.warehouses.map(w => ({ label: `${w.code} · ${w.name}`, value: w.id })) ?? [])
const loading = computed(() => status.value === 'idle' || status.value === 'pending')
const unchanged = computed(() => !selected.value || selected.value === data.value?.settings.defaultOrderWarehouseId)

async function save() {
  if (!data.value || unchanged.value) return
  await run({ action: 'defaultOrderWarehouse', warehouseId: selected.value, version: data.value.settings.version })
}
</script>

<template>
  <section aria-labelledby="settings-default-warehouse-title" class="space-y-4">
    <DetailSectionHeading
      title="Almacén de los pedidos"
      title-id="settings-default-warehouse-title"
      description="Los pedidos nuevos salen de este almacén. Solo administración puede elegir otro en cada pedido."
    />
    <UAlert v-if="loadError" title="No se pudo cargar la configuración." color="error">
      <template #actions>
        <AppButton label="Reintentar" intent="secondary" @click="refresh()" />
      </template>
    </UAlert>
    <template v-else>
      <UAlert
        v-if="error"
        :title="error"
        color="error"
      >
        <template #actions>
          <AppButton label="Recargar" intent="secondary" @click="error = ''; refresh()" />
        </template>
      </UAlert>
      <UAlert
        v-if="!loading && !data?.settings.defaultOrderWarehouseId"
        title="Sin almacén por omisión"
        description="Los pedidos nuevos se guardan sin almacén hasta que elijas uno."
        color="warning"
        variant="subtle"
      />
      <div class="flex flex-col gap-3 sm:flex-row sm:items-end">
        <UFormField label="Almacén por omisión" class="w-full sm:max-w-sm">
          <USelect
            v-model="selected"
            :items="items"
            placeholder="Selecciona un almacén"
            :loading="loading"
            :disabled="loading || busy"
            class="w-full"
          />
        </UFormField>
        <AppButton
          label="Guardar"
          :loading="busy"
          :disabled="unchanged || busy"
          @click="save()"
        />
      </div>
    </template>
  </section>
</template>

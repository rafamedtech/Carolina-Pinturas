<script setup lang="ts">
import type { CvrServiceOrderOption } from '~/utils/cvrServiceOrder'

/**
 * Orden de trabajo de Carrocería (CVR) para un pedido interno nuevo. El pedido se vincula al
 * guardarse; el servidor vuelve a validar la orden en CVR antes de crearlo.
 * Sin tarjeta propia: va dentro de «Orden de trabajo e información general» (OrderCustomerFields).
 */
const props = withDefaults(defineProps<{
  disabled?: boolean
}>(), {
  disabled: false
})

const selected = defineModel<CvrServiceOrderOption | null>({ required: true })
const { searchTerm, menuOpen, loading, loadError, results, items, refresh } = useCvrServiceOrderSearch(() => !props.disabled)
const selectedVehicle = computed(() => selected.value
  ? `${selected.value.vehicle.make} ${selected.value.vehicle.model} ${selected.value.vehicle.year}`
  : '')

function select(serviceOrderId: string) {
  const order = results.value.find(candidate => candidate.id === serviceOrderId)
  if (order) selected.value = order
  menuOpen.value = false
}
</script>

<template>
  <div>
    <UFormField
      name="cvrServiceOrderId"
      label="Orden de trabajo de CVR"
      description="El pedido queda ligado a esta orden. Busca por folio, Unidad o cliente."
      required
    >
      <USelectMenu
        v-model:open="menuOpen"
        v-model:search-term="searchTerm"
        :model-value="selected?.id"
        :items="items"
        value-key="value"
        ignore-filter
        :loading="loading"
        :disabled="disabled"
        :search-input="{ placeholder: 'Buscar por folio, Unidad o cliente', icon: 'i-lucide-search' }"
        :placeholder="selected ? 'Cambiar orden' : 'Seleccionar orden'"
        aria-label="Orden de trabajo de CVR"
        class="w-full"
        @update:model-value="(value: string) => select(value)"
      >
        <template #item-label="{ item }">
          <span class="font-semibold text-highlighted">{{ item.unit || item.vehicle }}</span>
          <span v-if="item.unit" class="text-muted"> · {{ item.vehicle }}</span>
        </template>
        <template #item-description="{ item }">
          <span class="font-medium text-default">{{ item.customerName }}</span>
          <span class="text-muted"> · {{ item.label }}</span>
        </template>
        <template #empty>
          <div class="flex flex-col items-center gap-2 py-1" role="status">
            <span class="text-sm" :class="loadError ? 'text-error' : 'text-muted'">
              {{ loadError || (loading ? 'Buscando en CVR…' : 'No hay órdenes de Carrocería que coincidan.') }}
            </span>
            <UButton
              v-if="loadError"
              label="Reintentar"
              icon="i-lucide-refresh-cw"
              color="neutral"
              variant="outline"
              size="sm"
              @click="refresh()"
            />
          </div>
        </template>
      </USelectMenu>
    </UFormField>

    <div class="mt-4" aria-live="polite">
      <div
        v-if="selected"
        class="grid gap-4 rounded-lg border border-default bg-elevated/50 p-3 sm:grid-cols-2"
      >
        <div>
          <p class="text-sm text-muted">
            Vehículo
          </p>
          <p class="font-semibold text-highlighted">
            {{ selected.vehicle.unitAlias || selectedVehicle }}
            <span v-if="selected.vehicle.unitAlias" class="font-normal text-muted">· {{ selectedVehicle }}</span>
          </p>
        </div>
        <div>
          <p class="text-sm text-muted">
            Cliente del taller
          </p>
          <p class="font-semibold text-highlighted">
            {{ selected.customerName }}
          </p>
        </div>
        <div>
          <p class="text-sm text-muted">
            Folio
          </p>
          <p class="font-medium">
            {{ selected.orderNumber }}
          </p>
        </div>
      </div>
      <p v-else class="text-sm text-muted">
        Sin orden seleccionada. Es obligatoria para guardar el pedido.
      </p>
    </div>
  </div>
</template>

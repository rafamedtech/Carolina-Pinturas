<script setup lang="ts">
import { cvrServiceOrderStatusLabel, type CvrServiceOrderOption } from '~/utils/cvrServiceOrder'

/**
 * Orden de trabajo de Carrocería (CVR) para un pedido interno nuevo. El pedido se vincula al
 * guardarse; el servidor vuelve a validar la orden en CVR antes de crearlo.
 */
const props = withDefaults(defineProps<{
  disabled?: boolean
}>(), {
  disabled: false
})

const selected = defineModel<CvrServiceOrderOption | null>({ required: true })
const { searchTerm, menuOpen, loading, loadError, results, items, refresh } = useCvrServiceOrderSearch(() => !props.disabled)

function select(serviceOrderId: string) {
  const order = results.value.find(candidate => candidate.id === serviceOrderId)
  if (order) selected.value = order
  menuOpen.value = false
}
</script>

<template>
  <UCard class="shrink-0">
    <template #header>
      <div class="flex items-center justify-between gap-2">
        <h2 class="font-semibold text-primary">
          Orden de trabajo
        </h2>
        <UBadge
          label="Carrocería CVR"
          color="neutral"
          variant="subtle"
          icon="i-lucide-car"
        />
      </div>
    </template>

    <UFormField
      name="cvrServiceOrderId"
      label="Orden de trabajo de CVR"
      description="El pedido queda ligado a esta orden. Busca por folio, placa o cliente."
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
        :search-input="{ placeholder: 'Buscar por folio, placa o cliente', icon: 'i-lucide-search' }"
        :placeholder="selected ? 'Cambiar orden' : 'Seleccionar orden'"
        aria-label="Orden de trabajo de CVR"
        class="w-full"
        @update:model-value="(value: string) => select(value)"
      >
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
            Folio
          </p>
          <p class="font-semibold text-highlighted">
            {{ selected.orderNumber }}
          </p>
        </div>
        <div>
          <p class="text-sm text-muted">
            Estado en CVR
          </p>
          <p class="font-medium">
            {{ cvrServiceOrderStatusLabel(selected.status) }}
          </p>
        </div>
        <div>
          <p class="text-sm text-muted">
            Vehículo
          </p>
          <p class="font-medium">
            {{ selected.vehicle.make }} {{ selected.vehicle.model }} {{ selected.vehicle.year }}
            <span v-if="selected.vehicle.licensePlate" class="text-muted">· {{ selected.vehicle.licensePlate }}</span>
          </p>
        </div>
        <div>
          <p class="text-sm text-muted">
            Cliente del taller
          </p>
          <p class="font-medium">
            {{ selected.customerName }}
          </p>
        </div>
      </div>
      <p v-else class="text-sm text-muted">
        Sin orden seleccionada. Es obligatoria para guardar el pedido.
      </p>
    </div>
  </UCard>
</template>

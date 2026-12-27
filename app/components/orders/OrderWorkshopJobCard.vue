<script setup lang="ts">
import type { SalesOrderDetail } from '~/types/orders'

/**
 * Trabajo del taller de un pedido interno de Carrocería: orden de trabajo de CVR vinculada y la copia
 * de Unidad, vehículo y cliente guardada al vincularla (CVR-21, CVR-22.1). Sin Unidad se muestra solo el vehículo.
 * El selector aparece solo si el cliente del pedido representa a Carrocería: sin vínculo, para los
 * roles que vinculan; con vínculo («Cambiar orden» y «Quitar»), solo para admin.
 * Un vínculo ya guardado se muestra siempre, aunque el cliente haya cambiado.
 */
const props = withDefaults(defineProps<{
  orderId: string
  version: number
  cvrWorkshop: SalesOrderDetail['cvrWorkshop']
  cvrServiceOrder: SalesOrderDetail['cvrServiceOrder']
  canEdit: boolean
  /** Cambiar o quitar una orden ya vinculada es solo de admin (en cualquier estado). */
  canChangeLinkedOrder?: boolean
}>(), {
  canChangeLinkedOrder: false
})

const emit = defineEmits<{
  saved: []
}>()

const toast = useToast()
const saving = shallowRef(false)
const selectable = computed(() => props.canEdit
  && props.cvrWorkshop === 'carroceria'
  && (!props.cvrServiceOrder || props.canChangeLinkedOrder))
const { searchTerm, menuOpen, loading, loadError, items, refresh } = useCvrServiceOrderSearch(selectable)

async function link(serviceOrderId: string | null) {
  if (saving.value || serviceOrderId === (props.cvrServiceOrder?.id ?? null)) return
  saving.value = true
  try {
    await $fetch(`/api/orders/${encodeURIComponent(props.orderId)}/cvr-order`, {
      method: 'PATCH',
      body: { cvrServiceOrderId: serviceOrderId, version: props.version }
    })
    toast.add({
      title: serviceOrderId ? 'Orden de CVR vinculada' : 'Vínculo con CVR eliminado',
      color: 'success'
    })
    menuOpen.value = false
    emit('saved')
  } catch (linkError: unknown) {
    toast.add({
      title: 'No se pudo actualizar la orden de CVR',
      description: (linkError as { data?: { statusMessage?: string } }).data?.statusMessage
        || 'Intenta de nuevo. El pedido no cambió.',
      color: 'error'
    })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="font-semibold text-primary">
          Trabajo del taller
        </h2>
        <UBadge
          v-if="cvrServiceOrder"
          color="primary"
          variant="subtle"
          size="md"
          icon="i-lucide-link"
          :label="cvrServiceOrder.folio"
        />
      </div>
    </template>

    <dl v-if="cvrServiceOrder" class="grid gap-4 sm:grid-cols-2">
      <div>
        <dt class="text-sm text-muted">
          Vehículo
        </dt>
        <dd class="mt-1 font-medium">
          {{ cvrServiceOrder.unit || cvrServiceOrder.vehicle || '—' }}
          <span v-if="cvrServiceOrder.unit && cvrServiceOrder.vehicle" class="font-normal text-muted">· {{ cvrServiceOrder.vehicle }}</span>
        </dd>
      </div>
      <div>
        <dt class="text-sm text-muted">
          Cliente del taller
        </dt>
        <dd class="mt-1 font-medium">
          {{ cvrServiceOrder.customerName || '—' }}
        </dd>
      </div>
    </dl>
    <p v-else class="text-sm text-muted">
      Sin orden de trabajo vinculada.
    </p>

    <div v-if="selectable" class="mt-4 flex flex-wrap items-center gap-2 border-t border-default pt-4">
      <!-- El folio vinculado vive en el encabezado; el selector se remonta tras guardar para volver al placeholder. -->
      <USelectMenu
        :key="cvrServiceOrder?.id ?? 'sin-vinculo'"
        v-model:open="menuOpen"
        v-model:search-term="searchTerm"
        :model-value="undefined"
        :items="items"
        value-key="value"
        ignore-filter
        :loading="loading"
        :disabled="saving"
        :search-input="{ placeholder: 'Buscar por folio, Unidad o cliente', icon: 'i-lucide-search' }"
        :placeholder="cvrServiceOrder ? 'Cambiar orden' : 'Seleccionar orden'"
        aria-label="Orden de trabajo de CVR"
        class="w-full max-w-xs"
        @update:model-value="(value: string) => link(value)"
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
      <UButton
        v-if="cvrServiceOrder"
        label="Quitar"
        :aria-label="`Quitar vínculo con ${cvrServiceOrder.folio}`"
        icon="i-lucide-unlink"
        color="neutral"
        variant="ghost"
        :loading="saving"
        :disabled="saving"
        @click="link(null)"
      />
    </div>
  </UCard>
</template>

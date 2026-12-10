<script setup lang="ts">
import { formatDateTime } from '~/utils/datetime'
import type { SalesOrderDetail } from '~/types/orders'

/**
 * Trabajo del taller de un pedido interno de Carrocería: orden de trabajo de CVR vinculada y la copia
 * de vehículo, placas y cliente guardada al vincularla (CVR-21).
 * El selector aparece solo si el cliente del pedido representa a Carrocería;
 * un vínculo ya guardado se muestra siempre, aunque el cliente haya cambiado.
 */
const props = withDefaults(defineProps<{
  orderId: string
  version: number
  cvrWorkshop: SalesOrderDetail['cvrWorkshop']
  cvrServiceOrder: SalesOrderDetail['cvrServiceOrder']
  canEdit: boolean
  /** Un pedido de Carrocería (no cotización) solo pierde su orden si lo hace admin. */
  canUnlink?: boolean
}>(), {
  canUnlink: true
})

const emit = defineEmits<{
  saved: []
}>()

const toast = useToast()
const saving = shallowRef(false)
const selectable = computed(() => props.canEdit && props.cvrWorkshop === 'carroceria')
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
          {{ cvrServiceOrder.vehicle || '—' }}
        </dd>
      </div>
      <div>
        <dt class="text-sm text-muted">
          Placas
        </dt>
        <dd class="mt-1 font-medium">
          {{ cvrServiceOrder.plate || '—' }}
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
      <div>
        <dt class="text-sm text-muted">
          Vinculada
        </dt>
        <dd class="mt-1 text-sm">
          {{ formatDateTime(cvrServiceOrder.linkedAt) }}
          <span class="block break-all text-muted">{{ cvrServiceOrder.linkedByEmail }}</span>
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
        :search-input="{ placeholder: 'Buscar por folio, placa o cliente', icon: 'i-lucide-search' }"
        :placeholder="cvrServiceOrder ? 'Cambiar orden' : 'Seleccionar orden'"
        aria-label="Orden de trabajo de CVR"
        class="w-full max-w-xs"
        @update:model-value="(value: string) => link(value)"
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
      <UButton
        v-if="cvrServiceOrder && canUnlink"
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

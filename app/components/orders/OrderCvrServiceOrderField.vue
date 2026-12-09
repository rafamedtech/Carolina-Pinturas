<script setup lang="ts">
import { refDebounced } from '@vueuse/core'
import type { SalesOrderDetail } from '~/types/orders'
import { cvrServiceOrderStatusLabel, type CvrServiceOrderOption } from '~/utils/cvrServiceOrder'

/**
 * CVR-21 · Orden de trabajo de Carrocería (CVR) vinculada a un pedido interno.
 * El selector aparece solo si el cliente del pedido representa a Carrocería;
 * un vínculo ya guardado se muestra siempre, aunque el cliente haya cambiado.
 */
const props = defineProps<{
  orderId: string
  version: number
  cvrWorkshop: SalesOrderDetail['cvrWorkshop']
  cvrServiceOrder: SalesOrderDetail['cvrServiceOrder']
  canEdit: boolean
}>()

const emit = defineEmits<{
  saved: []
}>()

const toast = useToast()
const searchTerm = shallowRef('')
const debouncedSearch = refDebounced(searchTerm, 300)
const menuOpen = shallowRef(false)
const saving = shallowRef(false)
const selectable = computed(() => props.canEdit && props.cvrWorkshop === 'carroceria')

const { data: options, status, error, refresh } = useFetch<CvrServiceOrderOption[]>('/api/cvr/service-orders', {
  query: computed(() => ({ search: debouncedSearch.value })),
  server: false,
  lazy: true,
  immediate: false,
  watch: false,
  default: () => []
})

watch([menuOpen, debouncedSearch], ([open]) => {
  if (open && selectable.value) refresh()
})

const loading = computed(() => status.value === 'pending')
const loadError = computed(() => error.value?.data?.statusMessage || (error.value ? 'No fue posible consultar CVR.' : ''))
// Con error no se muestran resultados anteriores: el aviso y «Reintentar» quedan visibles.
const items = computed(() => (error.value ? [] : options.value ?? []).map(order => ({
  value: order.id,
  label: order.orderNumber,
  description: [
    `${order.vehicle.make} ${order.vehicle.model} ${order.vehicle.year}`,
    order.vehicle.licensePlate,
    order.customerName,
    cvrServiceOrderStatusLabel(order.status)
  ].filter(Boolean).join(' · ')
})))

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
  <div class="mt-4 border-t border-default pt-4">
    <p class="text-sm text-muted">
      Orden de trabajo CVR (Carrocería)
    </p>

    <div class="mt-2 flex flex-wrap items-center gap-2">
      <UBadge
        v-if="cvrServiceOrder"
        color="primary"
        variant="subtle"
        size="md"
        icon="i-lucide-link"
        :label="cvrServiceOrder.folio"
      />
      <span v-else class="text-sm text-muted">Sin orden vinculada</span>

      <template v-if="selectable">
        <!-- El folio vinculado vive en el badge; el selector se remonta tras guardar para volver al placeholder. -->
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
      </template>
    </div>
  </div>
</template>

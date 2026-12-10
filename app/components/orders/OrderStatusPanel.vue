<script setup lang="ts">
import type { OrderStatus, SalesOrderDetail, SalesOrderTimelineItem } from '~/types/orders'

const props = defineProps<{
  order: SalesOrderDetail
  statuses: OrderStatus[]
  saving: boolean
  entries: readonly SalesOrderTimelineItem[]
  editable?: boolean
  disabled?: boolean
}>()

const statusKey = defineModel<string>('statusKey', { required: true })
const note = defineModel<string>('note', { required: true })

const statusOptions = computed(() => props.statuses.map(status => ({
  label: status.label,
  value: status.key
})))

const historyModalOpen = shallowRef(false)
</script>

<template>
  <UCard>
    <template #header>
      <h2 class="font-semibold text-primary">
        Seguimiento
      </h2>
    </template>

    <div class="space-y-4">
      <div v-if="editable" class="flex items-end gap-2">
        <UFormField label="Estado" class="flex-1">
          <USelect
            v-model="statusKey"
            :items="statusOptions"
            value-key="value"
            :disabled="saving || disabled"
            class="w-full"
          />
        </UFormField>

        <UFormField label="Nota del cambio" class="hidden flex-1 sm:block">
          <UInput
            v-model="note"
            :disabled="saving || disabled"
            placeholder="Opcional"
            class="w-full"
          />
        </UFormField>

        <div class="sm:hidden">
          <UPopover :content="{ align: 'end' }">
            <UButton
              icon="i-lucide-sticky-note"
              color="neutral"
              variant="ghost"
              :aria-label="note ? 'Editar nota del cambio' : 'Agregar nota del cambio'"
              :disabled="saving || disabled"
            />
            <template #content>
              <UTextarea
                v-model="note"
                :rows="3"
                :disabled="saving || disabled"
                placeholder="Nota del cambio (opcional)"
                class="m-3 w-72"
                :ui="{ base: 'resize-none' }"
              />
            </template>
          </UPopover>
        </div>
      </div>

      <div :class="{ 'border-t border-default pt-4': editable }">
        <div class="mb-3 flex items-center justify-between gap-2">
          <h3 class="text-sm font-medium text-muted">
            Historial del pedido
          </h3>
          <UButton
            label="Ver todos"
            color="neutral"
            variant="ghost"
            size="sm"
            @click="historyModalOpen = true"
          />
        </div>

        <OrdersOrderHistoryList :entries="entries" :collapse-after="2" />
      </div>
    </div>

    <UModal
      v-model:open="historyModalOpen"
      title="Historial del pedido"
      description="Estados, ediciones, partidas, pagos y documentos del pedido."
      :ui="{ content: 'sm:max-w-2xl' }"
    >
      <template #body>
        <OrdersOrderHistoryList :entries="entries" filterable />
      </template>
    </UModal>
  </UCard>
</template>

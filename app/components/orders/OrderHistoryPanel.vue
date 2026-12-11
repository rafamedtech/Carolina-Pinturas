<script setup lang="ts">
import type { SalesOrderTimelineItem } from '~/types/orders'

// Dos raíces (contenido + modal): las clases del padre van al contenido.
defineOptions({ inheritAttrs: false })

withDefaults(defineProps<{
  entries: readonly SalesOrderTimelineItem[]
  /** `section`: bloque dentro de otra tarjeta (Seguimiento). `card`: tarjeta propia. */
  variant?: 'section' | 'card'
  emptyText?: string
}>(), {
  variant: 'section',
  emptyText: undefined
})

const historyModalOpen = shallowRef(false)
</script>

<template>
  <UCard v-if="variant === 'card'" v-bind="$attrs">
    <template #header>
      <div class="flex items-center justify-between gap-2">
        <h2 class="font-semibold text-primary">
          Historial del pedido
        </h2>
        <UButton
          v-if="entries.length"
          label="Ver todos"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="historyModalOpen = true"
        />
      </div>
    </template>

    <OrdersOrderHistoryList :entries="entries" :collapse-after="2" :empty-text="emptyText" />
  </UCard>

  <div v-else v-bind="$attrs">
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

    <OrdersOrderHistoryList :entries="entries" :collapse-after="2" :empty-text="emptyText" />
  </div>

  <UModal
    v-model:open="historyModalOpen"
    title="Historial del pedido"
    description="Estados, ediciones, partidas, pagos y documentos del pedido."
    :ui="{ content: 'sm:max-w-2xl' }"
  >
    <template #body>
      <OrdersOrderHistoryList :entries="entries" filterable :empty-text="emptyText" />
    </template>
  </UModal>
</template>

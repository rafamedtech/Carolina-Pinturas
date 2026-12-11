<script setup lang="ts">
import type { SiigoProduct } from '~/types/siigo'

defineProps<{
  products: SiigoProduct[]
  loading: boolean
  disabled: boolean
  quoteMode?: boolean
}>()

const emit = defineEmits<{
  add: [product: SiigoProduct, quantity: number]
}>()

// El modal queda abierto para agregar varios productos seguidos; el editor
// confirma con un toast cuando la partida ya existe.
const open = defineModel<boolean>('open', { required: true })
</script>

<template>
  <UModal
    v-model:open="open"
    title="Agregar producto"
    :description="`Busca un producto y agrégalo a las partidas ${quoteMode ? 'de la cotización' : 'del pedido'}.`"
    :ui="{ content: 'sm:max-w-2xl' }"
  >
    <template #body>
      <OrdersOrderProductPicker
        :products="products"
        :loading="loading"
        :disabled="disabled"
        @add="(product, quantity) => emit('add', product, quantity)"
      />
    </template>

    <template #footer>
      <div class="flex w-full justify-end">
        <UButton
          label="Listo"
          color="neutral"
          variant="outline"
          @click="open = false"
        />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
/** Menú Nuevo → «Pedido interno»: elige entre cliente interno y taller de Carrocería (CVR). */
const props = defineProps<{
  returnTo: string
}>()

const open = defineModel<boolean>('open', { required: true })

const options = computed(() => [
  {
    key: 'interno',
    title: 'Cliente interno',
    description: 'Pedido para un cliente interno de la empresa.',
    icon: 'i-lucide-building-2',
    to: { path: '/ventas/nuevo-pedido', query: { tipo: 'interno', returnTo: props.returnTo } }
  },
  {
    key: 'carroceria',
    title: 'Taller de Carrocería',
    description: 'Material para una orden de trabajo de CVR. Se entrega por mostrador.',
    icon: 'i-lucide-car',
    to: { path: '/ventas/nuevo-pedido', query: { tipo: 'carroceria', returnTo: props.returnTo } }
  }
])
</script>

<template>
  <UModal
    v-model:open="open"
    title="Pedido interno"
    description="¿Para quién es el pedido?"
  >
    <template #body>
      <div class="grid gap-3 sm:grid-cols-2">
        <NuxtLink
          v-for="option in options"
          :key="option.key"
          :to="option.to"
          class="flex flex-col gap-2 rounded-lg border border-default p-4 transition-colors hover:border-primary hover:bg-elevated/50 focus-visible:outline-2 focus-visible:outline-primary"
          @click="open = false"
        >
          <UIcon :name="option.icon" class="size-6 text-primary" />
          <span class="font-semibold text-highlighted">{{ option.title }}</span>
          <span class="text-sm text-muted">{{ option.description }}</span>
        </NuxtLink>
      </div>
    </template>
  </UModal>
</template>

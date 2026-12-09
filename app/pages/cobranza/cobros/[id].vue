<script setup lang="ts">
const route = useRoute()
const id = computed(() => String(route.params.id))
useSeoMeta({ title: 'Cobro' })
</script>

<template>
  <ReceivablesReceiptDetail :receipt-id="id" />
</template>

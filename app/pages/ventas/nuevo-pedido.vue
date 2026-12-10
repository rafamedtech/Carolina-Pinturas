<script setup lang="ts">
import type { InternalOrderKind, OrderSaleType } from '~/types/orders'
import { canCreateInternalOrders } from '~/utils/roleAccess'

definePageMeta({
  // Pedido interno (cliente interno o Carrocería): solo admin y mostrador. El servidor
  // vuelve a validar el vínculo con CVR al crear.
  middleware: async (to) => {
    if (to.query.tipo !== 'interno' && to.query.tipo !== 'carroceria') return
    const { fetchSession } = useAuth()
    const user = await fetchSession()
    if (!canCreateInternalOrders(user?.role)) return navigateTo('/ventas')
  }
})

const route = useRoute()

const saleType = computed<OrderSaleType | undefined>(() => {
  if (route.query.tipo === 'mostrador') return 'counter'
  if (route.query.tipo === 'domicilio') return 'delivery'
  return undefined
})

const internalKind = computed<InternalOrderKind | undefined>(() => {
  if (route.query.tipo === 'interno') return 'cliente'
  if (route.query.tipo === 'carroceria') return 'carroceria'
  return undefined
})

const title = computed(() => {
  if (internalKind.value === 'carroceria') return 'Pedido interno · Carrocería'
  if (internalKind.value === 'cliente') return 'Pedido interno'
  if (saleType.value === 'counter') return 'Venta mostrador'
  if (saleType.value === 'delivery') return 'Venta a domicilio'
  return 'Nuevo pedido'
})

useSeoMeta({ title })
</script>

<template>
  <OrdersOrderEditor
    :sale-type="saleType"
    :internal-kind="internalKind"
  />
</template>

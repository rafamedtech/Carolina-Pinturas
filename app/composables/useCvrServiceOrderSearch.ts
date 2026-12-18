import { refDebounced } from '@vueuse/core'
import type { CvrServiceOrderOption } from '~/utils/cvrServiceOrder'

/**
 * Búsqueda de órdenes de trabajo de Carrocería en CVR (`GET /api/cvr/service-orders`).
 * Consulta solo con el menú abierto; con error no muestra resultados anteriores.
 */
export function useCvrServiceOrderSearch(enabled: MaybeRefOrGetter<boolean> = true) {
  const searchTerm = shallowRef('')
  const debouncedSearch = refDebounced(searchTerm, 300)
  const menuOpen = shallowRef(false)

  const { data: options, status, error, refresh } = useFetch<CvrServiceOrderOption[]>('/api/cvr/service-orders', {
    query: computed(() => ({ search: debouncedSearch.value })),
    server: false,
    lazy: true,
    immediate: false,
    watch: false,
    default: () => []
  })

  watch([menuOpen, debouncedSearch], ([open]) => {
    if (open && toValue(enabled)) refresh()
  })

  const loading = computed(() => status.value === 'pending')
  const loadError = computed(() => error.value?.data?.statusMessage || (error.value ? 'No fue posible consultar CVR.' : ''))
  const results = computed(() => error.value ? [] : options.value ?? [])
  const items = computed(() => results.value.map(order => ({
    value: order.id,
    label: order.orderNumber,
    // Partes sueltas para resaltar vehículo y cliente en las opciones del menú (slots del selector).
    vehicle: `${order.vehicle.make} ${order.vehicle.model} ${order.vehicle.year}`,
    plate: order.vehicle.licensePlate,
    customerName: order.customerName
  })))

  return { searchTerm, menuOpen, loading, loadError, results, items, refresh }
}

export function cvrServiceOrderDescription(order: CvrServiceOrderOption) {
  return [
    `${order.vehicle.make} ${order.vehicle.model} ${order.vehicle.year}`,
    order.vehicle.licensePlate,
    order.customerName
  ].filter(Boolean).join(' · ')
}

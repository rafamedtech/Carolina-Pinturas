import type { SiigoCustomer, SiigoListResponse } from '~/types/siigo'

export function useCustomersCatalog(options: {
  immediate?: boolean
  customerType?: 'Customer' | 'Supplier'
} = {}) {
  const { canWrite } = useAuth()
  const refreshing = shallowRef(false)
  // Siigo es la fuente de verdad. El servidor agrega únicamente las preferencias
  // internas del cliente que pertenecen a la aplicación.
  const { data, status, error, refresh: reload, execute } = useFetch<SiigoListResponse<SiigoCustomer>>('/api/siigo/customers', {
    lazy: true,
    server: false,
    key: options.customerType
      ? `customers-catalog-request-${options.customerType.toLowerCase()}`
      : 'customers-catalog-request',
    query: {
      all: 'true',
      customer_type: options.customerType
    },
    immediate: options.immediate ?? true
  })
  const catalog = computed({
    get: () => data.value ?? null,
    set: (value) => { data.value = value ?? undefined }
  })

  async function refreshCatalog() {
    if (!canWrite.value) {
      await reload()
      return
    }
    refreshing.value = true
    try {
      data.value = await $fetch('/api/siigo/customers/sync', {
        method: 'POST',
        query: { customer_type: options.customerType }
      })
    } finally {
      refreshing.value = false
    }
  }

  return {
    data: catalog,
    status,
    error,
    // `execute` repite la misma consulta sin la sincronización con Siigo que hace `refresh`;
    // lo usa el editor de pedidos al cambiar de tipo de pedido sin remontar el componente.
    execute,
    refreshing: readonly(refreshing),
    refresh: refreshCatalog
  }
}

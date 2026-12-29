<script setup lang="ts">
import { parseDate } from '@internationalized/date'
import type { DateValue } from '@internationalized/date'
import type { CustomerBalanceSummary } from '#shared/types/customerBalance'
import type { OrderStatus, Repartidor } from '~/types/orders'
import type { SiigoCustomer } from '~/types/siigo'
import { PAYMENT_STATUSES, PAYMENT_METHODS, ORDER_PAYMENT_METHODS } from '~/utils/orderPayment'
import { siigoCustomerPhone, siigoCustomerAddress, siigoCustomerName, isCounterCustomer } from '~/utils/siigoCustomer'

const props = withDefaults(defineProps<{
  customers: SiigoCustomer[]
  /** Cliente MOSTRADOR cuando `customers` no lo incluye. */
  counterCustomerOption?: SiigoCustomer
  statuses: OrderStatus[]
  repartidores: Repartidor[]
  tagOptions: string[]
  loading: boolean
  disabled: boolean
  lockOrderFields?: boolean
  repartidorRequired?: boolean
  showStatus?: boolean
  showPayment?: boolean
  showPaymentSelectors?: boolean
  quoteMode?: boolean
  counterSale?: boolean
  showCustomerBalance?: boolean
  /** Cliente fijo (pedido interno de Carrocería): se muestra sin selector. */
  fixedCustomerName?: string
  /** Solo clientes internos: sin alta rápida ni cambio a Mostrador. */
  internalCustomers?: boolean
  /** Entrega por mostrador sin ser venta de mostrador: oculta repartidor, entrega y estado de pago. */
  counterPickup?: boolean
  /**
   * Pedido interno de Carrocería nuevo: la tarjeta incluye la orden de trabajo (slot `lead`)
   * y oculta teléfono, domicilio y método de pago, que no aplican al capturarlo.
   */
  bodyShop?: boolean
}>(), {
  repartidorRequired: false,
  lockOrderFields: false,
  showStatus: true,
  showPayment: true,
  showPaymentSelectors: true,
  quoteMode: false,
  counterSale: false,
  showCustomerBalance: false,
  counterCustomerOption: undefined,
  fixedCustomerName: undefined,
  internalCustomers: false,
  counterPickup: false,
  bodyShop: false
})
const pickupAtCounter = computed(() => props.counterSale || props.counterPickup || props.bodyShop)

const emit = defineEmits<{
  customerCreated: [customer: SiigoCustomer]
  counterCustomerSelected: [customer: SiigoCustomer]
}>()

const customerId = defineModel<string>('customerId', { required: true })
const customerBalance = shallowRef<CustomerBalanceSummary | null>(null)
const customerBalanceColor = computed(() => {
  if (!props.showCustomerBalance || customerBalance.value?.customerId !== customerId.value) return undefined
  const colors = { current: 'success', recent: 'warning', overdue: 'error' } as const
  return colors[customerBalance.value.status]
})
const statusKey = defineModel<string>('statusKey', { required: true })
const repartidorId = defineModel<string>('repartidorId', { required: true })
const orderDate = defineModel<string>('orderDate', { required: true })
const promisedDate = defineModel<string>('promisedDate', { required: true })
const observations = defineModel<string>('observations', { required: true })
const paymentStatus = defineModel<string>('paymentStatus', { required: true })
const paymentMethod = defineModel<string>('paymentMethod', { required: true })
const paymentDate = defineModel<string>('paymentDate', { required: true })
const requiresInvoice = defineModel<boolean>('requiresInvoice', { required: true })
const tags = defineModel<string[]>('tags', { required: true })

const orderDateValue = computed<DateValue | undefined>({
  get: () => orderDate.value ? parseDate(orderDate.value) : undefined,
  set: (value) => {
    orderDate.value = value?.toString() ?? ''
  }
})
const promisedDateValue = computed<DateValue | undefined>({
  get: () => promisedDate.value ? parseDate(promisedDate.value) : undefined,
  set: (value) => {
    promisedDate.value = value?.toString() ?? ''
  }
})
const paymentDateValue = computed<DateValue | undefined>({
  get: () => paymentDate.value ? parseDate(paymentDate.value) : undefined,
  set: (value) => {
    paymentDate.value = value?.toString() ?? ''
  }
})

const customerOptions = computed(() => props.customers.map(customer => ({
  label: siigoCustomerName(customer) || 'Cliente sin nombre',
  description: customer.rfc_id || customer.identification,
  value: customer.id
})))
const counterCustomer = computed(() => props.counterCustomerOption ?? props.customers.find(isCounterCustomer))
const statusOptions = computed(() => props.statuses.map(status => ({
  label: status.label,
  value: status.key
})))
const repartidorOptions = computed(() => props.repartidores.map(repartidor => ({
  label: repartidor.nombre,
  value: repartidor.id
})))
const paymentStatusOptions = PAYMENT_STATUSES.map(status => ({
  label: status.label,
  value: status.key as string
}))
const paymentMethodOptions = computed(() => {
  const items: Array<{ label: string, value: string }> = PAYMENT_METHODS.map(method => ({ label: method.label, value: method.key }))
  const selected = ORDER_PAYMENT_METHODS.find(method => method.key === paymentMethod.value)
  if (selected && !items.some(item => item.value === selected.key)) {
    items.push({ label: selected.label, value: selected.key })
  }
  return items
})

const tagItems = computed(() => [...new Set([...props.tagOptions, ...tags.value])])

function onCreateTag(value: string) {
  const tag = value.trim()
  if (!tag || tags.value.includes(tag)) return
  tags.value = [...tags.value, tag]
}

const selectedCustomer = computed(() =>
  props.customers.find(customer => customer.id === customerId.value))
const selectedCustomerPhone = computed(() => siigoCustomerPhone(selectedCustomer.value))
const selectedCustomerAddress = computed(() => siigoCustomerAddress(selectedCustomer.value))

const createCustomerOpen = shallowRef(false)
const createCustomerName = shallowRef('')

// Los nombres de cliente se capturan siempre en mayúsculas (consistencia con
// el catálogo de Siigo); se normaliza lo tecleado en la búsqueda para que el
// alta rápida ("Crear cliente …") herede el valor ya en mayúsculas.
const customerSearchTerm = shallowRef('')

watch(customerSearchTerm, (value) => {
  const upper = value.toUpperCase()
  if (upper !== value) customerSearchTerm.value = upper
})

function openCreateCustomer(searchTerm: string) {
  createCustomerName.value = searchTerm.trim()
  createCustomerOpen.value = true
}

function onCustomerCreated(customer: SiigoCustomer) {
  emit('customerCreated', customer)
  customerId.value = customer.id
}

function selectCounterCustomer() {
  if (!counterCustomer.value) return
  customerId.value = counterCustomer.value.id
  emit('counterCustomerSelected', counterCustomer.value)
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center justify-between gap-2">
        <h2 class="font-semibold text-primary">
          {{ props.quoteMode
            ? 'Datos de la cotización'
            : props.bodyShop ? 'Orden de trabajo e información general' : 'Información general' }}
        </h2>
        <UBadge
          v-if="props.bodyShop"
          label="Carrocería CVR"
          color="neutral"
          variant="subtle"
          icon="i-lucide-car"
        />
      </div>
    </template>

    <div class="grid gap-4 sm:grid-cols-2">
      <div v-if="$slots.lead" class="border-b border-default pb-4 sm:col-span-2">
        <slot name="lead" />
      </div>

      <UFormField
        name="customerId"
        label="Cliente"
        required
        :ui="{ label: 'inline-flex items-center after:order-1' }"
        class="sm:col-span-2"
      >
        <template #label>
          Cliente
          <OrdersOrderCustomerBalance
            v-if="props.showCustomerBalance && customerId"
            :customer-id="customerId"
            class="order-2 ml-2"
            @change="customerBalance = $event"
          />
        </template>
        <div
          v-if="props.counterSale || props.fixedCustomerName || props.bodyShop"
          class="flex min-h-9 items-center rounded-md border border-default bg-elevated/50 px-3 py-2 font-medium text-highlighted"
        >
          {{ props.fixedCustomerName || (props.bodyShop ? 'Taller de Carrocería' : 'MOSTRADOR') }}
        </div>
        <!--
          when:'always' para no esconder "crear cliente" ante coincidencias
          parciales (nombres/RFC comunes). `position` es obligatorio: en esta
          versión de Nuxt UI, createItemPosition solo hace fallback a "bottom"
          cuando createItem NO es objeto; con objeto sin position explícito
          queda undefined y el ítem nunca se renderiza.
        -->
        <CustomerPicker
          v-else
          v-model="customerId"
          v-model:search-term="customerSearchTerm"
          :items="customerOptions"
          :color="customerBalanceColor"
          :highlight="Boolean(customerBalanceColor)"
          :loading="loading"
          :disabled="disabled || props.lockOrderFields"
          :create-item="props.internalCustomers ? false : { when: 'always', position: 'bottom' }"
          :placeholder="props.internalCustomers ? 'Buscar cliente interno' : 'Buscar cliente'"
          class="w-full"
          @create="openCreateCustomer"
        >
          <template #create-item-label="{ item }">
            Crear cliente “{{ item }}”
          </template>
        </CustomerPicker>
        <!-- En cotización el botón no aplica: una cotización no es venta de mostrador. -->
        <template v-if="!props.quoteMode && !props.counterSale && !props.fixedCustomerName && !props.bodyShop && !props.internalCustomers" #hint>
          <UButton
            v-if="counterCustomer && !props.lockOrderFields"
            label="Cambiar a Mostrador"
            icon="i-lucide-arrow-left-right"
            color="primary"
            variant="subtle"
            size="xs"
            :disabled="loading || disabled"
            @click="selectCounterCustomer"
          />
        </template>
      </UFormField>

      <div
        v-if="!props.counterSale
          && !props.bodyShop
          && selectedCustomer
          && (selectedCustomerPhone || selectedCustomerAddress)"
        class="grid gap-4 sm:col-span-2 sm:grid-cols-2"
      >
        <div v-if="selectedCustomerPhone">
          <p class="text-sm text-muted">
            Teléfono
          </p>
          <p class="font-medium">
            {{ selectedCustomerPhone }}
          </p>
        </div>
        <div v-if="selectedCustomerAddress">
          <p class="text-sm text-muted">
            Domicilio
          </p>
          <p class="font-medium">
            {{ selectedCustomerAddress }}
          </p>
        </div>
      </div>

      <CustomersCustomerCreateModal
        v-if="!props.counterSale && !props.lockOrderFields && !props.fixedCustomerName && !props.internalCustomers"
        v-model:open="createCustomerOpen"
        :initial-name="createCustomerName"
        selected-in-order
        @created="onCustomerCreated"
      />

      <UFormField
        v-if="props.showStatus"
        name="statusKey"
        label="Estado inicial"
        required
        class="sm:col-span-2"
      >
        <USelect
          v-model="statusKey"
          :items="statusOptions"
          value-key="value"
          :disabled="disabled"
          class="w-full"
        />
      </UFormField>

      <UFormField
        name="orderDate"
        :label="props.quoteMode ? 'Fecha de la cotización' : 'Fecha del pedido'"
        required
        :class="{ 'sm:col-span-2': props.quoteMode }"
      >
        <OrdersOrderDatePicker
          v-model="orderDateValue"
          :disabled="disabled || props.lockOrderFields"
          placeholder="Seleccionar fecha del pedido"
        />
      </UFormField>

      <UFormField
        v-if="!props.quoteMode && !pickupAtCounter && props.showPayment"
        name="paymentDate"
        label="Fecha de pago"
      >
        <OrdersOrderDatePicker
          v-model="paymentDateValue"
          :disabled="disabled"
          placeholder="Seleccionar fecha de pago"
        />
      </UFormField>

      <UFormField
        v-if="!props.quoteMode && !pickupAtCounter"
        name="promisedDate"
        label="Fecha de entrega"
      >
        <OrdersOrderDatePicker
          v-model="promisedDateValue"
          :disabled="disabled"
          placeholder="Seleccionar fecha de entrega"
        />
      </UFormField>

      <UFormField
        v-if="!props.quoteMode && !pickupAtCounter"
        name="repartidorId"
        label="Repartidor"
        :required="props.repartidorRequired"
      >
        <USelect
          v-model="repartidorId"
          :items="repartidorOptions"
          value-key="value"
          :loading="loading"
          :disabled="disabled"
          placeholder="Selecciona un repartidor"
          class="w-full"
        />
      </UFormField>

      <UFormField
        v-if="!props.quoteMode
          && !pickupAtCounter
          && props.showPayment
          && props.showPaymentSelectors
          && !props.lockOrderFields"
        name="paymentStatus"
        label="Estado de pago"
        required
      >
        <USelect
          v-model="paymentStatus"
          :items="paymentStatusOptions"
          value-key="value"
          :disabled="disabled"
          class="w-full"
        />
      </UFormField>

      <UFormField
        v-if="!props.quoteMode
          && !props.bodyShop
          && props.showPayment
          && props.showPaymentSelectors
          && !props.lockOrderFields"
        name="paymentMethod"
        label="Método de pago"
      >
        <USelect
          v-model="paymentMethod"
          :items="paymentMethodOptions"
          value-key="value"
          :disabled="disabled"
          placeholder="Selecciona un método"
          class="w-full"
        />
      </UFormField>

      <UFormField
        v-if="!props.quoteMode && !pickupAtCounter && !props.lockOrderFields"
        name="requiresInvoice"
        label="Facturación"
      >
        <USwitch v-model="requiresInvoice" :disabled="disabled" label="Requiere factura" />
      </UFormField>

      <UFormField
        v-if="!props.counterSale"
        name="tags"
        label="Etiquetas"
      >
        <!-- Mismo caveat de create-item que el selector de cliente: `position`
          explícito o el ítem de creación no se renderiza. -->
        <USelectMenu
          v-model="tags"
          :items="tagItems"
          multiple
          :disabled="disabled"
          :create-item="{ when: 'always', position: 'bottom' }"
          placeholder="Agregar etiquetas"
          class="w-full"
          @create="onCreateTag"
        >
          <template #default="{ modelValue }">
            <span v-if="Array.isArray(modelValue) && modelValue.length" class="flex h-6 items-center gap-2 overflow-hidden">
              <UBadge
                v-for="tag in modelValue"
                :key="tag"
                class="shrink-0"
                color="neutral"
                variant="subtle"
                size="md"
                :label="tag"
              />
            </span>
            <span v-else class="truncate text-dimmed">Agregar etiquetas</span>
          </template>
          <template #create-item-label="{ item }">
            Crear etiqueta “{{ item }}”
          </template>
        </USelectMenu>
      </UFormField>

      <UFormField name="observations" label="Observaciones" class="sm:col-span-2">
        <UTextarea
          v-model="observations"
          :rows="3"
          :disabled="disabled"
          placeholder="Indicaciones de entrega, referencias o notas internas"
          class="w-full"
          :ui="{ base: 'resize-none' }"
        />
      </UFormField>
    </div>
  </UCard>
</template>

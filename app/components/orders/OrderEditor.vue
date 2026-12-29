<script setup lang="ts">
import { createCurrencyFormatter } from '@rafamedtech/nuxt-shared/utils'
import { formatDate } from '~/utils/datetime'
import * as z from 'zod'
import type { FormSubmitEvent } from '@nuxt/ui'
import type { InternalOrderKind, OrderSaleType, OrderStatus, SalesOrderDetail } from '~/types/orders'
import type { SiigoCustomer, SiigoProduct } from '~/types/siigo'
import type { InventorySettings } from '#shared/types/inventory'
import { submittedOrderStatusKey, canCreateInternalOrders, canManageOrderLogistics } from '~/utils/roleAccess'
import { DEFAULT_PAYMENT_STATUS, paymentMethodLabel } from '~/utils/orderPayment'
import { discountAmountOf } from '~/utils/orderDiscount'
import { orderMoney } from '#shared/utils/orderAmounts'
import { missingTaxPercentageMessage, productTaxPercentages } from '#shared/utils/productTaxes'
import { orderListReturnPath } from '~/utils/orderNavigation'
import { resolveCreatedOrderStatusKey } from '~/utils/orderCreation'
import { draftLineTotal } from '~/composables/useOrderDraft'
import type { CvrServiceOrderOption } from '~/utils/cvrServiceOrder'
import { isCounterCustomer, siigoCustomerName } from '~/utils/siigoCustomer'

const props = withDefaults(defineProps<{
  mode?: 'order' | 'quote'
  orderId?: string
  saleType?: OrderSaleType
  internalKind?: InternalOrderKind
}>(), {
  mode: undefined,
  orderId: undefined,
  saleType: undefined,
  internalKind: undefined
})
const route = useRoute()
const router = useRouter()
const isEditing = computed(() => Boolean(props.orderId))
const {
  data: existingOrder,
  status: existingOrderStatus,
  error: existingOrderError
} = useFetch<SalesOrderDetail>(
  () => `/api/orders/${encodeURIComponent(props.orderId || '')}`,
  {
    server: false,
    key: `edit-order-${props.orderId || 'new'}`,
    lazy: true,
    immediate: isEditing.value
  }
)
const isQuoteMode = computed(() =>
  props.mode === 'quote' || (isEditing.value && existingOrder.value?.status.key === 'borrador')
)
const isCounterSale = computed(() =>
  props.saleType === 'counter' || Boolean(isEditing.value && existingOrder.value?.isCounterSale)
)
const isDeliverySale = computed(() =>
  props.saleType === 'delivery' || Boolean(isEditing.value && existingOrder.value && !existingOrder.value.isCounterSale)
)
const isInternalCustomerOrder = computed(() => !isEditing.value && props.internalKind === 'cliente')
// Carrocería siempre se entrega por mostrador y lleva una orden de trabajo de CVR obligatoria.
const isBodyShopOrder = computed(() => !isEditing.value && props.internalKind === 'carroceria')
const pickupAtCounter = computed(() => isCounterSale.value || isBodyShopOrder.value)
const cvrServiceOrder = shallowRef<CvrServiceOrderOption | null>(null)
const returnPath = computed(() => orderListReturnPath(route.query.returnTo))

function orderDetailLocation(orderId: string) {
  return {
    path: `/ventas/${encodeURIComponent(orderId)}`,
    query: { returnTo: returnPath.value }
  }
}

const cancelPath = computed(() => isEditing.value && props.orderId
  ? router.resolve(orderDetailLocation(props.orderId)).fullPath
  : returnPath.value
)
const documentNoun = computed(() => isQuoteMode.value ? 'cotización' : 'pedido')
const documentNounCapitalized = computed(() =>
  documentNoun.value.charAt(0).toUpperCase() + documentNoun.value.slice(1))
const documentWithArticle = computed(() => isQuoteMode.value ? 'la cotización' : 'el pedido')
const documentOf = computed(() => isQuoteMode.value ? 'de la cotización' : 'del pedido')
const completedAsQuote = computed(() => createdOrder.value?.status.key === 'borrador')
const completionTitle = computed(() =>
  completedAsQuote.value ? 'Cotización creada' : 'Pedido enviado'
)
const completionMessage = computed(() =>
  completedAsQuote.value ? '¡Creada con éxito!' : '¡Enviado con éxito!'
)
const completionDetail = computed(() => createdOrder.value
  ? completedAsQuote.value
    ? `Cotización ${createdOrder.value.number} guardada.`
    : `Pedido ${createdOrder.value.number} guardado.`
  : ''
)
const viewDocumentLabel = computed(() =>
  completedAsQuote.value ? 'Ver cotización' : 'Ver pedido'
)
const pageTitle = computed(() => isEditing.value
  ? isQuoteMode.value ? 'Editar cotización' : 'Editar pedido'
  : isQuoteMode.value
    ? 'Nueva cotización'
    : isBodyShopOrder.value
      ? 'Pedido interno · Carrocería'
      : isInternalCustomerOrder.value
        ? 'Pedido interno'
        : props.saleType === 'counter'
          ? 'Venta mostrador'
          : props.saleType === 'delivery' ? 'Venta a domicilio' : 'Nuevo pedido')

const schema = z.object({
  warehouseId: z.string().default(''),
  customerId: z.string().uuid('Selecciona un cliente.'),
  statusKey: z.string().min(1, 'Selecciona un estado.'),
  repartidorId: z.string(),
  orderDate: z.string().min(1, `Selecciona la fecha ${documentOf.value}.`),
  promisedDate: z.string(),
  paymentStatus: z.string().min(1, 'Selecciona un estado de pago.'),
  paymentMethod: z.string(),
  paymentDate: z.string(),
  requiresInvoice: z.boolean(),
  tags: z.array(z.string()),
  discountType: z.enum(['porcentaje', 'monto']),
  discountValue: z.number().min(0, 'El descuento no puede ser negativo.'),
  observations: z.string().max(5000)
}).superRefine((data, ctx) => {
  if (data.discountType === 'porcentaje' && data.discountValue > 100) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['discountValue'],
      message: 'El descuento porcentual no puede ser mayor a 100%.'
    })
  }
  if (!isQuoteMode.value && !data.repartidorId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['repartidorId'],
      message: `Selecciona un repartidor para guardar ${documentWithArticle.value}.`
    })
  }
})

type Schema = z.output<typeof schema>
type OrderReviewSubmissionIntent = 'draft' | 'save' | 'save-and-pay'

function productPrice(product: SiigoProduct) {
  const price = product.prices?.find(item =>
    item.currency_code === 'MXN' && item.price_list?.some(entry => entry.position === 1)
  ) ?? product.prices?.find(item => item.price_list?.some(entry => entry.position === 1))
  ?? product.prices?.[0]
  const value = price?.price_list?.find(item => item.position === 1)?.value
    ?? price?.price_list?.[0]?.value
  const amount = Number(value)

  return Number.isFinite(amount) ? amount : 0
}

const { user } = useAuth()
const state = reactive<Schema>({
  warehouseId: '',
  customerId: '',
  statusKey: isQuoteMode.value
    ? 'borrador'
    : user.value?.role === 'admin' ? 'ingresado' : 'borrador',
  repartidorId: '',
  orderDate: mexicoToday(),
  promisedDate: isQuoteMode.value ? '' : mexicoToday(),
  paymentStatus: DEFAULT_PAYMENT_STATUS,
  paymentMethod: 'efectivo',
  paymentDate: isQuoteMode.value ? '' : mexicoToday(),
  requiresInvoice: false,
  tags: [],
  discountType: 'porcentaje',
  discountValue: 0,
  observations: ''
})
const { data: inventoryContext } = useFetch<{ settings: InventorySettings }>('/api/orders/inventory-context', {
  lazy: true,
  server: false,
  immediate: !isEditing.value
})

// Un pedido nuevo sale del almacén por omisión. Solo administración elige otro;
// el servidor ignora el almacén que envíe otro rol.
watch(() => inventoryContext.value?.settings.defaultOrderWarehouseId, (warehouseId) => {
  if (isEditing.value || state.warehouseId || !warehouseId) return
  state.warehouseId = warehouseId
}, { immediate: true })
const mayChooseWarehouse = computed(() => user.value?.role === 'admin')
// Mostrador no puede cambiar el almacén: ocultamos el campo completo al crear,
// editar o cotizar (el pedido conserva el almacén por omisión o el que ya tenía).
const showWarehousePicker = computed(() => user.value?.role !== 'mostrador')

const saving = shallowRef(false)
const submissionIntent = shallowRef<'draft' | 'save' | 'save-and-pay' | null>(null)
const orderRequestId = shallowRef('')
// Los catálogos de clientes/productos se cargan con `server: false` (evita
// un hydration mismatch cuando el SSR no alcanza a paginar todo el catálogo
// de Siigo). Eso hace que `status` pase a 'pending' apenas se monta en el
// cliente, mientras el server nunca lo vio así: sin esta guarda, el spinner
// de carga del selector aparecería solo en el cliente y produciría el mismo
// tipo de mismatch un nivel más arriba.
const isHydrated = shallowRef(false)
onMounted(() => {
  isHydrated.value = true
})
const summaryOpen = shallowRef(false)
const productModalOpen = shallowRef(false)
const pendingSubmission = shallowRef<Schema | null>(null)
const modalPhase = shallowRef<'review' | 'sending' | 'done'>('review')
const createdOrder = shallowRef<SalesOrderDetail | null>(null)
const { printTicket, printingTicket } = useTicketPrinter()
const toast = useToast()
const currency = createCurrencyFormatter('MXN')
const {
  lines,
  total,
  addProduct,
  removeProduct,
  setObservations,
  setQuantity,
  setPrice,
  setDiscount,
  replaceLines
} = useOrderDraft()
const lineRequestPayload = computed(() => lines.value.map(line => ({
  productId: line.productId,
  quantity: line.quantity,
  discountType: line.discountType,
  discountValue: line.discountValue,
  ...(line.unitPrice !== line.catalogPrice
    ? { unitPrice: line.unitPrice, priceNote: line.priceNote.trim() || null }
    : {}),
  observations: line.observations.trim() || null
})))
const initialEditorSnapshot = shallowRef<string | null>(null)

function editorSnapshot() {
  return JSON.stringify({
    warehouseId: state.warehouseId || null,
    customerId: state.customerId,
    repartidorId: state.repartidorId || null,
    orderDate: state.orderDate,
    promisedDate: state.promisedDate || null,
    observations: state.observations.trim() || null,
    requiresInvoice: state.requiresInvoice,
    tags: state.tags,
    paymentStatus: state.paymentStatus,
    paymentMethod: state.paymentMethod || null,
    paymentDate: state.paymentDate || null,
    discountType: state.discountType,
    discountValue: state.discountValue,
    lines: lineRequestPayload.value
  })
}

const orderDiscountAmount = computed(() =>
  discountAmountOf(total.value, state.discountType, state.discountValue))
const grandTotal = computed(() => orderMoney(total.value).minus(orderDiscountAmount.value).toNumber())
const {
  data: customers,
  status: customerStatus,
  error: customerError,
  execute: loadCustomers
} = useCustomersCatalog({ immediate: !isCounterSale.value && !isBodyShopOrder.value })
const {
  data: counterCustomer,
  status: counterCustomerStatus,
  error: counterCustomerError
} = useFetch<SiigoCustomer | null>('/api/orders/counter-customer', {
  lazy: true,
  key: 'counter-customer-request',
  immediate: isCounterSale.value,
  server: false,
  default: () => null
})
// Carrocería siempre es el mismo cliente: consulta dedicada en vez del catálogo completo de Siigo.
// Se pide en SSR y bloqueante (sin `lazy` ni `server: false`) para que el nombre real llegue con el
// primer HTML en producción y no se vea la reserva «Taller de Carrocería» cambiar por el nombre.
// A diferencia de los catálogos, aquí no hay spinner que alternar: el fetch termina en el servidor y
// el cliente hidrata con el payload, así que `status` es `success` en ambos lados.
const {
  data: bodyShopCustomerData,
  status: bodyShopCustomerStatus,
  error: bodyShopCustomerError,
  execute: loadBodyShopCustomer
} = useFetch<SiigoCustomer | null>('/api/orders/body-shop-customer', {
  key: 'body-shop-customer-request',
  immediate: isBodyShopOrder.value,
  default: () => null
})
const {
  data: products,
  status: productStatus,
  error: productError
} = useProductsCatalog()
const {
  data: statuses,
  status: statusStatus,
  error: statusError
} = useFetch<OrderStatus[]>('/api/orders/statuses', {
  server: false,
  key: 'order-statuses',
  lazy: true,
  default: () => []
})
const {
  data: repartidores,
  status: repartidorStatus,
  error: repartidorError
} = useRepartidoresCatalog()
const { data: tagOptions } = useFetch<string[]>('/api/orders/tags', {
  server: false,
  key: 'order-tags',
  lazy: true,
  default: () => []
})

const availableCustomers = computed(() => {
  if (isCounterSale.value && !isEditing.value) return counterCustomer.value ? [counterCustomer.value] : []
  if (isBodyShopOrder.value) return bodyShopCustomerData.value ? [bodyShopCustomerData.value] : []
  const results = customers.value?.results || []
  if (isInternalCustomerOrder.value) {
    return results.filter(customer => customer.internal?.internal_orders && customer.internal.cvr_workshop !== 'carroceria')
  }
  // Flujo normal: los clientes internos son solo de admin y mostrador, y un pedido nuevo de
  // Carrocería se captura desde Pedido interno › Carrocería (exige orden de trabajo). El servidor
  // aplica las mismas reglas; el cliente ya elegido se conserva para no vaciar una edición.
  const canUseInternal = canCreateInternalOrders(user.value?.role)
  return results.filter((customer) => {
    if (customer.id === state.customerId) return true
    // MOSTRADOR solo se usa en ventas de mostrador (incluida la edición de una).
    if (isCounterCustomer(customer) && !isCounterSale.value) return false
    const isBodyShop = customer.internal?.cvr_workshop === 'carroceria'
    if ((customer.internal?.internal_orders || isBodyShop) && !canUseInternal) return false
    return !(isBodyShop && !isQuoteMode.value)
  })
})
// El botón «Cambiar a Mostrador» necesita al cliente aunque el selector no lo ofrezca.
const counterCustomerOption = computed(() => customers.value?.results.find(isCounterCustomer))
const bodyShopCustomer = computed(() => isBodyShopOrder.value ? availableCustomers.value[0] : undefined)

// Cambiar ?tipo= reutiliza el componente: si llega a Carrocería sin haber cargado el cliente, se pide.
watch(isBodyShopOrder, (active) => {
  if (active && bodyShopCustomerStatus.value !== 'pending' && !bodyShopCustomerData.value) {
    void loadBodyShopCustomer()
  }
})

// Lo mismo para el catálogo de clientes: montar en Mostrador o Carrocería deja el fetch
// en espera; al cambiar a un modo que sí lo necesita se pide en ese momento.
const needsCustomerCatalog = computed(() => !isCounterSale.value && !isBodyShopOrder.value)
watch(needsCustomerCatalog, (needed) => {
  if (needed && customerStatus.value === 'idle') void loadCustomers()
})

// Cambiar ?tipo= reutiliza este componente: el cliente, el repartidor y la OT del tipo anterior
// no aplican al nuevo. Las partidas se conservan. Vigila también saleType: al volver atrás desde
// una venta de mostrador (solo cambia el query), el cliente de mostrador ya no aplica al pedido.
watch([() => props.internalKind, () => props.saleType], () => {
  if (isEditing.value) return
  state.customerId = bodyShopCustomer.value?.id || (isCounterSale.value ? counterCustomer.value?.id : '') || ''
  state.repartidorId = defaultRepartidorId.value
  cvrServiceOrder.value = null
})

watch(() => bodyShopCustomer.value?.id || '', (customerId) => {
  if (customerId) state.customerId = customerId
}, { immediate: true })

watch(() => counterCustomer.value?.id || '', (customerId) => {
  if (!state.customerId && customerId) state.customerId = customerId
}, { immediate: true })

// La opción elegida en /ventas define el destino inicial. La ruta anterior,
// sin tipo, conserva el comportamiento basado en el rol del usuario.
const defaultRepartidorId = computed(() => {
  if (props.saleType === 'counter' || isBodyShopOrder.value) {
    return repartidores.value.find(repartidor => repartidor.esMostrador)?.id || ''
  }
  if (props.saleType === 'delivery') {
    return repartidores.value.find(repartidor =>
      repartidor.id === user.value?.repartidorId && !repartidor.esMostrador
    )?.id || ''
  }
  if (user.value?.role === 'mostrador') {
    return repartidores.value.find(repartidor => repartidor.esMostrador)?.id || ''
  }
  return user.value?.repartidorId || ''
})

watch(
  [defaultRepartidorId, repartidores],
  ([desiredId, availableRepartidores]) => {
    if (
      !isEditing.value
      && !state.repartidorId
      && desiredId
      && availableRepartidores.some(repartidor => repartidor.id === desiredId)
    ) {
      state.repartidorId = desiredId
    }
  },
  { immediate: true }
)

const existingOrderStatusError = computed(() =>
  existingOrder.value?.status.key === 'entregado'
  && user.value?.role !== 'admin'
    ? 'Solo un administrador puede editar un pedido entregado.'
    : ''
)
const internalCustomerError = computed(() => {
  if (isBodyShopOrder.value) {
    return bodyShopCustomerStatus.value === 'success' && !availableCustomers.value.length
      ? 'No hay un cliente configurado como Carrocería. Pide a administración que lo marque en «Gestionar clientes» de pedidos internos.'
      : ''
  }
  if (customerStatus.value !== 'success' || availableCustomers.value.length) return ''
  if (isInternalCustomerOrder.value) {
    return 'No hay clientes internos configurados. Pide a administración que los agregue en «Gestionar clientes» de pedidos internos.'
  }
  return ''
})
const bodyShopRepartidorError = computed(() =>
  isBodyShopOrder.value && repartidorStatus.value === 'success' && !repartidores.value.some(repartidor => repartidor.esMostrador)
    ? 'No hay un repartidor «Mostrador» activo para entregar el pedido.'
    : ''
)
const catalogError = computed(() =>
  existingOrderStatusError.value
  || internalCustomerError.value
  || bodyShopRepartidorError.value
  || apiErrorMessage(existingOrderError.value)
  || (isCounterSale.value && !isEditing.value
    ? apiErrorMessage(counterCustomerError.value)
    : isBodyShopOrder.value
      ? apiErrorMessage(bodyShopCustomerError.value)
      : apiErrorMessage(customerError.value))
    || apiErrorMessage(productError.value)
    || apiErrorMessage(statusError.value)
    || apiErrorMessage(repartidorError.value)
    || ''
)
const catalogsLoading = computed(() =>
  isHydrated.value
  && (
    (isEditing.value && existingOrderStatus.value !== 'success')
    || (isCounterSale.value && !isEditing.value
      ? counterCustomerStatus.value === 'pending'
      : isBodyShopOrder.value
        ? bodyShopCustomerStatus.value === 'pending'
        : customerStatus.value === 'pending')
      || productStatus.value === 'pending'
      || statusStatus.value === 'pending'
      || repartidorStatus.value === 'pending'
  )
)

const initializedOrderId = shallowRef<string | null>(null)
watch(existingOrder, (value) => {
  if (!value || initializedOrderId.value === value.id) return

  state.warehouseId = value.warehouseId ?? ''
  state.customerId = value.customer.id
  state.statusKey = value.status.key
  state.repartidorId = value.repartidor?.id || ''
  state.orderDate = value.orderDate
  state.promisedDate = value.promisedDate || ''
  state.paymentStatus = value.paymentStatus
  state.paymentMethod = value.paymentMethod || ''
  state.paymentDate = value.paymentDate || ''
  state.requiresInvoice = value.requiresInvoice
  state.tags = value.tags || []
  state.discountType = value.discountType
  state.discountValue = value.discountValue
  state.observations = value.observations || ''
  replaceLines(value.items.map((item) => {
    // El impuesto se calcula sobre la base ya descontada; el precio con
    // impuesto incluido se detecta comparando contra la base bruta.
    const taxableBase = item.subtotal - item.discountAmount
    const taxPercentage = item.taxPercentages?.reduce((sum, rate) => sum + rate, 0) ?? (taxableBase > 0
      ? item.taxAmount / taxableBase * 100
      : 0)
    const listedTotal = item.quantity * item.unitPrice
    const taxIncluded = item.taxIncluded ?? (taxPercentage > 0
      && Math.abs(listedTotal - item.subtotal * (1 + taxPercentage / 100)) < 0.01)

    // La primera entrada del historial de precio conserva el precio de lista
    // original; sin historial, el precio guardado es el de lista.
    const catalogPrice = item.priceHistory[0]?.previousPrice ?? item.unitPrice
    const lastHistoryNote = item.priceHistory[item.priceHistory.length - 1]?.note

    return {
      productId: item.productId,
      code: item.code,
      name: item.name,
      unit: item.unit,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      catalogPrice,
      priceNote: item.unitPrice !== catalogPrice ? lastHistoryNote || '' : '',
      taxIncluded,
      taxPercentage,
      taxPercentages: item.taxPercentages,
      discountType: item.discountType,
      discountValue: item.discountValue,
      observations: item.observations || ''
    }
  }))
  initializedOrderId.value = value.id
  initialEditorSnapshot.value = editorSnapshot()
}, { immediate: true })
const formDisabled = computed(() => saving.value || Boolean(catalogError.value))
const mayChooseInitialStatus = computed(() => !isEditing.value && user.value?.role === 'admin')
const mayManagePayment = computed(() =>
  Boolean(user.value && canManageOrderLogistics(user.value.role)))
// Mismo permiso que el editor de precio del detalle del pedido.
const mayEditLinePrices = mayManagePayment
const maySaveDraft = computed(() => Boolean(user.value && user.value.role !== 'admin'))
const requestedSendStatusKey = computed(() =>
  user.value
    ? submittedOrderStatusKey(user.value.role, state.statusKey)
    : state.statusKey
)
const selectedRepartidor = computed(() =>
  repartidores.value.find(repartidor => repartidor.id === state.repartidorId)
)
const pendingRepartidor = computed(() =>
  repartidores.value.find(repartidor => repartidor.id === pendingSubmission.value?.repartidorId)
)
const sendStatusKey = computed(() => resolveCreatedOrderStatusKey(
  requestedSendStatusKey.value,
  selectedRepartidor.value?.esMostrador ?? false
))
const sendStatusLabel = computed(() =>
  statuses.value.find(status => status.key === sendStatusKey.value)?.label
  || sendStatusKey.value
)
const sendButtonLabel = computed(() =>
  isEditing.value
    ? 'Guardar cambios'
    : mayChooseInitialStatus.value
      ? `Guardar como ${sendStatusLabel.value.toLowerCase()}`
      : 'Enviar'
)
const repartidorRequired = computed(() => !isQuoteMode.value)
const sendBlockedByRepartidor = computed(() =>
  Boolean(
    pendingSubmission.value
    && repartidorRequired.value
    && !pendingSubmission.value.repartidorId
  )
)
const canSubmit = computed(() =>
  Boolean(state.customerId)
  && Boolean(state.statusKey)
  && (!repartidorRequired.value || Boolean(state.repartidorId))
  && Boolean(state.orderDate)
  && lines.value.length > 0
  && (!isBodyShopOrder.value || Boolean(cvrServiceOrder.value))
  && !catalogsLoading.value
  && !formDisabled.value
)
const hasEditorChanges = computed(() =>
  initialEditorSnapshot.value !== null
  && (editorSnapshot() !== initialEditorSnapshot.value
    || (existingOrder.value != null && !orderMoney(grandTotal.value).equals(existingOrder.value.total)))
)
const reviewDisabled = computed(() =>
  !canSubmit.value
  || (isEditing.value && isQuoteMode.value && !hasEditorChanges.value)
)

const selectedCustomer = computed(() =>
  availableCustomers.value.find(customer => customer.id === state.customerId)
)
const selectedCustomerName = computed(() =>
  siigoCustomerName(selectedCustomer.value) || '—'
)

watch(() => state.customerId, (customerId) => {
  if (isEditing.value || isQuoteMode.value) return

  const customer = availableCustomers.value.find(candidate => candidate.id === customerId)
  state.requiresInvoice = customer?.internal?.requires_invoice ?? false
})

function documentMessage(message: string) {
  if (!isQuoteMode.value) return message

  return message
    .replace(/\bEl pedido\b/g, 'La cotización')
    .replace(/\bel pedido\b/g, 'la cotización')
    .replace(/\bPedidos\b/g, 'Cotizaciones')
    .replace(/\bpedidos\b/g, 'cotizaciones')
    .replace(/\bPedido\b/g, 'Cotización')
    .replace(/\bpedido\b/g, 'cotización')
}

function onCustomerCreated(customer: SiigoCustomer) {
  customers.value = addCustomerToCatalog(customers.value, customer)
  state.customerId = customer.id
}

async function onCounterCustomerSelected(customer: SiigoCustomer) {
  // En pedido sin tipo también convierte: la venta de mostrador es el único flujo
  // que puede usar al cliente MOSTRADOR, así que el botón no debe dejar una
  // selección que el servidor rechazaría con 422.
  if (isEditing.value || isQuoteMode.value) return

  // Reutiliza el cliente ya cargado al cambiar de flujo sin reiniciar las partidas.
  counterCustomer.value = customer
  const failure = await router.push({
    path: route.path,
    query: { ...route.query, tipo: 'mostrador' }
  })
  if (failure) return

  state.repartidorId = repartidores.value.find(repartidor => repartidor.esMostrador)?.id || ''
}

async function addSelectedProduct(product: SiigoProduct, quantity: number) {
  // Aviso temprano; el servidor aplica la misma regla al guardar.
  const taxPercentages = productTaxPercentages(product.taxes)
  if (!taxPercentages) {
    toast.add({
      title: 'No se agregó el producto',
      description: documentMessage(missingTaxPercentageMessage(product.code, 'guardar el pedido')),
      color: 'error',
      icon: 'i-lucide-circle-alert'
    })
    return
  }

  let unit = siigoProductUnitParts(product)

  // The bulk product list omits the full unit name; fetch the single-product
  // detail (source of truth, same one used on save) to resolve it.
  if (!unit.name) {
    const detail = await $fetch<SiigoProduct>(`/api/siigo/products/${encodeURIComponent(product.id)}`)
      .catch(() => null)
    unit = detail ? siigoProductUnitParts(detail) : unit
  }

  addProduct({
    id: product.id,
    code: product.code || '—',
    name: product.name,
    unit,
    quantity,
    unitPrice: productPrice(product),
    taxIncluded: product.tax_included ?? false,
    taxPercentage: taxPercentages.reduce((sum, rate) => sum + rate, 0),
    taxPercentages
  })
  if (productModalOpen.value) {
    toast.add({
      title: 'Producto agregado',
      description: product.name,
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
  }
}

// Si el formulario se bloquea (guardando, error de catálogos), no dejes el modal inerte abierto.
watch(formDisabled, (disabled) => {
  if (disabled) productModalOpen.value = false
})

function reviewOrder(event: FormSubmitEvent<Schema>) {
  if (reviewDisabled.value) return
  pendingSubmission.value = event.data
  modalPhase.value = 'review'
  createdOrder.value = null
  summaryOpen.value = true
}

function editOrder() {
  modalPhase.value = 'review'
  summaryOpen.value = false
}

const savingDraft = computed(() => saving.value && submissionIntent.value === 'draft')

// Save straight as a quote (borrador) without opening the review summary.
function saveAsQuote() {
  if (!canSubmit.value || saving.value) return
  pendingSubmission.value = { ...state }
  confirmSubmit('borrador', 'draft')
}

async function confirmSubmit(
  statusKey: string,
  intent: 'draft' | 'save' | 'save-and-pay' = statusKey === 'borrador' ? 'draft' : 'save'
) {
  if (!pendingSubmission.value || !canSubmit.value) return

  if (repartidorRequired.value && !pendingSubmission.value.repartidorId) {
    toast.add({
      title: 'Selecciona un repartidor',
      description: 'El pedido necesita un repartidor antes de guardarse.',
      color: 'warning',
      icon: 'i-lucide-truck'
    })
    return
  }

  const data = { ...pendingSubmission.value, statusKey }
  const wasReviewOpen = summaryOpen.value
  saving.value = true
  submissionIntent.value = intent
  modalPhase.value = 'sending'
  summaryOpen.value = true

  try {
    if (!isEditing.value && !orderRequestId.value) orderRequestId.value = crypto.randomUUID()
    // El precio sólo viaja cuando el usuario lo editó; si no, el servidor usa
    // el precio de lista vigente en Siigo.
    const requestLines = lineRequestPayload.value
    const order = isEditing.value && props.orderId && existingOrder.value
      ? await $fetch<SalesOrderDetail>(`/api/orders/${encodeURIComponent(props.orderId)}`, {
          method: 'PUT',
          body: {
            customerId: data.customerId,
            warehouseId: data.warehouseId || null,
            repartidorId: data.repartidorId || null,
            orderDate: data.orderDate,
            promisedDate: data.promisedDate || null,
            observations: data.observations || null,
            requiresInvoice: data.requiresInvoice,
            tags: data.tags,
            paymentStatus: data.paymentStatus,
            paymentMethod: data.paymentMethod || null,
            paymentDate: data.paymentDate || null,
            discountType: data.discountType,
            discountValue: data.discountValue,
            lines: requestLines,
            version: existingOrder.value.version
          }
        })
      : await $fetch<SalesOrderDetail>('/api/orders', {
          method: 'POST',
          body: {
            ...data,
            requestId: orderRequestId.value,
            warehouseId: data.warehouseId || null,
            repartidorId: data.repartidorId || null,
            promisedDate: data.promisedDate || null,
            // Carrocería no captura el pago al crear (regla de UI; el servidor acepta ambos): se registra
            // después desde el detalle. Va tras `...data` para sobrescribir los valores por omisión del estado.
            paymentMethod: isBodyShopOrder.value ? null : data.paymentMethod || null,
            paymentDate: isBodyShopOrder.value ? null : data.paymentDate || null,
            observations: data.observations || null,
            ...(isBodyShopOrder.value && cvrServiceOrder.value
              ? { cvrServiceOrderId: cvrServiceOrder.value.id }
              : {}),
            ...(intent === 'save-and-pay'
              ? {
                  initialPayment: {
                    requestId: orderRequestId.value,
                    paymentMethod: data.paymentMethod,
                    date: data.paymentDate || mexicoToday()
                  }
                }
              : {}),
            lines: requestLines
          }
        })

    toast.add({
      title: isEditing.value
        ? `${documentNounCapitalized.value} ${order.number} actualizad${isQuoteMode.value ? 'a' : 'o'}`
        : statusKey === 'borrador'
          ? `Cotización ${order.number} guardada`
          : intent === 'save-and-pay'
            ? `Pedido ${order.number} guardado y pagado`
            : `Pedido ${order.number} guardado`,
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
    if (isEditing.value) {
      await navigateTo(orderDetailLocation(order.id))
    } else {
      createdOrder.value = order
      modalPhase.value = 'done'
    }
  } catch (error: unknown) {
    summaryOpen.value = wasReviewOpen
    modalPhase.value = 'review'
    const fetchError = error as { data?: { statusMessage?: string }, message?: string }
    toast.add({
      title: `No se pudo guardar ${statusKey === 'borrador' ? 'la cotización' : documentWithArticle.value}`,
      description: documentMessage(
        fetchError.data?.statusMessage || fetchError.message || 'Intenta de nuevo.'
      ),
      color: 'error',
      icon: 'i-lucide-circle-alert'
    })
  } finally {
    saving.value = false
    submissionIntent.value = null
  }
}

function submitReview(intent: OrderReviewSubmissionIntent) {
  const statusKey = intent === 'draft' ? 'borrador' : requestedSendStatusKey.value
  void confirmSubmit(statusKey, intent)
}
</script>

<template>
  <UDashboardPanel id="new-order">
    <template #header>
      <DashboardNavbar :title="pageTitle">
        <template #leading>
          <UButton
            :to="cancelPath"
            icon="i-lucide-arrow-left"
            color="neutral"
            variant="ghost"
            :aria-label="isEditing ? `Volver al detalle ${documentOf}` : 'Volver a ventas'"
          />
        </template>
      </DashboardNavbar>
    </template>

    <template #body>
      <UAlert
        v-if="catalogError"
        color="warning"
        variant="subtle"
        class="shrink-0"
        title="No se pudieron cargar los catálogos"
        :description="catalogError"
        icon="i-lucide-plug-zap"
      />

      <UForm
        :schema="schema"
        :state="state"
        class="contents"
        @submit="reviewOrder"
      >
        <InventoryWarehousePicker
          v-if="showWarehousePicker"
          v-model="state.warehouseId"
          :readonly="!mayChooseWarehouse"
          :description="mayChooseWarehouse ? undefined : 'Solo administración puede cambiar el almacén del pedido.'"
          :disabled="formDisabled"
        />
        <div class="grid gap-4 lg:grid-cols-2">
          <OrdersOrderCustomerFields
            v-model:customer-id="state.customerId"
            v-model:status-key="state.statusKey"
            v-model:repartidor-id="state.repartidorId"
            v-model:order-date="state.orderDate"
            v-model:promised-date="state.promisedDate"
            v-model:payment-status="state.paymentStatus"
            v-model:payment-method="state.paymentMethod"
            v-model:payment-date="state.paymentDate"
            v-model:requires-invoice="state.requiresInvoice"
            v-model:tags="state.tags"
            v-model:observations="state.observations"
            :customers="availableCustomers"
            :counter-customer-option="counterCustomerOption"
            :statuses="statuses"
            :repartidores="repartidores"
            :tag-options="tagOptions"
            :loading="catalogsLoading"
            :disabled="formDisabled"
            :lock-order-fields="isEditing && !isQuoteMode"
            :repartidor-required="repartidorRequired"
            :show-status="mayChooseInitialStatus && !isQuoteMode"
            :show-payment="mayManagePayment"
            :show-payment-selectors="props.saleType !== 'delivery'"
            :quote-mode="isQuoteMode"
            :counter-sale="props.saleType === 'counter'"
            :counter-pickup="isBodyShopOrder"
            :body-shop="isBodyShopOrder"
            :fixed-customer-name="bodyShopCustomer ? siigoCustomerName(bodyShopCustomer) || 'Carrocería' : undefined"
            :internal-customers="isInternalCustomerOrder"
            :show-customer-balance="isDeliverySale && !isQuoteMode"
            @customer-created="onCustomerCreated"
            @counter-customer-selected="onCounterCustomerSelected"
          >
            <template v-if="isBodyShopOrder" #lead>
              <OrdersCvrServiceOrderPicker
                v-model="cvrServiceOrder"
                :disabled="formDisabled"
              />
            </template>
          </OrdersOrderCustomerFields>

          <OrdersOrderHistoryPanel
            variant="card"
            :entries="existingOrder?.timeline ?? []"
            :empty-text="isEditing
              ? undefined
              : `El historial aparecerá cuando guardes ${documentWithArticle}.`"
          />
        </div>

        <OrdersOrderLinesTable
          v-model:discount-type="state.discountType"
          v-model:discount-value="state.discountValue"
          :lines="lines"
          :total="total"
          :discount-amount="orderDiscountAmount"
          :grand-total="grandTotal"
          :quote-mode="isQuoteMode"
          :editable-prices="mayEditLinePrices"
          :add-disabled="formDisabled"
          @add-product="productModalOpen = true"
          @remove="removeProduct"
          @observations="setObservations"
          @quantity="setQuantity"
          @price="setPrice"
          @discount="setDiscount"
        />

        <OrdersOrderProductAddModal
          v-model:open="productModalOpen"
          :products="products?.results || []"
          :loading="isHydrated && productStatus === 'pending'"
          :disabled="formDisabled"
          :quote-mode="isQuoteMode"
          @add="addSelectedProduct"
        />

        <OrdersOrderFormActions
          :saving="saving"
          :saving-draft="savingDraft"
          :disabled="reviewDisabled"
          :quote-mode="isQuoteMode"
          :editing="isEditing"
          :show-save-draft="!isEditing && !pickupAtCounter"
          :cancel-to="cancelPath"
          @save-draft="saveAsQuote"
        />
      </UForm>

      <UModal
        v-model:open="summaryOpen"
        :title="modalPhase === 'sending'
          ? undefined
          : modalPhase === 'done'
            ? completionTitle
            : `Resumen ${documentOf}`"
        :close="false"
        :dismissible="false"
      >
        <template #body>
          <div v-if="modalPhase === 'sending'" class="flex flex-col items-center justify-center gap-3 py-10">
            <UIcon name="i-lucide-loader-circle" class="size-8 animate-spin text-primary" />
            <p class="text-sm text-muted">
              {{ submissionIntent === 'save-and-pay'
                ? 'Guardando el pedido y registrando el pago…'
                : isEditing && isQuoteMode
                  ? 'Actualizando cotización…'
                  : submissionIntent === 'draft'
                    ? 'Guardando cotización…'
                    : `Enviando ${documentWithArticle}…` }}
            </p>
          </div>
          <div v-else-if="modalPhase === 'done'" class="flex flex-col items-center justify-center gap-3 py-10 text-center">
            <UIcon name="i-lucide-circle-check" class="size-10 text-success" />
            <p class="text-lg font-semibold">
              {{ completionMessage }}
            </p>
            <p v-if="createdOrder" class="text-sm text-muted">
              {{ completionDetail }}
            </p>
          </div>
          <div v-else-if="pendingSubmission" class="space-y-4">
            <div v-if="isBodyShopOrder && cvrServiceOrder">
              <p class="text-sm text-muted">
                Orden de trabajo
              </p>
              <p class="font-medium">
                {{ cvrServiceOrder.orderNumber }}
                <span class="text-muted">· {{ cvrServiceOrderDescription(cvrServiceOrder) }}</span>
              </p>
            </div>
            <div>
              <p class="text-sm text-muted">
                Cliente
              </p>
              <p class="font-medium">
                {{ selectedCustomerName }}
              </p>
            </div>
            <div v-if="!pickupAtCounter">
              <p class="text-sm text-muted">
                Fecha de entrega
              </p>
              <p class="font-medium">
                {{ formatDate(pendingSubmission.promisedDate) }}
              </p>
            </div>
            <div v-if="isDeliverySale">
              <p class="text-sm text-muted">
                Repartidor asignado
              </p>
              <p class="font-medium">
                {{ pendingRepartidor?.nombre || '—' }}
              </p>
            </div>
            <div v-if="pickupAtCounter && !isBodyShopOrder">
              <p class="text-sm text-muted">
                Método de pago
              </p>
              <p class="font-medium">
                {{ paymentMethodLabel(pendingSubmission.paymentMethod) }}
              </p>
            </div>
            <div v-if="pendingSubmission.tags.length">
              <p class="text-sm text-muted">
                Etiquetas
              </p>
              <p class="font-medium">
                {{ pendingSubmission.tags.join(', ') }}
              </p>
            </div>
            <div v-if="pendingSubmission.observations?.trim()">
              <p class="text-sm text-muted">
                Observaciones
              </p>
              <p class="font-medium whitespace-pre-wrap">
                {{ pendingSubmission.observations }}
              </p>
            </div>
            <div>
              <p class="mb-2 text-sm text-muted">
                Partidas
              </p>
              <ul class="divide-y divide-default rounded-lg border border-default">
                <li
                  v-for="line in lines"
                  :key="line.productId"
                  class="flex items-center justify-between gap-4 px-3 py-2"
                >
                  <div>
                    <p class="text-xs font-medium text-muted">
                      Código: {{ line.code }}
                    </p>
                    <p class="font-medium">
                      {{ line.name }}
                    </p>
                    <p class="text-sm text-muted">
                      {{ line.quantity }} {{ line.unit.name || line.unit.code || '' }} × {{ currency.format(line.unitPrice) }}
                    </p>
                    <p v-if="line.discountValue > 0" class="text-sm text-error">
                      Descuento: {{ line.discountType === 'porcentaje' ? `${line.discountValue}%` : currency.format(line.discountValue) }}
                    </p>
                  </div>
                  <p class="font-medium">
                    {{ currency.format(draftLineTotal(line)) }}
                  </p>
                </li>
              </ul>
            </div>
            <div
              v-if="orderDiscountAmount > 0"
              class="flex items-center justify-between border-t border-default pt-4"
            >
              <p class="text-sm text-muted">
                {{ isQuoteMode ? 'Descuento a la cotización' : 'Descuento al pedido' }}
              </p>
              <p class="font-medium text-error">
                -{{ currency.format(orderDiscountAmount) }}
              </p>
            </div>
            <div
              class="flex items-center justify-between pt-4"
              :class="orderDiscountAmount > 0 ? '' : 'border-t border-default'"
            >
              <p class="font-semibold text-primary">
                Total
              </p>
              <p class="text-lg font-semibold text-primary">
                {{ currency.format(grandTotal) }}
              </p>
            </div>
            <UAlert
              v-if="sendBlockedByRepartidor"
              color="warning"
              variant="subtle"
              title="Falta seleccionar un repartidor"
              :description="`Es necesario para enviar ${documentWithArticle} como ${sendStatusLabel.toLowerCase()}.`"
              icon="i-lucide-truck"
            />
          </div>
        </template>

        <template v-if="modalPhase !== 'sending'" #footer>
          <div
            v-if="modalPhase === 'done'"
            class="flex w-full flex-col gap-2 sm:flex-row sm:justify-end"
          >
            <UButton
              label="Ir a pedidos"
              icon="i-lucide-list"
              color="neutral"
              variant="outline"
              class="justify-center"
              @click="navigateTo(returnPath)"
            />
            <UButton
              v-if="createdOrder"
              :label="viewDocumentLabel"
              icon="i-lucide-eye"
              color="neutral"
              variant="soft"
              class="justify-center"
              @click="navigateTo(orderDetailLocation(createdOrder.id))"
            />
            <UButton
              v-if="createdOrder && createdOrder.status.key !== 'borrador'"
              label="Imprimir ticket"
              icon="i-lucide-printer"
              class="justify-center"
              :loading="printingTicket"
              @click="printTicket(createdOrder)"
            />
          </div>
          <OrdersOrderReviewActions
            v-else
            :editing="isEditing"
            :is-delivery-sale="isDeliverySale"
            :is-counter-sale="pickupAtCounter"
            :may-save-draft="maySaveDraft"
            :may-manage-payment="mayManagePayment"
            :allow-payment="!isBodyShopOrder"
            :saving="saving"
            :submission-intent="submissionIntent"
            :send-blocked="sendBlockedByRepartidor"
            :send-button-label="sendButtonLabel"
            :document-noun="documentNoun"
            @edit="editOrder"
            @submit="submitReview"
          />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>

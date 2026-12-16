<script setup lang="ts">
import Decimal from 'decimal.js'
import type { InventoryStock, InventoryWarehouse } from '#shared/types/inventory'
import type { InternalExpenseCreateInput } from '#shared/schemas/internal-expense'
import { fetchAllPages } from '~/composables/useCsvExport'
import { mexicoToday } from '~/utils/datetime'
import { formatMxn } from '~/utils/expense'
import { parseDate } from '@internationalized/date'
import type { DateValue } from '@internationalized/date'

const props = withDefaults(defineProps<{ saving?: boolean, submitError?: string }>(), { saving: false, submitError: '' })
const emit = defineEmits<{ submit: [input: InternalExpenseCreateInput] }>()
const open = defineModel<boolean>('open', { required: true })

const requestFetch = useRequestFetch()
const { data: warehouses, status: warehouseStatus, error: warehouseError } = useAsyncData('internal-expense-warehouses',
  () => fetchAllPages<InventoryWarehouse>('/api/inventory/warehouses', {}, 100, requestFetch),
  { server: false, lazy: true }
)
const warehouseItems = computed(() => (warehouses.value ?? []).filter(w => w.active).map(w => ({ label: w.name, value: w.id })))

const form = reactive({
  requestId: crypto.randomUUID(),
  date: mexicoToday(),
  warehouseId: '',
  reason: '',
  notes: '',
  lines: [] as Array<{ productId: string, quantity: string }>
})
const selectedProduct = shallowRef('')
const localError = shallowRef('')

const expenseDate = computed<DateValue | undefined>({
  get: () => form.date ? parseDate(form.date) : undefined,
  set: (value) => { form.date = value?.toString() ?? '' }
})

const { data: stocks, status: stockStatus, error: stockError, refresh: refreshStocks } = useAsyncData(
  () => `internal-expense-stocks-${form.warehouseId}`,
  () => form.warehouseId
    ? fetchAllPages<InventoryStock>('/api/inventory/stocks', { warehouseId: form.warehouseId }, 100, requestFetch)
    : Promise.resolve([] as InventoryStock[]),
  { server: false, lazy: true, watch: [() => form.warehouseId] }
)
const stockByProduct = computed(() => new Map((stocks.value ?? []).map(stock => [stock.productId, stock])))
const loadingStocks = computed(() => Boolean(form.warehouseId) && stockStatus.value === 'pending')
const availableProducts = computed(() => (stocks.value ?? [])
  .filter(stock => new Decimal(stock.available).gt(0) && !form.lines.some(line => line.productId === stock.productId))
  .map(stock => ({ id: stock.productId, code: stock.code, name: `${stock.name} · disponible ${stock.available}${stock.unit ? ` ${stock.unit}` : ''}` })))
// Solo admin y consulta reciben costos; el servidor valúa siempre con el costo vigente.
const showCosts = computed(() => (stocks.value ?? []).some(stock => stock.unitCost !== undefined))

function lineCost(line: { productId: string, quantity: string }) {
  const cost = stockByProduct.value.get(line.productId)?.unitCost
  if (!cost || !/^\d+(\.\d+)?$/.test(line.quantity)) return null
  return new Decimal(line.quantity).mul(cost).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber()
}
const estimatedTotal = computed(() => form.lines.reduce((sum, line) => sum + (lineCost(line) ?? 0), 0))
const missingCost = computed(() => form.lines.some(line => showCosts.value && !stockByProduct.value.get(line.productId)?.unitCost))

function addProduct() {
  if (!selectedProduct.value || form.lines.some(line => line.productId === selectedProduct.value)) return
  form.lines.push({ productId: selectedProduct.value, quantity: '' })
  selectedProduct.value = ''
}

function lineLabel(productId: string) {
  const stock = stockByProduct.value.get(productId)
  return stock ? `${stock.code} · ${stock.name}` : productId
}

function lineError(line: { productId: string, quantity: string }) {
  if (!line.quantity) return ''
  if (!/^\d{1,14}(\.\d{1,6})?$/.test(line.quantity) || !/[1-9]/.test(line.quantity)) return 'Usa una cantidad mayor a cero con hasta 6 decimales.'
  const available = stockByProduct.value.get(line.productId)?.available
  if (available && new Decimal(line.quantity).gt(available)) return `Supera lo disponible (${available}).`
  return ''
}

watch(() => form.warehouseId, () => {
  form.lines = []
  selectedProduct.value = ''
})

watch(open, (isOpen) => {
  if (!isOpen) return
  Object.assign(form, { requestId: crypto.randomUUID(), date: mexicoToday(), reason: '', notes: '', lines: [] })
  localError.value = ''
  if (!form.warehouseId && warehouseItems.value.length === 1) form.warehouseId = warehouseItems.value[0]!.value
  // Las existencias pudieron cambiar desde la última vez (otro gasto, pedidos, recepciones).
  else if (form.warehouseId) void refreshStocks()
}, { immediate: true })
watch(warehouseItems, (items) => {
  if (!form.warehouseId && items.length === 1) form.warehouseId = items[0]!.value
})

function submit() {
  localError.value = ''
  if (!form.warehouseId) localError.value = 'Selecciona el almacén de donde sale el material.'
  else if (form.reason.trim().length < 3) localError.value = 'Describe para qué se usó el material.'
  else if (!form.lines.length) localError.value = 'Agrega al menos un producto.'
  else if (form.lines.some(line => !line.quantity || lineError(line))) localError.value = 'Revisa las cantidades de los productos.'
  if (localError.value) return
  emit('submit', {
    requestId: form.requestId,
    date: form.date,
    warehouseId: form.warehouseId,
    reason: form.reason.trim(),
    notes: form.notes.trim(),
    lines: form.lines.map(line => ({ productId: line.productId, quantity: line.quantity }))
  })
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Agregar gasto interno"
    description="Material del inventario propio que consume la tienda (tape, thinner, transparente…). Se descuenta de la existencia y se valúa a costo."
    :dismissible="!props.saving"
    :close="!props.saving"
    :ui="{ content: 'max-w-3xl', footer: 'justify-end' }"
  >
    <template #body>
      <form id="internal-expense-form" class="grid gap-4 sm:grid-cols-2" @submit.prevent="submit">
        <UAlert
          v-if="props.submitError || localError"
          color="error"
          variant="subtle"
          title="No se pudo registrar el gasto interno"
          :description="props.submitError || localError"
          icon="i-lucide-circle-alert"
          class="sm:col-span-2"
        />

        <UFormField label="Fecha" required>
          <OrdersOrderDatePicker v-model="expenseDate" placeholder="Seleccionar fecha" />
        </UFormField>

        <UFormField label="Almacén" required>
          <USelect
            v-model="form.warehouseId"
            :items="warehouseItems"
            :loading="warehouseStatus === 'pending'"
            :disabled="props.saving || Boolean(warehouseError)"
            placeholder="Selecciona un almacén"
            class="w-full"
          />
          <p v-if="warehouseError" class="mt-2 text-sm text-error">
            No se pudieron cargar los almacenes.
          </p>
        </UFormField>

        <UFormField label="Motivo" required class="sm:col-span-2">
          <UInput
            v-model="form.reason"
            maxlength="250"
            placeholder="Ej. Material para igualaciones de la semana"
            :disabled="props.saving"
            class="w-full"
          />
        </UFormField>

        <div class="space-y-3 rounded-lg border border-default bg-elevated/30 p-4 sm:col-span-2">
          <div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <UFormField label="Producto" class="min-w-0">
              <ProductsProductSearch
                v-model="selectedProduct"
                :products="availableProducts"
                aria-label="Producto"
                :loading="loadingStocks"
                :disabled="!form.warehouseId || loadingStocks || Boolean(stockError) || props.saving"
              />
            </UFormField>
            <UButton
              label="Agregar producto"
              icon="i-lucide-plus"
              :disabled="!selectedProduct || props.saving"
              @click="addProduct"
            />
          </div>
          <p v-if="!form.warehouseId" class="text-sm text-muted">
            Selecciona el almacén para ver los productos con existencia.
          </p>
          <p v-else-if="stockError" role="alert" class="text-sm text-error">
            No se pudieron cargar las existencias.
            <UButton label="Reintentar" variant="link" @click="refreshStocks()" />
          </p>
          <p v-else-if="!loadingStocks && !availableProducts.length && !form.lines.length" class="text-sm text-muted">
            No hay productos con existencia disponible en este almacén.
          </p>

          <ul v-if="form.lines.length" class="divide-y divide-default">
            <li v-for="(line, index) in form.lines" :key="line.productId" class="flex flex-wrap items-start gap-3 py-3">
              <div class="min-w-48 flex-1">
                <p class="text-sm font-medium text-highlighted">
                  {{ lineLabel(line.productId) }}
                </p>
                <p class="text-xs text-muted">
                  Disponible: {{ stockByProduct.get(line.productId)?.available ?? '—' }} {{ stockByProduct.get(line.productId)?.unit ?? '' }}
                  <template v-if="showCosts">
                    · Costo unitario: {{ stockByProduct.get(line.productId)?.unitCost ? formatMxn(Number(stockByProduct.get(line.productId)?.unitCost)) : 'sin costo' }}
                  </template>
                </p>
                <p v-if="lineError(line)" class="mt-1 text-xs text-error">
                  {{ lineError(line) }}
                </p>
              </div>
              <UInput
                v-model="line.quantity"
                inputmode="decimal"
                placeholder="Cantidad"
                :aria-label="`Cantidad de ${lineLabel(line.productId)}`"
                :disabled="props.saving"
                class="w-32"
              />
              <p v-if="showCosts" class="w-28 pt-2 text-right text-sm tabular-nums">
                {{ lineCost(line) === null ? '—' : formatMxn(lineCost(line)!) }}
              </p>
              <UButton
                icon="i-lucide-x"
                :aria-label="`Quitar ${lineLabel(line.productId)}`"
                color="neutral"
                variant="ghost"
                :disabled="props.saving"
                @click="form.lines.splice(index, 1)"
              />
            </li>
          </ul>
          <div v-if="showCosts && form.lines.length" class="flex justify-between border-t border-default pt-3 text-sm">
            <span class="text-muted">Costo estimado</span>
            <span class="font-semibold tabular-nums">{{ formatMxn(estimatedTotal) }}</span>
          </div>
          <UAlert
            v-if="missingCost"
            color="warning"
            variant="subtle"
            icon="i-lucide-triangle-alert"
            description="Hay productos sin costo registrado. Registra una compra o una entrada con costo antes de consumirlos."
          />
        </div>

        <UFormField label="Notas" hint="Opcional" class="sm:col-span-2">
          <UTextarea
            v-model="form.notes"
            :rows="2"
            autoresize
            :maxrows="6"
            maxlength="1000"
            :disabled="props.saving"
            class="w-full"
          />
        </UFormField>
      </form>
    </template>

    <template #footer="{ close }">
      <AppButton
        label="Cancelar"
        intent="secondary"
        :disabled="props.saving"
        @click="close"
      />
      <AppButton
        type="submit"
        form="internal-expense-form"
        label="Registrar gasto interno"
        icon="i-lucide-save"
        :loading="props.saving"
        :disabled="props.saving || !form.lines.length"
      />
    </template>
  </UModal>
</template>

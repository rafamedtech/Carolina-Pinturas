<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { InternalExpenseItemRecord, InternalExpenseRecord } from '#shared/types/internal-expense'
import { formatDate, formatDateTime } from '~/utils/datetime'
import { formatMxn, internalExpenseTotal } from '~/utils/expense'

const props = withDefaults(defineProps<{
  expense: InternalExpenseRecord | null
  canVoid?: boolean
  voiding?: boolean
  submitError?: string
}>(), { canVoid: false, voiding: false, submitError: '' })
const emit = defineEmits<{ void: [reason: string] }>()
const open = defineModel<boolean>('open', { required: true })

const confirming = shallowRef(false)
const voidReason = shallowRef('')
watch(open, (isOpen) => {
  if (!isOpen) return
  confirming.value = false
  voidReason.value = ''
})

const showCosts = computed(() => props.expense?.totalCost !== null)
const columns = computed<TableColumn<InternalExpenseItemRecord>[]>(() => [
  { id: 'product', header: 'Producto', cell: ({ row }) => `${row.original.productCode} · ${row.original.productName}` },
  { accessorKey: 'quantity', header: 'Cantidad', cell: ({ row }) => `${Number(row.original.quantity).toLocaleString('es-MX', { maximumFractionDigits: 6 })}${row.original.unitName ? ` ${row.original.unitName}` : ''}` },
  ...(showCosts.value
    ? [
      { id: 'unitCost', header: 'Costo unitario', meta: { class: { th: 'text-right', td: 'text-right tabular-nums' } }, cell: ({ row }) => formatMxn(row.original.unitCost ?? 0) },
      { id: 'total', header: 'Costo', meta: { class: { th: 'text-right', td: 'text-right font-semibold tabular-nums' } }, cell: ({ row }) => formatMxn(row.original.total ?? 0) }
    ] satisfies TableColumn<InternalExpenseItemRecord>[]
    : [])
])
</script>

<template>
  <UModal
    v-model:open="open"
    :title="expense ? `Gasto interno GI-${expense.folio}` : 'Gasto interno'"
    description="Material del inventario propio valuado al costo del día en que se registró."
    :dismissible="!voiding"
    :close="!voiding"
    :ui="{ content: 'max-w-3xl', footer: 'justify-end' }"
  >
    <template #body>
      <div v-if="expense" class="space-y-4">
        <UAlert
          v-if="expense.voided"
          color="neutral"
          variant="subtle"
          icon="i-lucide-ban"
          title="Gasto interno anulado"
          :description="`${formatDateTime(expense.voided.at)} · ${expense.voided.by}: ${expense.voided.reason}. La existencia regresó al almacén.`"
        />
        <UAlert
          v-if="submitError"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          title="No se pudo anular"
          :description="submitError"
        />
        <DetailFields
          :columns="2"
          :fields="[
            { label: 'Fecha', value: formatDate(expense.date) },
            { label: 'Almacén', value: expense.warehouse },
            { label: 'Motivo', value: expense.reason, fullWidth: true },
            { label: 'Movimiento de inventario', value: `INV-${expense.movementFolio}` },
            { label: 'Costo total', value: internalExpenseTotal(expense) },
            { label: 'Registró', value: `${expense.createdBy.name} · ${formatDateTime(expense.createdAt)}` },
            ...(expense.notes ? [{ label: 'Notas', value: expense.notes, fullWidth: true }] : [])
          ]"
        />
        <DetailTable :data="expense.items" :columns="columns" empty="Sin productos" />

        <div v-if="confirming" class="space-y-3 rounded-lg border border-error/40 bg-error/5 p-4">
          <p class="text-sm text-default">
            Al anular se crea la reversa del movimiento y la existencia regresa al almacén. El registro se conserva como anulado.
          </p>
          <UFormField label="Motivo de la anulación" required>
            <UTextarea
              v-model="voidReason"
              autofocus
              :rows="2"
              maxlength="1000"
              :disabled="voiding"
              class="w-full"
            />
          </UFormField>
        </div>
      </div>
    </template>

    <template #footer="{ close }">
      <template v-if="expense && canVoid && !expense.voided">
        <AppButton
          v-if="!confirming"
          label="Anular gasto interno"
          icon="i-lucide-ban"
          intent="danger"
          variant="subtle"
          class="mr-auto"
          @click="confirming = true"
        />
        <AppButton
          v-else
          label="Confirmar anulación"
          icon="i-lucide-ban"
          intent="danger"
          class="mr-auto"
          :loading="voiding"
          :disabled="voiding || voidReason.trim().length < 3"
          @click="emit('void', voidReason.trim())"
        />
      </template>
      <AppButton
        label="Cerrar"
        intent="secondary"
        :disabled="voiding"
        @click="close"
      />
    </template>
  </UModal>
</template>

<script setup lang="ts">
import type { InternalExpenseRecord } from '#shared/types/internal-expense'
import { internalExpenseProducts, internalExpenseTotal } from '~/utils/expense'

defineProps<{ expenses: readonly InternalExpenseRecord[] }>()
const emit = defineEmits<{ select: [expense: InternalExpenseRecord] }>()
</script>

<template>
  <div class="flex flex-col gap-3 md:hidden">
    <template v-if="expenses.length">
      <ListRecordCard
        v-for="expense in expenses"
        :key="expense.id"
        :title="expense.reason"
        :eyebrow="`GI-${expense.folio} · ${formatDate(expense.date)}`"
        :aria-label="`Ver gasto interno GI-${expense.folio}: ${expense.reason}`"
        :fields="[
          { label: 'Productos', value: internalExpenseProducts(expense), fullWidth: true },
          { label: 'Almacén', value: expense.warehouse },
          { label: 'Estado', value: expense.status === 'anulado' ? 'Anulado' : 'Vigente' }
        ]"
        summary-label="Costo"
        :summary-value="internalExpenseTotal(expense)"
        actionable
        @select="emit('select', expense)"
      />
    </template>

    <div
      v-else
      class="flex flex-col items-center gap-2 rounded-lg border border-default bg-elevated/50 px-4 py-10 text-center"
    >
      <UIcon name="i-lucide-package-minus" class="size-8 text-muted" />
      <p class="text-sm text-muted">
        No hay gastos internos para mostrar.
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { ExpenseCreateRequest, ExpenseKind } from '~/utils/expense'
import { EXPENSE_KINDS, EXPENSE_TABS } from '~/utils/expense'
import { tableQueryField, tableQueryText } from '~/utils/tableQuery'

useSeoMeta({ title: 'Gastos' })

const tab = shallowRef<string>('operativos')
useTableQuery([tableQueryField('tipo', tab, tableQueryText('operativos', [...EXPENSE_KINDS]))])

// Cada pestaña monta su propia lista (con sus propias claves en la URL); al cambiar, el foco
// vuelve al selector de tipo para no perderlo con el componente desmontado.
const activeTab = computed({
  get: () => tab.value,
  set: async (value: string) => {
    if (value === tab.value) return
    tab.value = value
    await nextTick()
    focusTypeSelector(EXPENSE_TABS.find(item => item.value === value)?.label ?? '')
  }
})

// La lista nueva puede tardar unos cuadros en pintar sus pestañas: se espera a que el selector
// muestre el tipo elegido (el de la lista anterior aún puede estar en el DOM).
function focusTypeSelector(label: string, attempts = 10) {
  const target = [...document.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"][aria-selected="true"], [role="combobox"][aria-label="Tipo de gasto"]')]
    .find(element => element.offsetParent !== null && element.textContent?.trim() === label)
  if (target) target.focus()
  else if (attempts > 1) requestAnimationFrame(() => focusTypeSelector(label, attempts - 1))
}

// La solicitud abre el formulario en la pestaña correcta, aunque haya que cambiar de lista.
const createRequest = shallowRef<ExpenseCreateRequest | null>(null)
function requestCreate(kind: ExpenseKind) {
  tab.value = kind
  createRequest.value = { kind, id: Date.now() }
}
</script>

<template>
  <ExpensesInternalExpenseList
    v-if="tab === 'internos'"
    v-model:tab="activeTab"
    v-model:create-request="createRequest"
    @create="requestCreate"
  />
  <ExpensesExpenseList
    v-else
    v-model:tab="activeTab"
    v-model:create-request="createRequest"
    @create="requestCreate"
  />
</template>

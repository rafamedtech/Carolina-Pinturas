<script setup lang="ts">
import { formatDateTime } from '~/utils/datetime'
import type { OrderTimelineCategory, SalesOrderTimelineItem } from '~/types/orders'

const props = defineProps<{
  entries: readonly SalesOrderTimelineItem[]
  collapseAfter?: number
  filterable?: boolean
  emptyText?: string
}>()

const CATEGORY_META: Record<OrderTimelineCategory, { label: string, icon: string, color: string }> = {
  estado: { label: 'Estados', icon: 'i-lucide-flag', color: 'text-primary border-primary/40' },
  pedido: { label: 'Pedido', icon: 'i-lucide-file-pen', color: 'text-info border-info/40' },
  partida: { label: 'Partidas', icon: 'i-lucide-package', color: 'text-secondary border-secondary/40' },
  logistica: { label: 'Logística', icon: 'i-lucide-truck', color: 'text-warning border-warning/40' },
  pago: { label: 'Pagos', icon: 'i-lucide-wallet', color: 'text-success border-success/40' },
  cobro: { label: 'Cobros', icon: 'i-lucide-hand-coins', color: 'text-success border-success/40' },
  factura: { label: 'Factura', icon: 'i-lucide-receipt-text', color: 'text-info border-info/40' },
  credito: { label: 'Crédito', icon: 'i-lucide-calendar-clock', color: 'text-warning border-warning/40' }
}

const CHANGES_PREVIEW = 3

const category = shallowRef<OrderTimelineCategory | 'todas'>('todas')
const expanded = shallowRef(new Set<string>())

const categoryOptions = computed(() => {
  const present = new Set(props.entries.map(entry => entry.category))
  return [
    { label: 'Todo', value: 'todas' as const },
    ...(Object.keys(CATEGORY_META) as OrderTimelineCategory[])
      .filter(key => present.has(key))
      .map(key => ({ label: CATEGORY_META[key].label, value: key }))
  ]
})

// Si la categoría elegida deja de existir (p. ej. al recargar el pedido), vuelve a «Todo».
watch(categoryOptions, (options) => {
  if (!options.some(option => option.value === category.value)) category.value = 'todas'
})

function formatElapsed(minutes: number) {
  if (minutes < 60) return `${minutes} min`
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h`
  return `${Math.round(minutes / (60 * 24))} d`
}

/** Tiempo desde el cambio de estado anterior (no aplica al convertir una cotización). */
const elapsedById = computed(() => {
  const result = new Map<string, string>()
  let previous: SalesOrderTimelineItem | null = null
  const statusEntries = props.entries
    .filter(entry => entry.status)
    .sort((a, b) => a.at.localeCompare(b.at))
  for (const entry of statusEntries) {
    if (previous && !(entry.status!.from === 'borrador' && entry.status!.to === 'ingresado')) {
      const minutes = Math.round((new Date(entry.at).getTime() - new Date(previous.at).getTime()) / 60000)
      if (Number.isFinite(minutes) && minutes >= 0) result.set(entry.id, formatElapsed(minutes))
    }
    previous = entry
  }
  return result
})

const visibleEntries = computed(() => [...props.entries]
  .filter(entry => category.value === 'todas' || entry.category === category.value)
  .reverse())

function toggle(id: string) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

function moreLabel(count: number) {
  return count === 1 ? 'Ver 1 cambio más' : `Ver ${count} cambios más`
}

function visibleChanges(entry: SalesOrderTimelineItem) {
  return expanded.value.has(entry.id) ? entry.changes : entry.changes.slice(0, CHANGES_PREVIEW)
}
</script>

<template>
  <div class="space-y-4">
    <div
      v-if="filterable && categoryOptions.length > 2"
      role="group"
      aria-label="Filtrar historial por categoría"
      class="flex flex-wrap gap-1.5"
    >
      <UButton
        v-for="option in categoryOptions"
        :key="option.value"
        :label="option.label"
        size="xs"
        :color="category === option.value ? 'primary' : 'neutral'"
        :variant="category === option.value ? 'solid' : 'outline'"
        :aria-pressed="category === option.value"
        @click="category = option.value"
      />
    </div>

    <p v-if="!entries.length" class="text-sm text-muted">
      {{ emptyText ?? 'Sin cambios registrados.' }}
    </p>
    <p v-else-if="!visibleEntries.length" class="text-sm text-muted">
      Sin movimientos en esta categoría.
    </p>

    <ol v-else class="space-y-4">
      <li
        v-for="(entry, position) in visibleEntries"
        :key="entry.id"
        class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1"
        :class="{ hidden: collapseAfter !== undefined && position >= collapseAfter }"
      >
        <span
          class="mt-0.5 flex size-6 items-center justify-center rounded-full border bg-default"
          :class="CATEGORY_META[entry.category].color"
        >
          <UIcon :name="CATEGORY_META[entry.category].icon" class="size-3.5" />
          <span class="sr-only">{{ CATEGORY_META[entry.category].label }}</span>
        </span>

        <div class="min-w-0 space-y-1">
          <p class="font-medium break-words">
            {{ entry.title }}
            <span v-if="elapsedById.has(entry.id)" class="text-xs font-normal text-muted">
              ({{ elapsedById.get(entry.id) }})
            </span>
          </p>

          <p v-if="entry.description" class="text-sm break-words">
            {{ entry.description }}
          </p>

          <ul v-if="entry.changes.length" :id="`cambios-${entry.id}`" class="space-y-0.5 text-sm">
            <li
              v-for="(change, index) in visibleChanges(entry)"
              :key="`${entry.id}-${index}`"
              class="break-words"
            >
              <span class="text-muted">{{ `${change.label}: ` }}</span>
              <template v-if="change.before !== null && change.after !== null">
                <del class="text-muted decoration-1"><span class="sr-only">antes: </span>{{ change.before }}</del>
                → <ins class="no-underline"><span class="sr-only">después: </span>{{ change.after }}</ins>
              </template>
              <span v-else-if="change.after !== null">{{ change.after }}</span>
              <del v-else-if="change.before !== null" class="text-muted decoration-1"><span class="sr-only">eliminado: </span>{{ change.before }}</del>
              <span v-else class="text-muted">—</span>
            </li>
          </ul>
          <UButton
            v-if="entry.changes.length > CHANGES_PREVIEW"
            :label="expanded.has(entry.id) ? 'Ver menos' : moreLabel(entry.changes.length - CHANGES_PREVIEW)"
            size="xs"
            color="neutral"
            variant="link"
            class="px-0"
            :aria-expanded="expanded.has(entry.id)"
            :aria-controls="`cambios-${entry.id}`"
            @click="toggle(entry.id)"
          />

          <p class="text-sm text-muted">
            {{ entry.actor?.name ?? 'Sistema' }} · {{ formatDateTime(entry.at) }}
          </p>
        </div>
      </li>
    </ol>
  </div>
</template>

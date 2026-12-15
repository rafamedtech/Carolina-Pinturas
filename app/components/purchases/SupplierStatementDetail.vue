<script setup lang="ts">
import { readApiErrorMessage, type CsvColumn } from '@rafamedtech/nuxt-shared/utils'
import type { SupplierStatementAction } from '#shared/schemas/payables'
import type { SupplierStatementRow, SupplierStatementView } from '~/types/purchases'
import { formatDate } from '~/utils/datetime'
import { paymentMethodLabel } from '~/utils/orderPayment'
import { purchaseMoney } from '~/utils/purchaseFormat'

const route = useRoute()
const { canWrite } = useAuth()
const id = computed(() => String(route.params.id))
const { data: statement, error: loadError, status: loadStatus, refresh } = useFetch<SupplierStatementView>(() => `/api/purchases/statements/${id.value}`, { lazy: true, server: false })
const busy = shallowRef(false)
const error = shallowRef('')
const editable = computed(() => canWrite.value && statement.value && !statement.value.voidedAt)
const money = (value: number) => purchaseMoney(value, statement.value?.currencyCode ?? 'MXN')
const rowKey = (row: SupplierStatementRow) => `${row.entityType}:${row.entityId}`
const reference = (row: SupplierStatementRow) => row.entityType === 'payment' ? paymentMethodLabel(row.reference) : row.reference

/** Ejecuta una acción; el error queda en `error`, visible en la página y en el modal abierto. */
async function act(command: SupplierStatementAction['command']) {
  if (!statement.value || busy.value) return false
  busy.value = true
  error.value = ''
  try {
    statement.value = await $fetch<SupplierStatementView>(`/api/purchases/statements/${statement.value.id}/actions`, { method: 'POST', body: { version: statement.value.version, command } })
    return true
  } catch (e) {
    error.value = readApiErrorMessage(e, ['data.statusMessage']) || 'No se pudo guardar. Recarga antes de continuar.'
    return false
  } finally { busy.value = false }
}
async function reload() {
  error.value = ''
  await refresh()
}

type Modal = { kind: 'difference', row: SupplierStatementRow } | { kind: 'extra' } | { kind: 'removeExtra', id: string, description: string } | { kind: 'void' }
const modal = shallowRef<Modal>()
function openModal(value: Modal) {
  error.value = ''
  modal.value = value
}
function modalOpen(kind: Modal['kind']) {
  return computed({ get: () => modal.value?.kind === kind, set: (value) => {
    if (!value) modal.value = undefined
  } })
}
const differenceOpen = modalOpen('difference')
const extraOpen = modalOpen('extra')
const removeExtraOpen = modalOpen('removeExtra')
const voidOpen = modalOpen('void')
const differenceRow = computed(() => modal.value?.kind === 'difference' ? modal.value.row : undefined)
const removing = computed(() => modal.value?.kind === 'removeExtra' ? modal.value : undefined)

async function saveDifference(value: { statementAmount: number | null, note: string | null }) {
  const row = differenceRow.value
  if (row && await act({ action: 'check', entityType: row.entityType, entityId: row.entityId, status: 'difference', ...value })) modal.value = undefined
}
async function saveExtra(value: { date: string, reference: string | null, description: string, amount: number }) {
  if (await act({ action: 'addExtra', ...value })) modal.value = undefined
}
async function removeExtra() {
  if (removing.value && await act({ action: 'voidExtra', id: removing.value.id })) modal.value = undefined
}
async function confirmVoid(reason: string) {
  if (await act({ action: 'void', reason })) modal.value = undefined
}

const infoFields = computed(() => statement.value
  ? [
      { key: 'provider', label: 'Proveedor', value: statement.value.providerName },
      { key: 'date', label: 'Corte', value: formatDate(statement.value.statementDate) },
      { key: 'currency', label: 'Moneda', value: statement.value.currencyCode },
      { key: 'reference', label: 'Referencia', value: statement.value.reference },
      { key: 'progress', label: 'Avance', value: `${statement.value.totals.matched} coinciden · ${statement.value.totals.differences} diferencias · ${statement.value.totals.pending} pendientes`, fullWidth: true },
      ...(statement.value.notes ? [{ key: 'notes', label: 'Notas', value: statement.value.notes, fullWidth: true }] : [])
    ]
  : [])
const totals = computed(() => statement.value
  ? [
      { label: 'Saldo según el proveedor', value: statement.value.providerBalance },
      { label: 'Saldo en el sistema', value: statement.value.totals.systemBalance },
      { label: 'Partidas solo del estado de cuenta', value: statement.value.totals.extras },
      { label: 'Diferencias de importe marcadas', value: statement.value.totals.adjustments },
      { label: 'Diferencia sin explicar', value: statement.value.totals.unexplained, strong: true }
    ]
  : [])
const csvColumns: CsvColumn<SupplierStatementRow>[] = [
  { key: 'date', label: 'Fecha', value: row => formatDate(row.date) },
  { key: 'reference', label: 'Referencia', value: reference },
  { key: 'description', label: 'Concepto' },
  { key: 'charge', label: 'Cargo', value: row => row.charge || '' },
  { key: 'credit', label: 'Abono', value: row => row.credit || '' },
  { key: 'check', label: 'Conciliación', value: row => row.check ? (row.check.status === 'match' ? 'Coincide' : 'Diferencia') : 'Pendiente' },
  { key: 'statementAmount', label: 'Importe en estado de cuenta', value: row => row.check?.statementAmount ?? '' },
  { key: 'note', label: 'Nota', value: row => row.check?.note ?? '' }
]
function print() {
  window.print()
}
</script>

<template>
  <UDashboardPanel id="supplier-statement">
    <template #header>
      <DashboardNavbar :title="statement ? `Estado de cuenta · ${statement.providerName}` : 'Estado de cuenta'">
        <template #leading>
          <UButton
            to="/compras/estados-de-cuenta"
            icon="i-lucide-arrow-left"
            color="neutral"
            variant="ghost"
            aria-label="Volver a estados de cuenta"
          />
        </template>
        <template #trailing>
          <UBadge
            v-if="statement?.voidedAt"
            label="Anulado"
            color="neutral"
            variant="subtle"
          />
        </template>
        <template #right="{ close }">
          <AppCsvExportButton
            v-if="statement"
            :filename="`estado-de-cuenta-${statement.statementDate}`"
            :columns="csvColumns"
            :rows="statement.rows"
          />
          <UButton
            label="Imprimir"
            icon="i-lucide-printer"
            color="neutral"
            variant="outline"
            :ui="{ label: 'hidden sm:inline' }"
            :disabled="!statement"
            @click="print"
          />
          <UButton
            v-if="editable"
            label="Anular"
            icon="i-lucide-ban"
            color="error"
            variant="ghost"
            :ui="{ label: 'hidden sm:inline' }"
            :disabled="busy"
            @click="openModal({ kind: 'void' }); close()"
          />
        </template>
      </DashboardNavbar>
      <DetailBreadcrumbs
        :items="[
          { label: 'Cuentas por pagar', icon: 'i-lucide-wallet', to: '/compras/cuentas-por-pagar' },
          { label: 'Estados de cuenta', to: '/compras/estados-de-cuenta' },
          { label: statement ? formatDate(statement.statementDate) : 'Estado de cuenta' }
        ]"
      />
    </template>

    <template #body>
      <ListLoading v-if="!statement && ['idle', 'pending'].includes(loadStatus)" />
      <UAlert
        v-if="loadError"
        title="No se pudo cargar el estado de cuenta."
        :description="loadError.data?.statusMessage"
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
      />
      <div v-if="statement" class="statement-print flex flex-col gap-4">
        <h1 class="hidden text-lg font-semibold print:block">
          Estado de cuenta · {{ statement.providerName }} · {{ formatDate(statement.statementDate) }}
        </h1>
        <UAlert
          v-if="error && !modal"
          :title="error"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          :actions="[{ label: 'Recargar', icon: 'i-lucide-refresh-cw', color: 'neutral', variant: 'outline', onClick: reload }]"
          class="print:hidden"
        />
        <UAlert
          v-if="statement.voidedAt"
          :title="`Anulado: “${statement.voidReason}”`"
          color="neutral"
          variant="subtle"
          icon="i-lucide-ban"
        />

        <div class="grid gap-4 lg:grid-cols-[1fr_minmax(0,24rem)]">
          <DetailCard title="Estado de cuenta" icon="i-lucide-file-check">
            <DetailFields :fields="infoFields" :columns="3" />
          </DetailCard>
          <DetailCard title="Conciliación" icon="i-lucide-scale">
            <dl class="divide-y divide-default text-sm">
              <div
                v-for="total in totals"
                :key="total.label"
                class="flex justify-between gap-3 py-2"
                :class="total.strong ? 'font-semibold' : ''"
              >
                <dt>{{ total.label }}</dt>
                <dd class="tabular-nums" :class="total.strong ? (total.value === 0 ? 'text-success' : 'text-error') : ''">
                  {{ money(total.value) }}
                </dd>
              </div>
            </dl>
          </DetailCard>
        </div>

        <DetailCard title="Facturas y abonos en el sistema" :description="`Hasta el ${formatDate(statement.statementDate)}. Marca cada partida contra el PDF del proveedor.`">
          <p v-if="!statement.rows.length" class="py-6 text-center text-sm text-muted">
            Sin facturas ni abonos de este proveedor en {{ statement.currencyCode }} hasta la fecha de corte.
          </p>
          <ul v-else class="divide-y divide-default">
            <li v-for="row in statement.rows" :key="rowKey(row)" class="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div class="min-w-0">
                <p class="font-medium">
                  {{ reference(row) }} <span class="font-normal text-muted">· {{ row.description }}</span>
                </p>
                <p class="text-xs text-muted tabular-nums">
                  {{ formatDate(row.date) }}<template v-if="row.check?.status === 'difference'">
                    · En estado de cuenta: {{ row.check.statementAmount === null ? 'no aparece' : money(row.check.statementAmount) }}<template v-if="row.check.note">
                      · {{ row.check.note }}
                    </template>
                  </template>
                </p>
              </div>
              <div class="flex items-center gap-3">
                <span class="tabular-nums" :class="row.credit ? 'text-success' : ''">{{ row.credit ? `−${money(row.credit)}` : money(row.charge) }}</span>
                <UBadge
                  :label="row.check ? (row.check.status === 'match' ? 'Coincide' : 'Diferencia') : 'Pendiente'"
                  :color="row.check ? (row.check.status === 'match' ? 'success' : 'warning') : 'neutral'"
                  variant="subtle"
                  size="sm"
                />
                <div v-if="editable" class="flex items-center print:hidden">
                  <UButton
                    v-if="row.check?.status !== 'match'"
                    icon="i-lucide-check"
                    color="success"
                    variant="ghost"
                    size="sm"
                    :aria-label="`Marcar ${reference(row)} como coincide`"
                    :disabled="busy"
                    @click="act({ action: 'check', entityType: row.entityType, entityId: row.entityId, status: 'match' })"
                  />
                  <UButton
                    icon="i-lucide-triangle-alert"
                    color="warning"
                    variant="ghost"
                    size="sm"
                    :aria-label="`Marcar diferencia en ${reference(row)}`"
                    :disabled="busy"
                    @click="openModal({ kind: 'difference', row })"
                  />
                  <UButton
                    v-if="row.check"
                    icon="i-lucide-undo-2"
                    color="neutral"
                    variant="ghost"
                    size="sm"
                    :aria-label="`Quitar marca de ${reference(row)}`"
                    :disabled="busy"
                    @click="act({ action: 'uncheck', entityType: row.entityType, entityId: row.entityId })"
                  />
                </div>
              </div>
            </li>
          </ul>
        </DetailCard>

        <DetailCard title="Partidas solo del estado de cuenta" description="Cargos o abonos que el proveedor reporta y no están en el sistema. Positivo = cargo; negativo = abono.">
          <template v-if="editable" #footer>
            <UButton
              label="Agregar partida"
              icon="i-lucide-plus"
              color="neutral"
              variant="outline"
              size="sm"
              class="print:hidden"
              @click="openModal({ kind: 'extra' })"
            />
          </template>
          <p v-if="!statement.extras.length" class="py-4 text-center text-sm text-muted">
            Sin partidas adicionales.
          </p>
          <ul v-else class="divide-y divide-default">
            <li v-for="item in statement.extras" :key="item.id" class="flex items-center justify-between gap-3 py-3 text-sm">
              <div class="min-w-0">
                <p class="font-medium">
                  {{ item.description }}
                </p>
                <p class="text-xs text-muted">
                  {{ formatDate(item.date) }}<template v-if="item.reference">
                    · {{ item.reference }}
                  </template>
                </p>
              </div>
              <div class="flex items-center gap-2">
                <span class="tabular-nums">{{ money(item.amount) }}</span>
                <UButton
                  v-if="editable"
                  icon="i-lucide-trash-2"
                  color="error"
                  variant="ghost"
                  size="sm"
                  class="print:hidden"
                  :aria-label="`Quitar partida ${item.description}`"
                  :disabled="busy"
                  @click="openModal({ kind: 'removeExtra', id: item.id, description: item.description })"
                />
              </div>
            </li>
          </ul>
        </DetailCard>
      </div>

      <PurchasesStatementDifferenceModal
        v-model:open="differenceOpen"
        :row="differenceRow"
        :label="differenceRow ? reference(differenceRow) : ''"
        :currency="statement?.currencyCode ?? 'MXN'"
        :busy="busy"
        :error="error"
        :money="money"
        @save="saveDifference"
      />
      <PurchasesStatementExtraModal
        v-model:open="extraOpen"
        :default-date="statement?.statementDate ?? ''"
        :currency="statement?.currencyCode ?? 'MXN'"
        :busy="busy"
        :error="error"
        @save="saveExtra"
      />
      <UModal v-model:open="removeExtraOpen" title="Quitar partida" :description="removing ? `«${removing.description}» deja de contar en la conciliación.` : undefined">
        <template v-if="error" #body>
          <UAlert
            v-if="error"
            :title="error"
            color="error"
            variant="subtle"
            icon="i-lucide-circle-alert"
          />
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton
              label="Volver"
              color="neutral"
              variant="outline"
              :disabled="busy"
              @click="removeExtraOpen = false"
            />
            <UButton
              label="Quitar partida"
              color="error"
              :loading="busy"
              @click="removeExtra"
            />
          </div>
        </template>
      </UModal>
      <PurchasesPurchaseReasonModal
        v-model:open="voidOpen"
        title="Anular estado de cuenta"
        description="La conciliación queda como histórico; no cambia facturas, abonos ni gastos."
        confirm-label="Anular"
        :busy="busy"
        :error="error"
        @confirm="confirmVoid"
      />
    </template>
  </UDashboardPanel>
</template>

<style>
@media print {
  body * { visibility: hidden; }
  .statement-print, .statement-print * { visibility: visible; }
  .statement-print { position: absolute; inset: 0; padding: 20px; color: black; background: white; }
}
</style>

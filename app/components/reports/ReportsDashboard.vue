<script setup lang="ts">
import { dashboardNumber } from '~/utils/dashboardFormatters'
import { reportCurrency } from '~/utils/reportPeriods'
import { formatDate } from '~/utils/datetime'

const props = defineProps<{
  month: string
  view: 'monthly' | 'annual'
}>()

const { data, status, error, refresh } = useBusinessReports(toRef(props, 'month'), toRef(props, 'view'))
const annual = computed(() => data.value?.period.mode === 'annual')
const salesChannels = computed(() => {
  const report = data.value
  if (!report) return []

  const previousAmounts = new Map([
    ['counter', report.metrics.previousCounterSales],
    ['seller', report.metrics.previousSellerSales],
    ['internal', report.metrics.previousInternalSales]
  ])

  return report.salesChannels.map(channel => ({
    ...channel,
    previousAmount: previousAmounts.get(channel.key) ?? 0
  }))
})
const sectionHeadingUi = { root: 'flex-nowrap', title: 'text-base tracking-tight' }
const errorMessage = computed(() =>
  error.value?.data?.statusMessage || 'No fue posible generar los reportes del periodo.'
)

function plural(count: number, singular: string, pluralLabel: string) {
  return `${dashboardNumber.format(count)} ${count === 1 ? singular : pluralLabel}`
}
</script>

<template>
  <div class="flex w-full flex-col gap-6">
    <RetryAlert
      v-if="error"
      color="warning"
      title="Reportes no disponibles"
      :description="errorMessage"
      icon="i-lucide-cloud-alert"
      :loading="status === 'pending'"
      @retry="refresh()"
    />

    <template v-if="['idle', 'pending'].includes(status)">
      <USkeleton class="h-6 w-48 rounded-md" />
      <ReportsSkeleton variant="metrics" :count="4" label="Cargando datos del reporte" />
      <div class="grid gap-4 xl:grid-cols-3">
        <USkeleton class="h-80 rounded-lg xl:col-span-2" />
        <USkeleton class="h-80 rounded-lg" />
      </div>
      <USkeleton class="h-96 rounded-lg" />
      <ReportsSkeleton variant="panels" />
    </template>

    <template v-else-if="data && !error">
      <section aria-labelledby="reports-summary" class="space-y-3">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <DetailSectionHeading
            title-id="reports-summary"
            :title="`Resultado del ${annual ? 'año' : 'mes'}`"
            color="primary"
            class="tracking-tight"
          />
          <p class="text-xs text-muted">
            {{ data.period.label }} · importes en MXN antes de IVA
          </p>
        </div>
        <p v-if="annual" class="text-xs text-muted">
          {{ data.period.elapsedDays ? `Acumulado al ${formatDate(data.dailyMovements.at(-1)?.date)}.` : 'El año seleccionado aún no inicia.' }}
          Las variaciones se comparan con el año anterior completo.
        </p>
        <ReportsSummaryCardsAdapter :metrics="data.metrics" :annual="annual" />
        <div class="grid gap-4 xl:grid-cols-3">
          <ReportsProfitStatement :annual="annual" :metrics="data.metrics" class="xl:col-span-2" />
          <ReportsMonthPace :period="data.period" :metrics="data.metrics" :ui="{ title: 'text-base' }" />
        </div>
        <ReportsCashFlowChart :data="data.dailyMovements" :annual="annual" />
      </section>

      <section aria-labelledby="reports-sales" class="space-y-3">
        <ReportsSectionHeading
          id="reports-sales"
          title="Ventas"
          marker="bg-primary"
          :amount="data.metrics.sales"
          :ui="sectionHeadingUi"
        />
        <ReportsSalesChannels :channels="salesChannels" :ui="{ title: 'text-base' }" />
        <!-- Ritmo de venta oculto temporalmente. Para reactivarlo:
        <ReportsPeriodAnalysis :report="data" />
        -->
        <div class="grid gap-4 xl:grid-cols-3">
          <ReportsBreakdownCard
            :ui="{ title: 'text-base' }"
            title="Ventas por línea"
            description="Línea de producto en Siigo."
            icon="i-lucide-paint-bucket"
            color="primary"
            :items="data.salesByLine"
            empty-icon="i-lucide-paint-bucket"
            empty-title="Sin ventas"
            :count-label="count => plural(count, 'partida', 'partidas')"
          />
          <ReportsRankingCard
            :ui="{ title: 'text-base' }"
            title="Productos destacados"
            description="Productos con mayor venta del periodo."
            icon="i-lucide-package-open"
            empty="Sin productos vendidos"
            :items="data.topProducts"
            :count-label="count => `${dashboardNumber.format(count)} uds.`"
          />
          <ReportsRankingCard
            :ui="{ title: 'text-base' }"
            title="Clientes principales"
            description="Concentración de ventas por cliente."
            icon="i-lucide-users"
            empty="Sin clientes con ventas"
            :items="data.topCustomers"
            :count-label="count => plural(count, 'pedido', 'pedidos')"
          />
        </div>
      </section>

      <section aria-labelledby="reports-materials" class="space-y-3">
        <ReportsSectionHeading
          id="reports-materials"
          title="Compras de material"
          marker="bg-violet-500"
          :amount="data.metrics.materialPurchases"
          :ui="sectionHeadingUi"
        />
        <p v-if="data.metrics.internalExpenses" class="text-sm text-muted">
          Neto de {{ reportCurrency.format(data.metrics.internalExpenses) }} en autoconsumo, que se reclasifica a gastos operativos como «Gastos internos». La utilidad neta no cambia.
        </p>
        <div class="grid gap-4 xl:grid-cols-3">
          <ReportsRankingCard
            :ui="{ title: 'text-base' }"
            title="Proveedores de material"
            :description="`Pagos a proveedores registrados en el ${annual ? 'año' : 'mes'}.`"
            icon="i-lucide-truck"
            :empty="`Sin compras de material en este ${annual ? 'año' : 'mes'}`"
            :items="data.topMaterialProviders"
            :count-label="count => plural(count, 'pago', 'pagos')"
            color="material"
            exact-amounts
            class="xl:col-span-2"
          />
          <ReportsPurchaseInvoices :annual="annual" :totals="data.metrics.purchaseInvoiceTotals" />
        </div>
      </section>

      <section aria-labelledby="reports-operating" class="space-y-3">
        <ReportsSectionHeading
          id="reports-operating"
          title="Gastos operativos"
          marker="bg-warning"
          :amount="data.metrics.operatingExpenses"
          :ui="sectionHeadingUi"
        />
        <ReportsBreakdownCard
          :ui="{ title: 'text-base' }"
          title="Gastos operativos por categoría"
          description="Renta, nómina, servicios, autoconsumo y demás costos de operar, sin compras de material."
          icon="i-lucide-chart-pie"
          color="warning"
          :items="data.operatingExpenseCategories"
          empty-icon="i-lucide-receipt"
          empty-title="Sin gastos operativos"
          :count-label="count => plural(count, 'gasto', 'gastos')"
        >
          <template #footer>
            <ReportsExpenseDetails :expenses="data.expenseDetails" :period-label="data.period.label" />
          </template>
        </ReportsBreakdownCard>
      </section>

      <section aria-labelledby="reports-collections" class="space-y-3">
        <ReportsSectionHeading
          id="reports-collections"
          title="Cobranza y flujo"
          marker="bg-success"
          :amount="data.metrics.collections"
          :ui="sectionHeadingUi"
        />
        <div class="grid gap-4 xl:grid-cols-2">
          <ReportsRankingCard
            :ui="{ title: 'text-base' }"
            title="Saldo por cobrar"
            :description="`Saldo vigente de pedidos del ${annual ? 'año' : 'mes'}.`"
            icon="i-lucide-hourglass"
            :empty="`Sin clientes con adeudo en este ${annual ? 'año' : 'mes'}`"
            :items="data.topDebtors"
            :count-label="count => plural(count, 'pedido con saldo', 'pedidos con saldo')"
            exact-amounts
          >
            <template #summary>
              <DetailFields
                :fields="[
                  { key: 'outstanding', label: 'Pendiente', value: reportCurrency.format(data.metrics.outstandingBalance) },
                  { key: 'collections', label: 'Cobrado', value: reportCurrency.format(data.metrics.collections) },
                  { key: 'net', label: 'Flujo neto', value: reportCurrency.format(data.metrics.netCashFlow) }
                ]"
                :columns="3"
                class="mb-4 rounded-lg bg-elevated/60 p-3"
              >
                <template #value="{ field }">
                  <span class="tabular-nums" :class="field.key === 'net' && data.metrics.netCashFlow < 0 ? 'text-error' : 'text-highlighted'">{{ field.value }}</span>
                </template>
              </DetailFields>
              <p class="mb-4 text-xs text-muted tabular-nums">
                {{ dashboardNumber.format(data.metrics.collectionCoveragePercentage) }}% de los pedidos del {{ annual ? 'año' : 'mes' }} ya está cubierto. El flujo neto resta todos los egresos a lo cobrado.
              </p>
              <p v-if="data.topDebtors.length" class="mb-2 text-xs font-medium text-muted">
                Clientes con mayor adeudo
              </p>
            </template>
          </ReportsRankingCard>
          <ReportsBreakdownCard
            :ui="{ title: 'text-base' }"
            title="Cobros por método"
            description="Cómo entra el dinero al negocio."
            icon="i-lucide-wallet-cards"
            color="success"
            :items="data.paymentMethods"
            empty-icon="i-lucide-hand-coins"
            empty-title="Sin cobros"
            :count-label="count => plural(count, 'movimiento', 'movimientos')"
          />
        </div>
      </section>
    </template>
  </div>
</template>

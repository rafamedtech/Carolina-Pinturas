<script setup lang="ts">
import type { ReceivableCurrencyTotals } from '#shared/types/receivables'
import { formatDate } from '~/utils/datetime'
import { RECEIVABLE_BUCKETS, receivableMoney } from '~/utils/receivables'

const props = defineProps<{
  totals: ReceivableCurrencyTotals | null
  asOf: string
  currency: string
  loading: boolean
  failed: boolean
}>()

function amount(value: number | undefined) {
  return props.failed ? '—' : receivableMoney(value ?? 0)
}
const agingBuckets = RECEIVABLE_BUCKETS.filter(bucket => bucket.key !== 'no_credit')
</script>

<template>
  <section class="space-y-4" aria-label="Resumen de cobranza" :aria-busy="loading">
    <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <DetailStatCard
        title="Saldo por cobrar"
        icon="i-lucide-wallet"
        :value="amount(totals?.balance)"
        :unit="currency"
        :loading="loading"
      >
        <p v-if="!failed" class="mt-2 text-xs text-muted">
          Al {{ formatDate(asOf) }} · {{ totals?.documents ?? 0 }} {{ totals?.documents === 1 ? 'pedido' : 'pedidos' }}
        </p>
      </DetailStatCard>
      <DetailStatCard
        title="Vencido"
        icon="i-lucide-alarm-clock"
        :value="amount(totals?.overdue)"
        :unit="currency"
        :loading="loading"
      />
      <DetailStatCard
        title="Por vencer"
        icon="i-lucide-calendar-days"
        :value="amount(totals?.buckets.current)"
        :unit="currency"
        :loading="loading"
      />
      <DetailStatCard
        title="Saldo sin crédito"
        icon="i-lucide-hand-coins"
        :value="amount(totals?.buckets.no_credit)"
        :unit="currency"
        :loading="loading"
      >
        <p class="mt-2 text-xs text-muted">
          Entregados sin autorizador ni vencimiento
        </p>
      </DetailStatCard>
    </div>
    <div v-if="!loading && !failed" class="rounded-xl border border-default bg-muted/30 p-5">
      <div class="flex items-baseline justify-between gap-2">
        <h3 class="text-sm font-semibold">
          Antigüedad del saldo con crédito
        </h3>
        <span class="text-xs text-muted">{{ currency }} · días vencidos al {{ formatDate(asOf) }}</span>
      </div>
      <div class="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-5">
        <div
          v-for="bucket in agingBuckets"
          :key="bucket.key"
          class="border-l-2 pl-3"
          :class="bucket.key === 'current' ? 'border-default' : 'border-error/30'"
        >
          <p class="text-xs text-muted">
            {{ bucket.label }}
          </p>
          <p class="mt-2 text-sm font-semibold tabular-nums">
            {{ receivableMoney(totals?.buckets[bucket.key] ?? 0) }}
          </p>
        </div>
      </div>
    </div>
  </section>
</template>

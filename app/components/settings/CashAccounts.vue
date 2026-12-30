<script setup lang="ts">
import { cashRuleKey, cashRuleMethodLabel, cashRuleSlots, type CashAccountRulesResponse, type CashRuleSlot } from '#shared/schemas/cash-account-rules'
import { apiErrorMessage } from '~/utils/apiError'
import { formatDateTime } from '~/utils/datetime'

const NONE = 'none'
const { data, status, error: loadError, refresh } = useFetch<CashAccountRulesResponse>('/api/cvr/cash-account-rules', { lazy: true, server: false })
const toast = useToast()
const saving = shallowRef(false)
const saveError = shallowRef('')
const draft = ref<Record<string, string>>({})

const sections = [
  { id: 'settings-accounts-in', title: 'Ingresos', icon: 'i-lucide-arrow-down-left', description: 'Cuenta que recibe los cobros de pedidos en pesos. Los cobros en dólares siguen pendientes en CVR hasta definir su conversión.', slots: cashRuleSlots('IN') },
  { id: 'settings-accounts-out', title: 'Egresos', icon: 'i-lucide-arrow-up-right', description: 'Cuenta de la que salen los gastos y los abonos a proveedores.', slots: cashRuleSlots('OUT') }
]
const allSlots = sections.flatMap(section => section.slots)

const loading = computed(() => !data.value && !loadError.value)
const connected = computed(() => data.value?.cvr === 'connected')
const savedRules = computed(() => new Map(data.value?.rules.map(rule => [cashRuleKey(rule), rule])))
const hasForm = computed(() => Boolean(data.value && (data.value.accounts.length || data.value.rules.length)))
const lastChange = computed(() => data.value?.rules.reduce<CashAccountRulesResponse['rules'][number] | null>(
  (latest, rule) => !latest || rule.updatedAt > latest.updatedAt ? rule : latest, null))

function savedAccountId(slot: CashRuleSlot) {
  return savedRules.value.get(cashRuleKey(slot))?.cvrAccountId ?? NONE
}
function resetDraft() {
  draft.value = Object.fromEntries(allSlots.map(slot => [cashRuleKey(slot), savedAccountId(slot)]))
}
watch(data, resetDraft, { immediate: true })

const changes = computed(() => allSlots.filter(slot => draft.value[cashRuleKey(slot)] !== savedAccountId(slot)))

function isUnavailable(slot: CashRuleSlot) {
  const saved = savedAccountId(slot)
  return connected.value && saved !== NONE && !data.value?.accounts.some(account => account.id === saved && account.currency === slot.currencyCode)
}
function optionsFor(slot: CashRuleSlot) {
  const accounts = data.value?.accounts.filter(account => account.currency === slot.currencyCode) ?? []
  const saved = savedRules.value.get(cashRuleKey(slot))
  return [
    { label: 'Sin cuenta', value: NONE },
    ...accounts.map(account => ({ label: account.name, value: account.id })),
    // La cuenta guardada se sigue mostrando aunque CVR ya no la ofrezca o no responda.
    ...(saved && !accounts.some(account => account.id === saved.cvrAccountId)
      ? [{ label: saved.cvrAccountName, value: saved.cvrAccountId, disabled: true }]
      : [])
  ]
}

async function save() {
  if (saving.value || !changes.value.length) return
  saving.value = true
  saveError.value = ''
  try {
    data.value = await $fetch<CashAccountRulesResponse>('/api/cvr/cash-account-rules', {
      method: 'PUT',
      body: {
        rules: changes.value.map((slot) => {
          const value = draft.value[cashRuleKey(slot)]
          return { ...slot, cvrAccountId: !value || value === NONE ? null : value }
        })
      }
    })
    toast.add({ title: 'Cuentas actualizadas', color: 'success' })
  } catch (error: unknown) {
    saveError.value = apiErrorMessage(error) || 'No fue posible guardar las cuentas.'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="min-w-0 space-y-6">
    <DetailSectionHeading
      title="Cuentas de Tesorería"
      description="Elige a qué cuenta de CVR va cada método de pago. CVR la sugiere en sus pendientes; nada se asigna hasta que una persona lo confirma ahí."
    />
    <RetryAlert
      v-if="loadError"
      title="No se pudieron cargar las cuentas"
      :loading="status === 'pending'"
      @retry="refresh()"
    />
    <ListLoading v-else-if="loading" label="Cargando cuentas" />
    <template v-else-if="data">
      <UAlert
        v-if="data.cvr === 'not_configured'"
        title="La conexión con CVR no está configurada"
        description="Falta configurar la integración en el servidor. Mientras tanto no se pueden elegir cuentas."
        icon="i-lucide-unplug"
        color="warning"
        variant="subtle"
      />
      <RetryAlert
        v-else-if="data.cvr === 'error'"
        title="No se pudieron consultar las cuentas de CVR"
        description="Lo guardado se conserva, pero no se puede cambiar hasta que CVR responda."
        :loading="status === 'pending'"
        @retry="refresh()"
      />
      <UEmpty
        v-else-if="!hasForm"
        title="CVR no tiene cuentas para Carolina Pinturas"
        description="Da de alta en Tesorería de CVR una cuenta activa de Carolina Pinturas o compartida."
        icon="i-lucide-landmark"
        variant="naked"
      />

      <template v-if="hasForm">
        <DetailCard
          v-for="section in sections"
          :key="section.id"
          :title="section.title"
          :description="section.description"
          :icon="section.icon"
        >
          <div role="group" :aria-label="section.title" class="grid gap-4 sm:grid-cols-2">
            <UFormField
              v-for="slot in section.slots"
              :key="cashRuleKey(slot)"
              :label="`${cashRuleMethodLabel(slot.paymentMethod)} · ${slot.currencyCode}`"
              :error="isUnavailable(slot) && draft[cashRuleKey(slot)] === savedAccountId(slot) ? 'Esta cuenta ya no está disponible en CVR. Elige otra.' : undefined"
            >
              <USelect
                v-model="draft[cashRuleKey(slot)]"
                :items="optionsFor(slot)"
                :disabled="!connected || saving"
                class="w-full"
              />
            </UFormField>
          </div>
        </DetailCard>

        <UAlert
          v-if="saveError"
          :title="saveError"
          color="error"
          role="alert"
        />
        <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p class="text-sm text-muted">
            <template v-if="changes.length">
              {{ changes.length === 1 ? '1 cambio sin guardar' : `${changes.length} cambios sin guardar` }}
            </template>
            <template v-else-if="lastChange">
              Regla vigente más reciente: {{ lastChange.updatedByName }} · {{ formatDateTime(lastChange.updatedAt) }}
            </template>
          </p>
          <div class="flex flex-col gap-2 sm:flex-row">
            <AppButton
              v-if="changes.length"
              label="Descartar"
              intent="secondary"
              :disabled="saving"
              class="justify-center"
              @click="saveError = ''; resetDraft()"
            />
            <AppButton
              label="Guardar cuentas"
              icon="i-lucide-save"
              :loading="saving"
              :disabled="!connected || !changes.length || saving"
              class="justify-center"
              @click="save()"
            />
          </div>
        </div>
      </template>
    </template>
  </div>
</template>

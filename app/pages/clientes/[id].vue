<script setup lang="ts">
import { customerCatalogTabs } from '~/utils/customerCatalog'
import { tableReturnPath, tableReturnQuery, tableTabBreadcrumb } from '~/utils/tableQuery'
import type { SiigoCustomer, SiigoCustomerMutationInput } from '~/types/siigo'
import { SAT_FISCAL_REGIMES } from '~/utils/satFiscalRegimes'
import { siigoCustomerPhone, siigoCustomerAddress } from '~/utils/siigoCustomer'
import { missingSiigoCustomerFields, siigoCustomerMutationInput } from '~/utils/siigoCustomerMutation'
import { canManageOrderLogistics } from '~/utils/roleAccess'
import {
  basicCustomerName,
  CUSTOMER_TYPOLOGY_COLORS,
  CUSTOMER_TYPOLOGY_LABELS,
  canChangeCustomerRoles,
  customerManagedInSiigo,
  customerTypology,
  missingInvoiceFiscalFields
} from '~/utils/customerTypology'

const route = useRoute()
const toast = useToast()
const { user, canWrite } = useAuth()
const isSupplierContext = route.path.startsWith('/proveedores')
const entityLabel = isSupplierContext ? 'Proveedor' : 'Cliente'
const entityLabelLower = entityLabel.toLowerCase()
const entitiesLabelLower = isSupplierContext ? 'proveedores' : 'clientes'
const collectionPath = '/clientes'
const backPath = computed(() => tableReturnPath(
  route.query.returnTo,
  isSupplierContext ? '/clientes?view=proveedores' : collectionPath,
  ['/clientes', '/proveedores']
))
const customerBreadcrumbTab = computed(() => tableTabBreadcrumb(
  customerCatalogTabs, tableReturnQuery(backPath.value).get('view'), 'all'
))
const catalogKey = isSupplierContext
  ? 'customers-catalog-request-supplier'
  : 'customers-catalog-request-customer'
const customerId = computed(() => String(route.params.id))
const { data: customer, status, error, refresh } = useLazyFetch<SiigoCustomer>(
  () => `/api/siigo/customers/${encodeURIComponent(customerId.value)}`,
  { lazy: true, server: false, key: () => `siigo-customer-${customerId.value}` }
)

// Tipología por los roles del registro, no por la ruta: un solo-proveedor es `null` (conserva
// todos sus datos fiscales); un cliente + proveedor sin factura abre el formulario básico
// también desde /proveedores, porque el servidor rechaza su PUT si se activa la factura.
const typology = computed(() => customer.value ? customerTypology(customer.value) : null)
const isBasicCustomer = computed(() => typology.value === 'basic')
// Con factura (interno o regular·factura): se administra solo en Siigo. Se decide por los
// roles del registro y no por la ruta: un cliente + proveedor con factura también se
// bloquea al verlo desde /proveedores, porque el servidor rechaza su PUT.
const managedInSiigo = computed(() => Boolean(customer.value) && customerManagedInSiigo(customer.value!))
const fullName = computed(() =>
  (isBasicCustomer.value ? basicCustomerName(customer.value?.name) : customer.value?.name?.filter(Boolean).join(' '))
  || entityLabel)
const alias = computed(() => customer.value?.commercial_name?.trim() || '—')
const isExpectedType = computed(() =>
  isSupplierContext
    ? customer.value?.internal?.roles?.supplier === true
    : customer.value?.internal?.roles?.customer === true
)
const canManageRoles = computed(() => user.value ? canManageOrderLogistics(user.value.role) : false)
// Misma regla que el servidor: en un registro que factura solo un admin cambia los roles.
const canEditRoles = computed(() =>
  canManageRoles.value && canChangeCustomerRoles(customer.value?.internal, user.value?.role))
const rolesLockedMessage = computed(() =>
  canManageRoles.value && !canEditRoles.value
    ? 'Solo un administrador puede cambiar los roles de un registro que factura.'
    : '')
const contact = computed(() => customer.value?.contacts?.[0])
const email = computed(() => contact.value?.email || '—')
const phone = computed(() => siigoCustomerPhone(customer.value) || '—')
const address = computed(() => siigoCustomerAddress(customer.value) || '—')
const personTypeLabel = computed(() => {
  const personType = customer.value?.person_type?.trim()
  if (!personType) return '—'

  return {
    physical: 'Persona física',
    moral: 'Persona moral',
    foreign: 'Extranjero'
  }[personType.toLowerCase()] || personType
})
const fiscalRegimeLabel = computed(() => {
  const fiscalRegime = customer.value?.fiscal_regime?.trim()
  if (!fiscalRegime) return '—'

  return SAT_FISCAL_REGIMES.find(regime => regime.value === fiscalRegime)?.label || fiscalRegime
})
const customerSince = computed(() => {
  const created = customer.value?.metadata?.created
  return created ? formatMexicoDate(created) : '—'
})
const message = computed(() =>
  apiErrorMessage(error.value) || `No fue posible cargar el ${entityLabelLower}.`
)
const editing = shallowRef(false)
const saving = shallowRef(false)
const submitError = shallowRef('')
const editNotice = shallowRef('')
const activeOverride = shallowRef<boolean | undefined>(undefined)
const archiveOpen = shallowRef(false)
const rolesSaving = shallowRef(false)
const invoiceSaving = shallowRef(false)
// Al cambiar, los controles descartan un interruptor ya movido sin remontarse (el foco se conserva).
const invoiceResetSignal = shallowRef(0)
const rolesResetSignal = shallowRef(0)
const editBasic = computed(() => isBasicCustomer.value)

function startEditing(options: { active?: boolean, notice?: string } = {}) {
  activeOverride.value = options.active
  editNotice.value = options.notice || ''
  submitError.value = ''
  editing.value = true
}

function cancelEditing() {
  editing.value = false
  activeOverride.value = undefined
  editNotice.value = ''
  submitError.value = ''
}

async function saveCustomer(
  input: SiigoCustomerMutationInput,
  successTitle = `${entityLabel} actualizado`
) {
  if (saving.value) return
  saving.value = true
  submitError.value = ''

  try {
    const updated = await $fetch<SiigoCustomer>(
      `/api/siigo/customers/${encodeURIComponent(customerId.value)}`,
      { method: 'PUT', body: input }
    )
    customer.value = updated
    cancelEditing()
    archiveOpen.value = false
    await Promise.all([
      refreshNuxtData(catalogKey),
      refreshNuxtData('customers-catalog-request')
    ])
    toast.add({
      title: successTitle,
      description: 'Los datos vigentes quedaron guardados en Siigo.',
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
  } catch (fetchError: unknown) {
    const response = fetchError as {
      statusCode?: number
      data?: { statusMessage?: string, data?: { code?: string } }
      message?: string
    }
    submitError.value = response.data?.statusMessage || response.message || 'Intenta nuevamente.'
    toast.add({
      title: `No se pudo actualizar el ${entityLabelLower}`,
      description: submitError.value,
      color: 'error',
      icon: 'i-lucide-circle-alert'
    })

    // El cliente pasó a gestionarse en Siigo (o aún no está sincronizado) mientras
    // se editaba: se cierra el formulario y se recarga para mostrar el aviso y los
    // botones correctos, en vez de dejar al usuario atascado en un guardado imposible.
    const code = response.data?.data?.code
    if (response.statusCode === 409 && (code === 'siigo_managed' || code === 'not_synced')) {
      cancelEditing()
      archiveOpen.value = false
      await refresh()
    }
  } finally {
    saving.value = false
  }
}

async function setCustomerActive(active: boolean) {
  if (!customer.value) return
  const input = siigoCustomerMutationInput(customer.value, { active })
  const missing = missingSiigoCustomerFields(input)

  if (missing.length) {
    archiveOpen.value = false
    startEditing({
      active,
      notice: `Para ${active ? 'activar' : 'archivar'} este ${entityLabelLower}, completa: ${missing.join(', ')}.`
    })
    return
  }

  await saveCustomer(input, active ? `${entityLabel} activado` : `${entityLabel} archivado`)
}

async function saveRoles(roles: { customer: boolean, supplier: boolean }) {
  if (!customer.value || rolesSaving.value) return
  rolesSaving.value = true

  try {
    const internal = await $fetch<NonNullable<SiigoCustomer['internal']>>(
      `/api/siigo/customers/${encodeURIComponent(customerId.value)}/roles`,
      { method: 'PATCH', body: roles }
    )
    customer.value = { ...customer.value, internal }
    await Promise.all([
      refreshNuxtData('customers-catalog-request-customer'),
      refreshNuxtData('customers-catalog-request-supplier'),
      refreshNuxtData('customers-catalog-request')
    ])
    toast.add({
      title: 'Roles actualizados',
      description: 'La clasificación local se aplicó a Clientes y Proveedores.',
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
  } catch (fetchError: unknown) {
    const response = fetchError as {
      statusCode?: number
      data?: { statusMessage?: string, data?: { code?: string } }
      message?: string
    }
    toast.add({
      title: 'No se pudieron actualizar los roles',
      description: response.data?.statusMessage || response.message || 'Intenta nuevamente.',
      color: 'error',
      icon: 'i-lucide-circle-alert'
    })

    // El registro pasó a facturar (o cambió el rol del usuario): se recarga para mostrar
    // el estado real y se restablecen los interruptores.
    if (response.statusCode === 403 && response.data?.data?.code === 'siigo_managed') {
      rolesResetSignal.value += 1
      await refresh()
    }
  } finally {
    rolesSaving.value = false
  }
}

async function saveInvoiceRequirement(requiresInvoice: boolean) {
  if (!customer.value?.internal || invoiceSaving.value) return

  if (requiresInvoice && isBasicCustomer.value) {
    const missing = missingInvoiceFiscalFields(customer.value)
    if (missing.length) {
      // Los datos fiscales se capturan solo en Siigo; aquí solo se avisa. Se restablece el
      // control para que el interruptor vuelva al estado real (sin factura).
      invoiceResetSignal.value += 1
      toast.add({
        title: 'Faltan datos fiscales',
        description: `Completa en Siigo: ${missing.join(', ')}, pulsa Actualizar y vuelve a activarlo.`,
        color: 'warning',
        icon: 'i-lucide-triangle-alert'
      })
      return
    }
  }

  invoiceSaving.value = true

  try {
    const internal = await $fetch<NonNullable<SiigoCustomer['internal']>>(
      `/api/siigo/customers/${encodeURIComponent(customerId.value)}/invoice-requirement`,
      { method: 'PATCH', body: { requiresInvoice } }
    )
    customer.value = { ...customer.value, internal }
    await Promise.all([
      refreshNuxtData(catalogKey),
      refreshNuxtData('customers-catalog-request')
    ])
    toast.add({
      title: 'Facturación predeterminada actualizada',
      description: 'La preferencia se aplicará a los próximos pedidos de este cliente.',
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
  } catch (fetchError: unknown) {
    const response = fetchError as {
      statusCode?: number
      data?: { statusMessage?: string, data?: { code?: string } }
      message?: string
    }
    toast.add({
      title: 'No se pudo actualizar la facturación',
      description: response.data?.statusMessage || response.message || 'Intenta nuevamente.',
      color: 'error',
      icon: 'i-lucide-circle-alert'
    })

    // El servidor dice que este cliente se administra en Siigo: se recarga para
    // mostrar el estado real y se restablece el interruptor.
    if (response.statusCode === 403 && response.data?.data?.code === 'siigo_managed') {
      invoiceResetSignal.value += 1
      await refresh()
    }
  } finally {
    invoiceSaving.value = false
  }
}

useSeoMeta({ title: () => fullName.value })
</script>

<template>
  <UDashboardPanel id="customer-detail">
    <template #header>
      <DashboardNavbar :title="`Detalle del ${entityLabelLower}`" :actions-menu="false">
        <template #leading>
          <UButton
            :to="backPath"
            icon="i-lucide-arrow-left"
            color="neutral"
            variant="ghost"
            aria-label="Volver a clientes y proveedores"
          />
        </template>
        <template #right>
          <UButton
            v-if="!editing"
            label="Actualizar"
            icon="i-lucide-refresh-cw"
            color="neutral"
            variant="outline"
            aria-label="Actualizar"
            :ui="{ label: 'hidden sm:inline' }"
            :loading="['idle', 'pending'].includes(status)"
            @click="() => refresh()"
          />
        </template>
      </DashboardNavbar>
      <DetailBreadcrumbs
        v-if="!isSupplierContext"
        :items="[
          { label: 'Clientes y proveedores', icon: 'i-lucide-users', to: '/clientes' },
          { ...customerBreadcrumbTab, to: backPath },
          { label: fullName }
        ]"
      />
    </template>

    <template #body>
      <UAlert
        v-if="error"
        color="warning"
        variant="subtle"
        :title="`${entityLabel} no disponible`"
        :description="message"
        icon="i-lucide-plug-zap"
      />

      <template v-else-if="customer">
        <UAlert
          v-if="!isExpectedType"
          color="warning"
          variant="subtle"
          :title="`El registro no tiene el rol ${entityLabel}`"
          description="La clasificación local cambió. Vuelve al catálogo correspondiente o actualiza sus roles."
          icon="i-lucide-triangle-alert"
        />

        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 class="text-xl font-semibold text-primary">
              {{ fullName }}
            </h1>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <UBadge
              v-if="typology"
              :color="CUSTOMER_TYPOLOGY_COLORS[typology]"
              variant="subtle"
              size="lg"
            >
              {{ CUSTOMER_TYPOLOGY_LABELS[typology] }}
            </UBadge>
            <UBadge :color="customer.active === false ? 'neutral' : 'success'" variant="subtle" size="lg">
              {{ customer.active === false ? 'Inactivo' : 'Activo' }}
            </UBadge>
          </div>
        </div>

        <UAlert
          v-if="managedInSiigo"
          color="info"
          variant="subtle"
          title="Cliente administrado en Siigo"
          description="Este cliente factura: se administra en Siigo. Edítalo, actívalo o archívalo allí y pulsa Actualizar aquí."
          icon="i-lucide-info"
          role="status"
        />

        <CustomersCustomerEditForm
          v-if="editing"
          :customer="customer"
          :saving="saving"
          :error-message="submitError"
          :active-override="activeOverride"
          :notice="editNotice"
          :basic-mode="editBasic"
          :entity-label="entityLabelLower"
          @submit="saveCustomer"
          @cancel="cancelEditing"
        />

        <div v-else class="grid gap-4 lg:grid-cols-2">
          <UCard>
            <template #header>
              <h2 class="font-semibold text-highlighted">
                Información general
              </h2>
            </template>
            <dl class="grid gap-4 sm:grid-cols-2">
              <div>
                <dt class="text-sm text-muted">
                  Alias
                </dt>
                <dd class="mt-1 font-medium">
                  {{ alias }}
                </dd>
              </div>
              <template v-if="isBasicCustomer">
                <div>
                  <dt class="text-sm text-muted">
                    Teléfono
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ phone }}
                  </dd>
                </div>
                <div class="sm:col-span-2">
                  <dt class="text-sm text-muted">
                    Domicilio
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ address }}
                  </dd>
                </div>
                <div class="sm:col-span-2">
                  <dt class="text-sm text-muted">
                    Datos fiscales
                  </dt>
                  <dd class="mt-1 font-medium text-muted">
                    Sin datos de facturación
                  </dd>
                </div>
              </template>
              <template v-else>
                <div>
                  <dt class="text-sm text-muted">
                    RFC
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ customer.rfc_id || '—' }}
                  </dd>
                </div>
                <div>
                  <dt class="text-sm text-muted">
                    Tipo de cliente
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ personTypeLabel }}
                  </dd>
                </div>
                <div>
                  <dt class="text-sm text-muted">
                    Régimen fiscal
                  </dt>
                  <dd class="mt-1 font-medium">
                    {{ fiscalRegimeLabel }}
                  </dd>
                </div>
              </template>
              <div>
                <dt class="text-sm text-muted">
                  {{ entityLabel }} desde
                </dt>
                <dd class="mt-1 font-medium">
                  {{ customerSince }}
                </dd>
              </div>
              <div>
                <dt class="text-sm text-muted">
                  Facturación predeterminada
                </dt>
                <dd class="mt-1">
                  <CustomersCustomerInvoiceRequirement
                    v-if="customer.internal"
                    :reset-signal="invoiceResetSignal"
                    :managed-in-siigo="managedInSiigo"
                    :requires-invoice="customer.internal.requires_invoice ?? false"
                    :saving="invoiceSaving"
                    @save="saveInvoiceRequirement"
                  />
                  <span v-else class="font-medium">—</span>
                </dd>
              </div>
            </dl>
          </UCard>

          <UCard v-if="!isBasicCustomer">
            <template #header>
              <h2 class="font-semibold text-highlighted">
                Contacto
              </h2>
            </template>
            <dl class="grid gap-4">
              <div>
                <dt class="text-sm text-muted">
                  Correo
                </dt>
                <dd class="mt-1 break-all font-medium">
                  {{ email }}
                </dd>
              </div>
              <div>
                <dt class="text-sm text-muted">
                  Teléfono
                </dt>
                <dd class="mt-1 font-medium">
                  {{ phone }}
                </dd>
              </div>
              <div>
                <dt class="text-sm text-muted">
                  Dirección
                </dt>
                <dd class="mt-1 font-medium">
                  {{ address }}
                </dd>
              </div>
            </dl>
          </UCard>

          <CustomersCustomerRolesCard
            v-if="customer.internal"
            :customer="customer.internal.roles?.customer === true"
            :supplier="customer.internal.roles?.supplier === true"
            :editable="canEditRoles"
            :locked-message="rolesLockedMessage"
            :reset-signal="rolesResetSignal"
            :saving="rolesSaving"
            @save="saveRoles"
          />
        </div>

        <CustomersCustomerOrdersTable
          v-if="!editing"
          :customer-id="customer.id"
        />

        <div v-if="canWrite && !editing && !managedInSiigo" class="flex flex-wrap gap-2 border-t border-default pt-4">
          <UButton :label="`Editar ${entityLabelLower}`" icon="i-lucide-pencil" @click="startEditing()" />
          <UButton
            :label="customer.active === false ? `Activar ${entityLabelLower}` : `Desactivar ${entityLabelLower}`"
            icon="i-lucide-power"
            color="neutral"
            variant="outline"
            :loading="saving"
            @click="setCustomerActive(customer.active === false)"
          />
          <UButton
            v-if="customer.active !== false"
            :label="`Archivar ${entityLabelLower}`"
            icon="i-lucide-archive"
            color="error"
            variant="outline"
            :disabled="saving"
            @click="archiveOpen = true"
          />
        </div>

        <UModal
          v-model:open="archiveOpen"
          :title="`Archivar ${entityLabelLower}`"
          :description="`Siigo México no permite eliminar ${entitiesLabelLower}; se desactivará este registro en ambos sistemas.`"
          :dismissible="!saving"
          :close="saving ? false : undefined"
          :ui="{ footer: 'justify-end' }"
        >
          <template #body>
            <UAlert
              color="warning"
              variant="subtle"
              :title="`El ${entityLabelLower} dejará de estar activo`"
              description="Se conservarán su historial y sus datos para pedidos y facturación existentes."
              icon="i-lucide-triangle-alert"
            />
          </template>
          <template #footer>
            <UButton
              label="Conservar activo"
              color="neutral"
              variant="outline"
              :disabled="saving"
              @click="archiveOpen = false"
            />
            <UButton
              :label="`Archivar ${entityLabelLower}`"
              color="error"
              icon="i-lucide-archive"
              :loading="saving"
              @click="setCustomerActive(false)"
            />
          </template>
        </UModal>
      </template>

      <div
        v-else-if="['idle', 'pending'].includes(status)"
        class="flex flex-col gap-6"
        role="status"
        aria-busy="true"
      >
        <div class="flex flex-col gap-2">
          <USkeleton class="h-4 w-24" />
          <USkeleton class="h-7 w-64" />
          <USkeleton class="h-4 w-40" />
        </div>
        <USkeleton class="h-48 w-full rounded-lg" />
        <USkeleton class="h-32 w-full rounded-lg" />
        <span class="sr-only">Cargando cliente…</span>
      </div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
import type { FormSubmitEvent } from '@nuxt/ui'
import { normalizePhone } from '@rafamedtech/nuxt-shared/utils'
import * as z from 'zod'
import type { SiigoCustomer, SiigoCustomerMutationInput } from '~/types/siigo'
import { SAT_FISCAL_REGIMES } from '~/utils/satFiscalRegimes'
import { siigoCustomerMutationInput } from '~/utils/siigoCustomerMutation'
import {
  basicCustomerName,
  splitPhysicalName
} from '~/utils/customerTypology'
import { canClearInvoiceRequirement } from '~/utils/roleAccess'
import { normalizeSiigoMexicoCityCode, siigoMexicoCityOptions } from '~/utils/siigoMexicoCities'
import { SIIGO_MEXICO_COUNTRY_CODE } from '~/utils/siigoMexicoCountry'
import { SIIGO_UPDATE_STREET_MAX_LENGTH, siigoStreetShortening } from '~/utils/siigoStreet'
import { normalizeSiigoMexicoStateCode, SIIGO_MEXICO_STATES } from '~/utils/siigoMexicoStates'

const props = withDefaults(defineProps<{
  customer: SiigoCustomer
  saving?: boolean
  errorMessage?: string
  activeOverride?: boolean
  notice?: string
  /** Cliente sin factura: solo nombre, alias, teléfono y domicilio (texto libre). */
  basicMode?: boolean
  /** Rótulo en minúsculas para los avisos: «cliente» o «proveedor». */
  entityLabel?: string
}>(), {
  saving: false,
  errorMessage: '',
  activeOverride: undefined,
  notice: '',
  basicMode: false,
  entityLabel: 'cliente'
})

const emit = defineEmits<{
  submit: [input: SiigoCustomerMutationInput]
  cancel: []
}>()

const RFC_MORAL_PATTERN = /^[A-ZÑ&]{3}\d{6}[A-ZÑ0-9]{3}$/
const RFC_PHYSICAL_PATTERN = /^[A-ZÑ&]{4}\d{6}[A-ZÑ0-9]{3}$/
const optionalInteger = z.string().trim().refine(
  value => value === '' || /^\d+$/.test(value),
  'Usa un número entero.'
)

const basicSchema = z.object({
  nombre: z.string().trim().min(1, 'Escribe el nombre.').max(200),
  commercialName: z.string().trim().max(100),
  active: z.boolean(),
  phone: z.string().trim().refine(value => value === '' || /^\d{7,10}$/.test(value), 'Usa un teléfono de 7 a 10 dígitos.'),
  domicilio: z.string().trim().min(1, 'Escribe el domicilio.').max(256)
})

const schema = z.object({
  nombre: z.string(),
  domicilio: z.string(),
  personType: z.enum(['Physical', 'Moral', 'Foreign']),
  nombres: z.string().trim().max(100),
  apellidos: z.string().trim().max(100),
  razonSocial: z.string().trim().max(100),
  rfcId: z.string().trim().min(1, 'Escribe el RFC.').max(13),
  commercialName: z.string().trim().max(100),
  branchOffice: optionalInteger.refine(value => value === '' || Number(value) <= 999, 'La sucursal debe estar entre 0 y 999.'),
  fiscalRegime: z.string().trim().refine(value => value === '' || /^\d{3}$/.test(value), 'Usa un código SAT de 3 dígitos.'),
  active: z.boolean(),
  email: z.string().trim().max(100).refine(value => value === '' || z.email().safeParse(value).success, 'Escribe un correo válido.'),
  phone: z.string().trim().refine(value => value === '' || /^\d{10}$/.test(value), 'Usa un número telefónico de 10 dígitos.'),
  comments: z.string().trim().max(4000),
  sellerId: optionalInteger,
  collectorId: optionalInteger,
  street: z.string().trim().min(1, 'Escribe la calle.').max(256),
  exteriorNumber: z.string().trim().max(20),
  interiorNumber: z.string().trim().max(20),
  colony: z.string().trim(),
  locality: z.string().trim().max(20),
  postalCode: z.string().trim().refine(value => value === '' || /^\d{5}$/.test(value), 'Usa un código postal de 5 dígitos.'),
  countryCode: z.string().trim().min(1, 'Indica el código de país.').max(5),
  stateCode: z.string().refine(
    value => SIIGO_MEXICO_STATES.some(state => state.value === value),
    'Selecciona un estado.'
  ),
  cityCode: z.string(),
  internalCode: z.string().trim().max(64),
  internalNotes: z.string().trim().max(4000),
  internalTags: z.string().trim().max(1000),
  internalRequiresInvoice: z.boolean()
}).superRefine((data, ctx) => {
  const rfc = data.rfcId.toUpperCase()
  if (data.personType === 'Physical') {
    if (!data.nombres) ctx.addIssue({ code: 'custom', path: ['nombres'], message: 'Escribe los nombres.' })
    if (!data.apellidos) ctx.addIssue({ code: 'custom', path: ['apellidos'], message: 'Escribe los apellidos.' })
    if (!RFC_PHYSICAL_PATTERN.test(rfc)) {
      ctx.addIssue({ code: 'custom', path: ['rfcId'], message: 'El RFC de persona física debe tener 13 caracteres.' })
    }
  } else {
    if (!data.razonSocial) ctx.addIssue({ code: 'custom', path: ['razonSocial'], message: 'Escribe la razón social.' })
    if (data.personType === 'Moral' && !RFC_MORAL_PATTERN.test(rfc)) {
      ctx.addIssue({ code: 'custom', path: ['rfcId'], message: 'El RFC de persona moral debe tener 12 caracteres.' })
    }
  }

  if (!normalizeSiigoMexicoCityCode(data.stateCode, data.cityCode)) {
    ctx.addIssue({ code: 'custom', path: ['cityCode'], message: 'Selecciona una ciudad del estado.' })
  }

  const tags = data.internalTags.split(',').map(tag => tag.trim()).filter(Boolean)
  if (tags.length > 20) ctx.addIssue({ code: 'custom', path: ['internalTags'], message: 'Usa máximo 20 etiquetas.' })
  if (tags.some(tag => tag.length > 40)) ctx.addIssue({ code: 'custom', path: ['internalTags'], message: 'Cada etiqueta admite máximo 40 caracteres.' })
})

type Schema = z.output<typeof schema>

const state = reactive<Schema>({
  nombre: '',
  domicilio: '',
  personType: 'Physical',
  nombres: '',
  apellidos: '',
  razonSocial: '',
  rfcId: '',
  commercialName: '',
  branchOffice: '',
  fiscalRegime: '',
  active: true,
  email: '',
  phone: '',
  comments: '',
  sellerId: '',
  collectorId: '',
  street: '',
  exteriorNumber: '',
  interiorNumber: '',
  colony: '',
  locality: '',
  postalCode: '',
  countryCode: SIIGO_MEXICO_COUNTRY_CODE,
  stateCode: '',
  cityCode: '',
  internalCode: '',
  internalNotes: '',
  internalTags: '',
  internalRequiresInvoice: false
})
const initialState = shallowRef('')
const initialDomicilio = shallowRef('')
const initialNombre = shallowRef('')
const initialStreet = shallowRef('')
const initialRequiresInvoice = shallowRef(false)
const { user } = useAuth()
const activeSchema = computed(() => props.basicMode ? basicSchema : schema)

const personTypeOptions = [
  { label: 'Persona física', value: 'Physical' },
  { label: 'Persona moral', value: 'Moral' },
  { label: 'Extranjero', value: 'Foreign' }
]
const isPhysical = computed(() => state.personType === 'Physical')
const hasChanges = computed(() => JSON.stringify(state) !== initialState.value)
// Siigo Nube guarda solo 20 caracteres de la calle (sonda real del 2026-12-20): lo
// que se escriba de más se abrevia al guardar y no se puede recuperar después.
// Solo aplica a lo que el usuario cambió; la calle vigente de Siigo ya cabe.
const domicilioShortening = computed(() => {
  const typed = state.domicilio.trim()
  return typed === initialDomicilio.value ? null : siigoStreetShortening(typed)
})

// Mismo bloqueo que `CustomerInvoiceRequirement`: dejar de requerir factura lo hace solo un
// admin (el servidor responde 403), así que el interruptor no se ofrece a otros roles.
const invoiceRequirementLocked = computed(() =>
  initialRequiresInvoice.value && !canClearInvoiceRequirement(user.value?.role))
// Igual que el domicilio del modo básico: solo avisa si la calle cambió.
const streetShortening = computed(() => {
  const typed = state.street.trim()
  return typed === initialStreet.value ? null : siigoStreetShortening(typed)
})

// Los avisos van en la prop `help`, no solo en el slot #help: Nuxt UI solo enlaza el
// campo con `aria-describedby` cuando la prop está definida (el slot solo pinta el
// marcado de prueba), y así la asociación queda a cargo del propio Nuxt UI.
const streetLimitWarning = computed(() => {
  const shortening = streetShortening.value
  if (!shortening) return undefined
  return `Siigo Nube solo guarda ${SIIGO_UPDATE_STREET_MAX_LENGTH} caracteres de la calle: se guardará «${shortening.saved}».`
})
const domicilioLimitWarning = computed(() => {
  const shortening = domicilioShortening.value
  if (!shortening) return undefined
  return `Siigo Nube solo guarda ${SIIGO_UPDATE_STREET_MAX_LENGTH} caracteres del domicilio: se guardará «${shortening.saved}».`
})

// Nota del interruptor bloqueado: al ir en la prop `help`, `aria-describedby` la
// incluye y Nuxt UI la compone con cualquier hint/help que se añada después.
const invoiceNote = computed(() =>
  invoiceRequirementLocked.value
    ? 'Solo un administrador puede dejar de requerir factura.'
    : undefined)

watch(() => [props.customer, props.activeOverride] as const, () => {
  const input = siigoCustomerMutationInput(props.customer, { active: props.activeOverride })
  const stateCode = normalizeSiigoMexicoStateCode(input.address.city.stateCode)
  const domicilio = [
    [input.address.street, input.address.exteriorNumber, input.address.interiorNumber].filter(Boolean).join(' '),
    input.address.colony
  ].filter(Boolean).join(', ')
  initialDomicilio.value = domicilio
  initialNombre.value = basicCustomerName(input.name)
  initialStreet.value = input.address.street.trim()
  initialRequiresInvoice.value = input.internal?.requiresInvoice ?? false
  Object.assign(state, {
    nombre: basicCustomerName(input.name),
    domicilio,
    personType: input.personType,
    nombres: input.personType === 'Physical' ? input.name[0] || '' : '',
    apellidos: input.personType === 'Physical' ? input.name[1] || '' : '',
    razonSocial: input.personType === 'Physical' ? '' : input.name.join(' '),
    rfcId: input.rfcId,
    commercialName: input.commercialName || '',
    branchOffice: input.branchOffice == null ? '' : String(input.branchOffice),
    fiscalRegime: input.fiscalRegime || '',
    active: input.active ?? true,
    email: input.email || '',
    phone: normalizePhone(input.phone),
    comments: input.comments || '',
    sellerId: input.sellerId == null ? '' : String(input.sellerId),
    collectorId: input.collectorId == null ? '' : String(input.collectorId),
    street: input.address.street,
    exteriorNumber: input.address.exteriorNumber || '',
    interiorNumber: input.address.interiorNumber || '',
    colony: input.address.colony || '',
    locality: input.address.locality || '',
    postalCode: input.address.postalCode || '',
    countryCode: SIIGO_MEXICO_COUNTRY_CODE,
    stateCode,
    cityCode: normalizeSiigoMexicoCityCode(stateCode, input.address.city.cityCode),
    internalCode: input.internal?.code || '',
    internalNotes: input.internal?.notes || '',
    internalTags: input.internal?.tags.join(', ') || '',
    internalRequiresInvoice: input.internal?.requiresInvoice ?? false
  })
  initialState.value = JSON.stringify(state)
}, { immediate: true })

function optional(value: string) {
  return value.trim() || undefined
}

function optionalNumber(value: string) {
  return value === '' ? undefined : Number(value)
}

function onBasicSubmit() {
  if (!hasChanges.value) return

  // Se parte del registro vigente: los datos fiscales y de ciudad no se tocan.
  const current = siigoCustomerMutationInput(props.customer, { active: props.activeOverride })
  const nombre = state.nombre.toLocaleUpperCase('es-MX').trim()
  const domicilioChanged = state.domicilio.trim() !== initialDomicilio.value
  // El reparto nombres/apellidos de `splitPhysicalName` es heurístico: solo se recompone si el
  // usuario tocó el nombre, para no alterar el nombre fiscal vigente al editar alias o teléfono.
  const nombreChanged = state.nombre.trim() !== initialNombre.value

  emit('submit', {
    ...current,
    name: !nombreChanged
      ? current.name
      : current.personType === 'Physical' ? splitPhysicalName(nombre) : [nombre],
    commercialName: optional(state.commercialName),
    active: state.active,
    phone: optional(state.phone),
    // El domicilio es texto libre, pero el resto de la dirección fiscal vigente
    // (colonia, números, CP, ciudad) se conserva tal cual para no perderla en Siigo.
    address: domicilioChanged
      ? { ...current.address, street: state.domicilio.trim() }
      : current.address
  })
}

function onSubmit(event: FormSubmitEvent<Schema>) {
  if (!hasChanges.value) return

  const data = event.data
  emit('submit', {
    personType: data.personType,
    name: data.personType === 'Physical'
      ? [data.nombres.toUpperCase(), data.apellidos.toUpperCase()]
      : [data.razonSocial.toUpperCase()],
    rfcId: data.rfcId.toUpperCase(),
    commercialName: optional(data.commercialName),
    branchOffice: optionalNumber(data.branchOffice),
    fiscalRegime: optional(data.fiscalRegime),
    active: data.active,
    email: optional(data.email),
    phone: optional(data.phone),
    comments: optional(data.comments),
    sellerId: optionalNumber(data.sellerId),
    collectorId: optionalNumber(data.collectorId),
    internal: {
      code: optional(data.internalCode),
      notes: optional(data.internalNotes),
      tags: [...new Set(data.internalTags.split(',').map(tag => tag.trim()).filter(Boolean))],
      requiresInvoice: data.internalRequiresInvoice
    },
    address: {
      street: data.street,
      exteriorNumber: optional(data.exteriorNumber),
      interiorNumber: optional(data.interiorNumber),
      colony: optional(data.colony),
      locality: optional(data.locality),
      postalCode: optional(data.postalCode),
      city: {
        countryCode: data.countryCode,
        stateCode: data.stateCode,
        cityCode: data.cityCode
      }
    }
  })
}
</script>

<template>
  <UForm
    :schema="activeSchema"
    :state="state"
    class="space-y-6"
    @submit="basicMode ? onBasicSubmit() : onSubmit($event)"
  >
    <UAlert
      v-if="notice"
      color="warning"
      variant="subtle"
      title="Completa los datos requeridos"
      :description="notice"
      icon="i-lucide-triangle-alert"
    />
    <UAlert
      v-if="errorMessage"
      color="error"
      variant="subtle"
      :title="`No se pudo guardar el ${entityLabel}`"
      :description="errorMessage"
      icon="i-lucide-circle-alert"
    />

    <UCard v-if="basicMode">
      <template #header>
        <h2 class="font-semibold text-highlighted">
          Información general
        </h2>
      </template>
      <div class="grid gap-4 sm:grid-cols-2">
        <UFormField
          label="Nombre"
          name="nombre"
          required
          class="sm:col-span-2"
        >
          <UInput
            v-model="state.nombre"
            class="w-full uppercase"
            maxlength="200"
            :disabled="saving"
          />
        </UFormField>
        <UFormField label="Alias" name="commercialName" hint="Opcional, nombre comercial">
          <UInput
            v-model="state.commercialName"
            class="w-full"
            maxlength="100"
            :disabled="saving"
          />
        </UFormField>
        <UFormField label="Teléfono" name="phone">
          <AppPhoneInput
            v-model="state.phone"
            format="digits"
            placeholder="6641234567"
            :disabled="saving"
          />
        </UFormField>
        <UFormField
          label="Domicilio"
          name="domicilio"
          required
          hint="Texto libre: calle, número y colonia"
          class="sm:col-span-2"
          :help="domicilioLimitWarning"
        >
          <template v-if="domicilioLimitWarning" #help>
            <span class="text-warning" data-testid="street-limit-warning" role="status">
              {{ domicilioLimitWarning }}
            </span>
          </template>
          <UTextarea
            v-model="state.domicilio"
            class="w-full"
            maxlength="256"
            autoresize
            :disabled="saving"
          />
        </UFormField>
        <UFormField name="active" class="sm:col-span-2">
          <USwitch v-model="state.active" label="Cliente activo" :disabled="saving" />
        </UFormField>
      </div>
    </UCard>

    <UCard v-if="!basicMode">
      <template #header>
        <h2 class="font-semibold text-highlighted">
          Información fiscal y de contacto
        </h2>
      </template>
      <div class="grid gap-4 sm:grid-cols-2">
        <div class="flex flex-col gap-4 sm:col-span-2 sm:flex-row sm:items-start sm:justify-between">
          <UFormField
            label="Tipo de persona"
            name="personType"
            required
          >
            <URadioGroup
              v-model="state.personType"
              :items="personTypeOptions"
              orientation="horizontal"
              :disabled="saving"
            />
          </UFormField>
          <div
            data-testid="customer-status-controls"
            class="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6 sm:pt-6"
          >
            <UFormField name="active">
              <USwitch v-model="state.active" label="Cliente activo" :disabled="saving" />
            </UFormField>
            <UFormField name="internalRequiresInvoice" :help="invoiceNote">
              <USwitch
                v-model="state.internalRequiresInvoice"
                label="Requiere factura"
                :disabled="saving || invoiceRequirementLocked"
              />
              <template v-if="invoiceNote" #help>
                <span
                  class="text-muted"
                  data-testid="invoice-requirement-locked"
                >
                  {{ invoiceNote }}
                </span>
              </template>
            </UFormField>
          </div>
        </div>
        <template v-if="isPhysical">
          <UFormField label="Nombres" name="nombres" required>
            <UInput v-model="state.nombres" class="w-full uppercase" :disabled="saving" />
          </UFormField>
          <UFormField label="Apellidos" name="apellidos" required>
            <UInput v-model="state.apellidos" class="w-full uppercase" :disabled="saving" />
          </UFormField>
        </template>
        <UFormField
          v-else
          label="Razón social"
          name="razonSocial"
          required
          class="sm:col-span-2"
        >
          <UInput v-model="state.razonSocial" class="w-full uppercase" :disabled="saving" />
        </UFormField>
        <UFormField label="RFC" name="rfcId" required>
          <UInput
            v-model="state.rfcId"
            class="w-full uppercase"
            maxlength="13"
            :disabled="saving"
          />
        </UFormField>
        <UFormField label="Nombre comercial" name="commercialName" hint="Alias">
          <UInput v-model="state.commercialName" class="w-full" :disabled="saving" />
        </UFormField>
        <UFormField label="Régimen fiscal" name="fiscalRegime">
          <USelectMenu
            v-model="state.fiscalRegime"
            :items="SAT_FISCAL_REGIMES"
            value-key="value"
            :search-input="{ placeholder: 'Buscar por código o régimen' }"
            placeholder="Sin especificar"
            clear
            class="w-full"
            :disabled="saving"
          />
        </UFormField>
        <UFormField label="Sucursal" name="branchOffice">
          <UInput
            v-model="state.branchOffice"
            type="number"
            min="0"
            max="999"
            class="w-full"
            :disabled="saving"
          />
        </UFormField>
        <UFormField label="Correo" name="email">
          <UInput
            v-model="state.email"
            type="email"
            class="w-full"
            :disabled="saving"
          />
        </UFormField>
        <UFormField label="Teléfono" name="phone">
          <AppPhoneInput
            v-model="state.phone"
            format="digits"
            pattern="[0-9]{10}"
            placeholder="6641234567"
            :disabled="saving"
          />
        </UFormField>
      </div>
    </UCard>

    <UCard v-if="!basicMode">
      <template #header>
        <h2 class="font-semibold text-highlighted">
          Dirección
        </h2>
      </template>
      <div class="grid gap-4 sm:grid-cols-3">
        <UFormField
          label="Calle"
          name="street"
          required
          :help="streetLimitWarning"
        >
          <template v-if="streetLimitWarning" #help>
            <span class="text-warning" data-testid="street-limit-warning" role="status">
              {{ streetLimitWarning }}
            </span>
          </template>
          <UInput v-model="state.street" class="w-full" :disabled="saving" />
        </UFormField>
        <UFormField label="Número exterior" name="exteriorNumber">
          <UInput v-model="state.exteriorNumber" class="w-full" :disabled="saving" />
        </UFormField>
        <UFormField label="Número interior" name="interiorNumber">
          <UInput v-model="state.interiorNumber" class="w-full" :disabled="saving" />
        </UFormField>
        <UFormField label="Colonia" name="colony">
          <UInput v-model="state.colony" class="w-full" :disabled="saving" />
        </UFormField>
        <UFormField label="Localidad" name="locality">
          <UInput v-model="state.locality" class="w-full" :disabled="saving" />
        </UFormField>
        <UFormField label="Código postal" name="postalCode">
          <UInput
            v-model="state.postalCode"
            class="w-full"
            maxlength="5"
            :disabled="saving"
          />
        </UFormField>
        <SiigoMexicoLocationFields
          v-model:state-code="state.stateCode"
          v-model:municipality-code="state.cityCode"
          state-name="stateCode"
          municipality-name="cityCode"
          municipality-label="Ciudad"
          :state-options="SIIGO_MEXICO_STATES"
          :get-municipalities="siigoMexicoCityOptions"
          state-search-placeholder="Buscar por código o estado"
          municipality-search-placeholder="Buscar por código o ciudad"
          municipality-placeholder="Selecciona una ciudad"
          :disabled="saving"
        />
        <UFormField label="Observaciones" name="comments" class="sm:col-span-3">
          <UTextarea
            v-model="state.comments"
            class="w-full"
            :disabled="saving"
            autoresize
          />
        </UFormField>
      </div>
    </UCard>

    <UCard v-if="!basicMode">
      <template #header>
        <h2 class="font-semibold text-highlighted">
          Control interno
        </h2>
      </template>
      <div class="grid gap-4 sm:grid-cols-2">
        <UFormField label="Código interno" name="internalCode">
          <UInput v-model="state.internalCode" class="w-full" :disabled="saving" />
        </UFormField>
        <UFormField label="Etiquetas" name="internalTags" hint="Separadas por comas">
          <UInput v-model="state.internalTags" class="w-full" :disabled="saving" />
        </UFormField>
        <UFormField label="ID vendedor Siigo" name="sellerId">
          <UInput
            v-model="state.sellerId"
            type="number"
            min="1"
            class="w-full"
            :disabled="saving"
          />
        </UFormField>
        <UFormField label="ID cobrador Siigo" name="collectorId">
          <UInput
            v-model="state.collectorId"
            type="number"
            min="1"
            class="w-full"
            :disabled="saving"
          />
        </UFormField>
        <UFormField label="Notas internas" name="internalNotes" class="sm:col-span-2">
          <UTextarea
            v-model="state.internalNotes"
            class="w-full"
            :disabled="saving"
            autoresize
          />
        </UFormField>
      </div>
    </UCard>

    <div class="flex justify-end gap-2 border-t border-default pt-4">
      <UButton
        label="Cancelar"
        color="neutral"
        variant="subtle"
        :disabled="saving"
        @click="emit('cancel')"
      />
      <UButton
        label="Guardar cambios"
        icon="i-lucide-save"
        type="submit"
        :loading="saving"
        :disabled="saving || !hasChanges"
      />
    </div>
  </UForm>
</template>

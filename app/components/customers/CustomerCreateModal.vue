<script setup lang="ts">
import * as z from 'zod'
import type { FormSubmitEvent } from '@nuxt/ui'
import type { SiigoCustomer } from '~/types/siigo'
import {
  GENERIC_RFC_FOREIGN,
  GENERIC_RFC_PHYSICAL,
  splitPhysicalName
} from '~/utils/customerTypology'

const props = withDefaults(defineProps<{
  /** Clientes ya cargados: de ellos se derivan las ciudades más frecuentes. */
  customers?: SiigoCustomer[]
  initialName?: string
  /** El cliente creado queda seleccionado en un pedido (ajusta los textos). */
  selectedInOrder?: boolean
}>(), {
  customers: () => [],
  initialName: '',
  selectedInOrder: false
})

const emit = defineEmits<{
  created: [customer: SiigoCustomer]
}>()

const open = defineModel<boolean>('open', { required: true })

const RFC_MORAL_PATTERN = /^[A-ZÑ&]{3}\d{6}[A-ZÑ0-9]{3}$/
const RFC_PHYSICAL_PATTERN = /^[A-ZÑ&]{4}\d{6}[A-ZÑ0-9]{3}$/
const MANUAL_CITY = 'manual'

const schema = z.object({
  requiresInvoice: z.boolean(),
  // Información básica (siempre).
  nombre: z.string().trim().max(200),
  commercialName: z.string().trim().max(100),
  phone: z.string().trim().max(14),
  domicilio: z.string().trim().max(256),
  // Datos fiscales de Siigo (solo con factura).
  personType: z.enum(['Physical', 'Moral', 'Foreign']),
  nombres: z.string().trim().max(100),
  apellidos: z.string().trim().max(100),
  razonSocial: z.string().trim().max(100),
  rfcId: z.string().trim().max(13),
  fiscalRegime: z.string(),
  email: z.string().trim().max(100),
  street: z.string().trim().max(256),
  exteriorNumber: z.string().trim().max(20),
  interiorNumber: z.string().trim().max(20),
  colony: z.string().trim().max(20),
  postalCode: z.string().trim().max(5),
  cityKey: z.string(),
  countryCode: z.string().trim().max(5),
  stateCode: z.string().trim().max(10),
  cityCode: z.string().trim().max(10)
}).superRefine((data, ctx) => {
  const issue = (path: string, message: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message })

  if (data.phone && !/^\d{7,10}$/.test(data.phone.replace(/\D/g, ''))) {
    issue('phone', 'Usa un teléfono de 7 a 10 dígitos.')
  }

  if (!data.requiresInvoice) {
    if (!data.nombre) issue('nombre', 'Escribe el nombre.')
    if (!data.domicilio) issue('domicilio', 'Escribe el domicilio.')
    return
  }

  const rfc = data.rfcId.toUpperCase()

  if (data.personType === 'Physical') {
    if (!data.nombres) issue('nombres', 'Escribe los nombres.')
    if (!data.apellidos) issue('apellidos', 'Escribe los apellidos.')
    if (!RFC_PHYSICAL_PATTERN.test(rfc)) {
      issue('rfcId', 'El RFC de persona física debe tener 13 caracteres (AAAA000000XXX).')
    }
  } else {
    if (!data.razonSocial) issue('razonSocial', 'Escribe la razón social.')
    if (data.personType === 'Moral' && !RFC_MORAL_PATTERN.test(rfc)) {
      issue('rfcId', 'El RFC de persona moral debe tener 12 caracteres (AAA000000XXX).')
    }
    if (data.personType === 'Foreign' && !rfc) issue('rfcId', 'Escribe el RFC.')
  }

  if (!data.fiscalRegime) issue('fiscalRegime', 'Selecciona el régimen fiscal.')
  if (!data.email) issue('email', 'Escribe el correo del cliente.')
  else if (!z.string().email().safeParse(data.email).success) issue('email', 'Escribe un correo válido.')
  if (!data.street) issue('street', 'Escribe la calle.')
  if (!/^\d{5}$/.test(data.postalCode)) issue('postalCode', 'Usa un código postal de 5 dígitos.')
  if (!data.cityKey) issue('cityKey', 'Selecciona la ciudad.')
  if (data.cityKey === MANUAL_CITY) {
    if (!data.countryCode) issue('countryCode', 'Indica el código de país.')
    if (!data.stateCode) issue('stateCode', 'Indica el código de estado.')
    if (!data.cityCode) issue('cityCode', 'Indica el código de ciudad.')
  }
})

type Schema = z.output<typeof schema>

function initialState(): Schema {
  return {
    requiresInvoice: false,
    nombre: '',
    commercialName: '',
    phone: '',
    domicilio: '',
    personType: 'Physical',
    nombres: '',
    apellidos: '',
    razonSocial: '',
    rfcId: '',
    fiscalRegime: '',
    email: '',
    street: '',
    exteriorNumber: '',
    interiorNumber: '',
    colony: '',
    postalCode: '',
    cityKey: '',
    countryCode: 'MX',
    stateCode: '',
    cityCode: ''
  }
}

const state = reactive<Schema>(initialState())
const saving = shallowRef(false)
const submitError = shallowRef('')
const toast = useToast()

const personTypeOptions = [
  { label: 'Persona física', value: 'Physical' },
  { label: 'Persona moral', value: 'Moral' },
  { label: 'Extranjero', value: 'Foreign' }
]

// Códigos de régimen fiscal del SAT más comunes por tipo de persona.
const FISCAL_REGIMES_PHYSICAL = [
  { label: '616 · Sin obligaciones fiscales', value: '616' },
  { label: '605 · Sueldos y salarios', value: '605' },
  { label: '606 · Arrendamiento', value: '606' },
  { label: '612 · Actividades empresariales y profesionales', value: '612' },
  { label: '621 · Incorporación fiscal', value: '621' },
  { label: '626 · Régimen simplificado de confianza', value: '626' }
]
const FISCAL_REGIMES_MORAL = [
  { label: '601 · General de Ley Personas Morales', value: '601' },
  { label: '603 · Personas Morales con Fines no Lucrativos', value: '603' },
  { label: '626 · Régimen simplificado de confianza', value: '626' }
]
const fiscalRegimeOptions = computed(() =>
  state.personType === 'Moral' ? FISCAL_REGIMES_MORAL : FISCAL_REGIMES_PHYSICAL
)

const isPhysical = computed(() => state.personType === 'Physical')
const genericRfc = computed(() =>
  state.personType === 'Foreign' ? GENERIC_RFC_FOREIGN : isPhysical.value ? GENERIC_RFC_PHYSICAL : ''
)

// Siigo exige códigos de país/estado/ciudad de su catálogo interno; se derivan
// de los clientes existentes (ordenados por frecuencia) con captura manual como respaldo.
const cityOptions = computed(() => {
  const counts = new Map<string, { label: string, count: number }>()

  for (const customer of props.customers) {
    const city = customer.address?.city
    if (!city?.country_code || !city.state_code || !city.city_code) continue

    const key = `${city.country_code}|${city.state_code}|${city.city_code}`
    const existing = counts.get(key)

    if (existing) {
      existing.count += 1
    } else {
      counts.set(key, {
        label: [city.city_name || `Ciudad ${city.city_code}`, city.state_name].filter(Boolean).join(', '),
        count: 1
      })
    }
  }

  const derived = [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([value, entry]) => ({ label: entry.label, value }))

  return [
    ...derived,
    { label: 'Capturar códigos manualmente', value: MANUAL_CITY }
  ]
})
const manualCity = computed(() => state.cityKey === MANUAL_CITY)

function applyInitialName() {
  if (!props.initialName || state.nombre) return
  state.nombre = props.initialName
}

watch(open, (isOpen) => {
  if (!isOpen) return

  submitError.value = ''
  applyInitialName()
})

// Al pedir factura se reaprovecha el nombre ya escrito para no capturarlo dos veces.
watch(() => state.requiresInvoice, (requiresInvoice) => {
  if (!requiresInvoice) return

  if (!state.cityKey) {
    state.cityKey = cityOptions.value[0]?.value || MANUAL_CITY
  }
  if (!state.street && state.domicilio) state.street = state.domicilio

  const name = state.nombre.trim()
  if (!name) return
  if (isPhysical.value && !state.nombres && !state.apellidos) {
    const [nombres = '', apellidos = ''] = splitPhysicalName(name)
    state.nombres = nombres
    state.apellidos = apellidos === '.' ? '' : apellidos
  } else if (!isPhysical.value && !state.razonSocial) {
    state.razonSocial = name
  }
})

watch(() => state.personType, () => {
  state.fiscalRegime = ''
})

function useGenericRfc() {
  if (genericRfc.value) state.rfcId = genericRfc.value
}

function resetForm() {
  Object.assign(state, initialState())
}

function errorMessageFrom(error: unknown) {
  const fetchError = error as { data?: { statusMessage?: string }, message?: string }
  return fetchError.data?.statusMessage || fetchError.message || 'Intenta de nuevo.'
}

function buildPayload(data: Schema) {
  const phone = data.phone ? data.phone.replace(/\D/g, '') : undefined
  const commercialName = data.commercialName || undefined

  if (!data.requiresInvoice) {
    return {
      billingMode: 'basic',
      name: data.nombre,
      commercialName,
      phone,
      domicilio: data.domicilio
    }
  }

  const [countryCode, stateCode, cityCode] = data.cityKey === MANUAL_CITY
    ? [data.countryCode, data.stateCode, data.cityCode]
    : data.cityKey.split('|')

  return {
    billingMode: 'invoice',
    personType: data.personType,
    name: data.personType === 'Physical'
      ? [data.nombres.toUpperCase(), data.apellidos.toUpperCase()]
      : [data.razonSocial.toUpperCase()],
    rfcId: data.rfcId.toUpperCase(),
    commercialName,
    fiscalRegime: data.fiscalRegime || undefined,
    email: data.email,
    phone,
    internal: { tags: [], requiresInvoice: true },
    address: {
      street: data.street,
      exteriorNumber: data.exteriorNumber || undefined,
      interiorNumber: data.interiorNumber || undefined,
      colony: data.colony || undefined,
      postalCode: data.postalCode || undefined,
      city: { countryCode, stateCode, cityCode }
    }
  }
}

async function onSubmit(event: FormSubmitEvent<Schema>) {
  if (saving.value) return
  saving.value = true
  submitError.value = ''

  try {
    const customer = await $fetch<SiigoCustomer>('/api/siigo/customers', {
      method: 'POST',
      body: buildPayload(event.data)
    })

    toast.add({
      title: 'Cliente creado en Siigo',
      description: `${customer.name?.filter(part => part && part !== '.').join(' ') || customer.rfc_id}${props.selectedInOrder ? ' quedó seleccionado en el pedido.' : ' ya está en el catálogo.'}`,
      color: 'success',
      icon: 'i-lucide-circle-check'
    })
    emit('created', customer)
    resetForm()
    open.value = false
  } catch (error: unknown) {
    submitError.value = errorMessageFrom(error)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Nuevo cliente"
    :description="selectedInOrder
      ? 'El cliente se crea directamente en Siigo y queda seleccionado en el pedido.'
      : 'El cliente se crea directamente en Siigo.'"
    scrollable
    :dismissible="!saving"
    :close="saving ? false : undefined"
  >
    <template #body>
      <UForm
        :schema="schema"
        :state="state"
        class="space-y-4"
        @submit="onSubmit"
      >
        <UAlert
          v-if="submitError"
          color="error"
          variant="subtle"
          title="No se pudo crear el cliente"
          :description="submitError"
          icon="i-lucide-circle-alert"
        />

        <div class="grid gap-4 sm:grid-cols-2">
          <UFormField
            v-if="!state.requiresInvoice"
            label="Nombre"
            name="nombre"
            required
            class="sm:col-span-2"
          >
            <UInput
              v-model="state.nombre"
              :disabled="saving"
              maxlength="200"
              class="w-full uppercase"
            />
          </UFormField>
          <UFormField label="Alias" name="commercialName" hint="Opcional, nombre comercial">
            <UInput
              v-model="state.commercialName"
              :disabled="saving"
              maxlength="100"
              class="w-full"
            />
          </UFormField>
          <UFormField label="Teléfono" name="phone" hint="Opcional">
            <AppPhoneInput
              v-model="state.phone"
              format="digits"
              placeholder="6641234567"
              :disabled="saving"
            />
          </UFormField>
          <UFormField
            v-if="!state.requiresInvoice"
            label="Domicilio"
            name="domicilio"
            required
            hint="Texto libre: calle, número y colonia"
            class="sm:col-span-2"
          >
            <UTextarea
              v-model="state.domicilio"
              :disabled="saving"
              :rows="2"
              maxlength="256"
              class="w-full"
              :ui="{ base: 'resize-none' }"
            />
          </UFormField>
        </div>

        <USeparator />

        <UFormField name="requiresInvoice">
          <USwitch
            v-model="state.requiresInvoice"
            label="Requiere factura"
            description="Activa para capturar los datos fiscales que pide Siigo."
            :disabled="saving"
          />
        </UFormField>

        <template v-if="state.requiresInvoice">
          <UFormField label="Tipo de persona" name="personType" required>
            <URadioGroup
              v-model="state.personType"
              :items="personTypeOptions"
              orientation="horizontal"
              :disabled="saving"
            />
          </UFormField>

          <div v-if="isPhysical" class="grid gap-4 sm:grid-cols-2">
            <UFormField label="Nombres" name="nombres" required>
              <UInput
                v-model="state.nombres"
                :disabled="saving"
                maxlength="100"
                class="w-full uppercase"
              />
            </UFormField>
            <UFormField label="Apellidos" name="apellidos" required>
              <UInput
                v-model="state.apellidos"
                :disabled="saving"
                maxlength="100"
                class="w-full uppercase"
              />
            </UFormField>
          </div>
          <UFormField
            v-else
            label="Razón social"
            name="razonSocial"
            required
          >
            <UInput
              v-model="state.razonSocial"
              :disabled="saving"
              maxlength="100"
              class="w-full uppercase"
            />
          </UFormField>

          <div class="grid gap-4 sm:grid-cols-2">
            <UFormField label="RFC" name="rfcId" required>
              <UInput
                v-model="state.rfcId"
                :disabled="saving"
                maxlength="13"
                class="w-full uppercase"
              />
              <template #hint>
                <UButton
                  v-if="genericRfc"
                  :label="`Usar ${genericRfc}`"
                  color="neutral"
                  variant="link"
                  size="xs"
                  :disabled="saving"
                  @click="useGenericRfc"
                />
              </template>
            </UFormField>
            <UFormField label="Régimen fiscal" name="fiscalRegime" required>
              <USelectMenu
                v-model="state.fiscalRegime"
                :items="fiscalRegimeOptions"
                value-key="value"
                :disabled="saving"
                placeholder="Selecciona el régimen"
                class="w-full"
              />
            </UFormField>
            <UFormField
              label="Correo"
              name="email"
              required
              class="sm:col-span-2"
            >
              <UInput
                v-model="state.email"
                type="email"
                :disabled="saving"
                maxlength="100"
                class="w-full"
              />
            </UFormField>
          </div>

          <USeparator label="Dirección fiscal" />

          <div class="grid gap-4 sm:grid-cols-2">
            <UFormField
              label="Calle"
              name="street"
              required
              class="sm:col-span-2"
            >
              <UInput
                v-model="state.street"
                :disabled="saving"
                maxlength="256"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Número exterior" name="exteriorNumber">
              <UInput
                v-model="state.exteriorNumber"
                :disabled="saving"
                maxlength="20"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Número interior" name="interiorNumber">
              <UInput
                v-model="state.interiorNumber"
                :disabled="saving"
                maxlength="20"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Colonia" name="colony">
              <UInput
                v-model="state.colony"
                :disabled="saving"
                maxlength="20"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Código postal" name="postalCode" required>
              <UInput
                v-model="state.postalCode"
                :disabled="saving"
                maxlength="5"
                class="w-full"
              />
            </UFormField>
            <UFormField
              label="Ciudad"
              name="cityKey"
              required
              class="sm:col-span-2"
            >
              <USelectMenu
                v-model="state.cityKey"
                :items="cityOptions"
                value-key="value"
                :disabled="saving"
                placeholder="Selecciona la ciudad"
                class="w-full"
              />
            </UFormField>
          </div>

          <div v-if="manualCity" class="grid gap-4 sm:grid-cols-3">
            <UFormField label="Código de país" name="countryCode" required>
              <UInput
                v-model="state.countryCode"
                :disabled="saving"
                maxlength="5"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Código de estado" name="stateCode" required>
              <UInput
                v-model="state.stateCode"
                :disabled="saving"
                maxlength="10"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Código de ciudad" name="cityCode" required>
              <UInput
                v-model="state.cityCode"
                :disabled="saving"
                maxlength="10"
                class="w-full"
              />
            </UFormField>
            <p class="text-xs text-muted sm:col-span-3">
              Los códigos de estado y ciudad son los del catálogo de Siigo Nube
              (Reportes de configuración → Localidad → Países, estados y ciudades).
            </p>
          </div>
        </template>

        <div class="flex justify-end gap-2">
          <AppButton
            intent="secondary"
            label="Cancelar"
            :disabled="saving"
            @click="open = false"
          />
          <AppButton
            label="Crear cliente"
            type="submit"
            :loading="saving"
          />
        </div>
      </UForm>
    </template>
  </UModal>
</template>

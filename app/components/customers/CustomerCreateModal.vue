<script setup lang="ts">
import * as z from 'zod'
import type { FormSubmitEvent } from '@nuxt/ui'
import type { SiigoCustomer } from '~/types/siigo'

const props = withDefaults(defineProps<{
  initialName?: string
  /** El cliente creado queda seleccionado en un pedido (ajusta los textos). */
  selectedInOrder?: boolean
}>(), {
  initialName: '',
  selectedInOrder: false
})

const emit = defineEmits<{
  created: [customer: SiigoCustomer]
}>()

const open = defineModel<boolean>('open', { required: true })

interface DuplicateCandidate {
  id: string
  name: string
  commercialName: string | null
  phone: string | null
}

const schema = z.object({
  nombre: z.string().trim().max(200),
  commercialName: z.string().trim().max(100),
  phone: z.string().trim().max(14),
  domicilio: z.string().trim().max(256)
}).superRefine((data, ctx) => {
  const issue = (path: string, message: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message })

  if (data.phone && !/^\d{7,10}$/.test(data.phone.replace(/\D/g, ''))) {
    issue('phone', 'Usa un teléfono de 7 a 10 dígitos.')
  }
  if (!data.nombre) issue('nombre', 'Escribe el nombre.')
  if (!data.domicilio) issue('domicilio', 'Escribe el domicilio.')
})

type Schema = z.output<typeof schema>

function initialState(): Schema {
  return {
    nombre: '',
    commercialName: '',
    phone: '',
    domicilio: ''
  }
}

const state = reactive<Schema>(initialState())
const saving = shallowRef(false)
const submitError = shallowRef('')
// En `unconfirmed` y `pending` el cliente pudo crearse (o ya se creó) en Siigo: el aviso no debe decir que no.
// `pending`: Siigo ya lo creó y falta guardarlo aquí; reenviar el mismo formulario lo termina sin crear otro.
const submitIssue = shallowRef<'error' | 'unconfirmed' | 'pending'>('error')
const SUBMIT_ISSUE_TITLES = {
  error: 'No se pudo crear el cliente',
  unconfirmed: 'Siigo no confirmó el alta',
  pending: 'El cliente ya está en Siigo, falta guardarlo aquí'
}
const form = useTemplateRef<{ submit: () => Promise<void> }>('form')
// Posibles duplicados que devolvió el servidor (409) y confirmación explícita del usuario.
const duplicateCandidates = shallowRef<DuplicateCandidate[]>([])
const confirmDuplicate = shallowRef(false)
const duplicateAlert = useTemplateRef<{ $el: HTMLElement }>('duplicateAlert')
// «El cliente ya está en Siigo, falta guardarlo aquí»: también contiene la acción de recuperación.
const pendingAlert = useTemplateRef<{ $el: HTMLElement }>('pendingAlert')
const toast = useToast()

function applyInitialName() {
  if (!props.initialName || state.nombre) return
  state.nombre = props.initialName
}

watch(open, (isOpen) => {
  if (!isOpen) return

  submitError.value = ''
  submitIssue.value = 'error'
  duplicateCandidates.value = []
  confirmDuplicate.value = false
  applyInitialName()
})

// Cambiar lo que se compara (nombre, alias, teléfono o domicilio) invalida la
// advertencia de duplicado y cualquier confirmación pendiente.
watch(
  () => [state.nombre, state.commercialName, state.phone, state.domicilio],
  () => {
    confirmDuplicate.value = false
    if (saving.value) return
    duplicateCandidates.value = []
    // «Terminar de guardar» solo vale para los datos que se enviaron.
    if (submitIssue.value === 'pending') {
      submitError.value = ''
      submitIssue.value = 'error'
    }
  }
)

// Al aparecer la advertencia se lleva la vista y el foco a ella (puede quedar bajo el scroll del modal).
watch(duplicateCandidates, async (candidates) => {
  if (!candidates.length) return
  await nextTick()
  const element = duplicateAlert.value?.$el
  element?.scrollIntoView?.({ block: 'nearest' })
  element?.focus?.({ preventScroll: true })
})

// El aviso de conciliación aparece lejos del pie del modal y trae el botón «Terminar de guardar».
watch(submitIssue, async (issue) => {
  if (issue !== 'pending') return
  await nextTick()
  const element = pendingAlert.value?.$el
  element?.scrollIntoView?.({ block: 'nearest' })
  element?.focus?.({ preventScroll: true })
})

function resetForm() {
  Object.assign(state, initialState())
}

function duplicateCandidatesFrom(error: unknown): DuplicateCandidate[] | undefined {
  const fetchError = error as {
    statusCode?: number
    data?: { data?: { code?: string, candidates?: DuplicateCandidate[] } }
  }
  const detail = fetchError.data?.data
  if (fetchError.statusCode !== 409 || detail?.code !== 'possible_duplicate') return undefined
  return detail.candidates ?? []
}

function submitIssueFrom(error: unknown) {
  const detail = (error as {
    data?: { data?: { code?: string, synchronization?: string, siigoCustomerId?: string } }
  }).data?.data
  if (detail?.synchronization === 'pending' && detail.siigoCustomerId) return 'pending'
  // Sin ID no hay qué terminar de guardar: hay que verificar en Siigo.
  if (detail?.synchronization === 'pending' || detail?.code === 'siigo_unconfirmed') return 'unconfirmed'
  return 'error'
}

function finishSaving() {
  if (saving.value) return
  void form.value?.submit()
}

function createAnyway() {
  if (saving.value) return
  confirmDuplicate.value = true
  void form.value?.submit()
}

function errorMessageFrom(error: unknown) {
  const fetchError = error as { data?: { statusMessage?: string }, message?: string }
  return fetchError.data?.statusMessage || fetchError.message || 'Intenta de nuevo.'
}

function buildPayload(data: Schema) {
  return {
    billingMode: 'basic',
    name: data.nombre,
    commercialName: data.commercialName || undefined,
    phone: data.phone ? data.phone.replace(/\D/g, '') : undefined,
    domicilio: data.domicilio
  }
}

async function onSubmit(event: FormSubmitEvent<Schema>) {
  // La confirmación vale para un solo envío: se consume antes de cualquier salida.
  const confirmRequested = confirmDuplicate.value
  confirmDuplicate.value = false
  if (saving.value) return
  saving.value = true
  submitError.value = ''
  submitIssue.value = 'error'

  const payload = buildPayload(event.data)
  const confirmed = confirmRequested
  // En el reenvío confirmado la advertencia sigue visible (con el botón cargando)
  // hasta el éxito u otro error; un envío normal la retira.
  if (!confirmed) duplicateCandidates.value = []

  try {
    const { existing, ...customer } = await $fetch<SiigoCustomer & { existing?: boolean }>('/api/siigo/customers', {
      method: 'POST',
      body: confirmed ? { ...payload, confirmDuplicate: true } : payload
    })

    const name = customer.name?.filter(part => part && part !== '.').join(' ') || customer.rfc_id
    toast.add({
      title: existing ? 'Ya existía; se usó el cliente existente' : 'Cliente creado en Siigo',
      description: `${name}${props.selectedInOrder ? ' quedó seleccionado en el pedido.' : ' ya está en el catálogo.'}`,
      color: existing ? 'info' : 'success',
      icon: existing ? 'i-lucide-info' : 'i-lucide-circle-check'
    })
    duplicateCandidates.value = []
    emit('created', customer)
    resetForm()
    open.value = false
  } catch (error: unknown) {
    const candidates = duplicateCandidatesFrom(error)
    if (candidates) {
      duplicateCandidates.value = candidates
    } else {
      duplicateCandidates.value = []
      submitIssue.value = submitIssueFrom(error)
      submitError.value = submitIssue.value === 'pending'
        ? 'Pulsa «Terminar de guardar» para traerlo; no se creará otro en Siigo.'
        : errorMessageFrom(error)
    }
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
        ref="form"
        :schema="schema"
        :state="state"
        class="space-y-4"
        @submit="onSubmit"
      >
        <UAlert
          v-if="submitError"
          ref="pendingAlert"
          :color="submitIssue === 'error' ? 'error' : 'warning'"
          variant="subtle"
          :title="SUBMIT_ISSUE_TITLES[submitIssue]"
          :description="submitError"
          icon="i-lucide-circle-alert"
          role="alert"
        >
          <template v-if="submitIssue === 'pending'" #actions>
            <AppButton
              intent="secondary"
              size="sm"
              label="Terminar de guardar"
              :loading="saving"
              :disabled="saving"
              @click="finishSaving"
            />
          </template>
        </UAlert>

        <UAlert
          v-if="duplicateCandidates.length"
          ref="duplicateAlert"
          color="warning"
          variant="subtle"
          title="Ya hay clientes con ese nombre"
          icon="i-lucide-triangle-alert"
          role="alert"
          tabindex="-1"
        >
          <template #description>
            <p>Revisa si es el mismo cliente antes de crear otro.</p>
            <ul class="mt-2 space-y-1">
              <li v-for="candidate in duplicateCandidates" :key="candidate.id">
                <span class="font-medium">{{ candidate.name }}</span>
                <span v-if="candidate.commercialName"> · Alias: {{ candidate.commercialName }}</span>
                <span v-if="candidate.phone"> · Tel. {{ candidate.phone }}</span>
              </li>
            </ul>
          </template>
          <template #actions>
            <AppButton
              intent="secondary"
              size="sm"
              label="Crear de todos modos"
              :loading="saving"
              :disabled="saving"
              @click="createAnyway"
            />
          </template>
        </UAlert>

        <div class="grid gap-4 sm:grid-cols-2">
          <UFormField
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

        <UAlert
          color="info"
          variant="subtle"
          icon="i-lucide-info"
          description="Si el cliente factura, créalo en Siigo y pulsa Actualizar."
        />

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

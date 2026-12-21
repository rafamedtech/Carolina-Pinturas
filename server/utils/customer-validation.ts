import * as z from 'zod'
import {
  BASIC_CUSTOMER_DEFAULT_CITY,
  GENERIC_RFC_PHYSICAL,
  genericEmailFor,
  isGenericRfc,
  isSyntheticEmail,
  splitPhysicalName
} from '~/utils/customerTypology'

// Expresiones del contrato de Siigo México para POST /v1/customers:
// Moral 12 caracteres (3+6+3), Physical 13 (4+6+3). Foreign no tiene regla publicada.
const RFC_MORAL_PATTERN = /^[A-ZÑ&]{3}\d{6}[A-ZÑ0-9]{3}$/
const RFC_PHYSICAL_PATTERN = /^[A-ZÑ&]{4}\d{6}[A-ZÑ0-9]{3}$/

const namePartSchema = z.string().trim().min(1, 'Escribe el nombre.').max(100)
const optionalShortText = z.string().trim().max(20).optional()
const optionalUserId = z.number().int().positive().optional()

export const customerInternalSchema = z.object({
  code: z.string().trim().min(1, 'El código interno no puede estar vacío.').max(64).optional(),
  notes: z.string().trim().max(4000).optional(),
  tags: z.array(z.string().trim().min(1).max(40))
    .max(20)
    .transform(tags => [...new Set(tags)])
    .default([]),
  requiresInvoice: z.boolean().default(false)
})

export const createCustomerSchema = z.object({
  personType: z.enum(['Physical', 'Moral', 'Foreign']),
  name: z.array(namePartSchema).min(1).max(2),
  rfcId: z.string().trim().toUpperCase().min(12, 'El RFC debe tener 12 o 13 caracteres.').max(13),
  commercialName: z.string().trim().min(1).max(100).optional(),
  branchOffice: z.number().int().min(0).max(999).optional(),
  fiscalRegime: z.string().trim().regex(/^\d{3}$/, 'Usa un código de régimen fiscal del SAT.').optional(),
  active: z.boolean().optional(),
  email: z.string().trim().toLowerCase().email('Escribe un correo válido.').max(100).optional(),
  phone: z.string().trim().regex(/^\d{7,10}$/, 'Usa solo dígitos (7 a 10).').optional(),
  comments: z.string().trim().max(4000).optional(),
  sellerId: optionalUserId,
  collectorId: optionalUserId,
  internal: customerInternalSchema.optional(),
  address: z.object({
    street: z.string().trim().min(1, 'Escribe la calle.').max(256),
    exteriorNumber: optionalShortText,
    interiorNumber: optionalShortText,
    colony: z.string().trim().optional(),
    locality: optionalShortText,
    postalCode: z.string().trim().regex(/^\d{5}$/, 'Usa un código postal de 5 dígitos.').optional(),
    city: z.object({
      countryCode: z.string().trim().min(1, 'Indica el código de país.').max(5),
      stateCode: z.string().trim().min(1, 'Indica el código de estado.').max(10),
      cityCode: z.string().trim().min(1, 'Indica el código de ciudad.').max(10)
    })
  })
}).superRefine((data, ctx) => {
  if (data.personType === 'Physical') {
    if (data.name.length !== 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['name'],
        message: 'Una persona física necesita nombres y apellidos.'
      })
    }
    if (!RFC_PHYSICAL_PATTERN.test(data.rfcId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['rfcId'],
        message: 'El RFC de persona física debe tener 13 caracteres (AAAA000000XXX).'
      })
    }
  }

  if (data.personType === 'Moral') {
    if (data.name.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['name'],
        message: 'Una persona moral usa solo la razón social.'
      })
    }
    if (!RFC_MORAL_PATTERN.test(data.rfcId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['rfcId'],
        message: 'El RFC de persona moral debe tener 12 caracteres (AAA000000XXX).'
      })
    }
  }

  if (data.personType === 'Foreign' && data.name.length !== 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['name'],
      message: 'Un cliente extranjero usa un solo campo de nombre.'
    })
  }
})

export type CreateCustomerInput = z.output<typeof createCustomerSchema>
export type CustomerInternalInput = z.output<typeof customerInternalSchema>

/**
 * Alta de un cliente que NO factura: solo información básica. El servidor deriva
 * lo que Siigo exige (RFC genérico, correo sintético y ciudad por omisión) y el
 * resultado vuelve a pasar por `createCustomerSchema`, de modo que el contrato
 * hacia Siigo es el mismo que el del alta con factura.
 */
export const basicCustomerSchema = z.object({
  billingMode: z.literal('basic'),
  name: z.string().trim().min(1, 'Escribe el nombre.').max(200),
  commercialName: z.string().trim().min(1).max(100).optional(),
  phone: z.string().trim().regex(/^\d{7,10}$/, 'Usa solo dígitos (7 a 10).').optional(),
  domicilio: z.string().trim().min(1, 'Escribe el domicilio.').max(256)
}).transform((data): z.input<typeof createCustomerSchema> => ({
  personType: 'Physical',
  name: splitPhysicalName(data.name.toLocaleUpperCase('es-MX')),
  rfcId: GENERIC_RFC_PHYSICAL,
  commercialName: data.commercialName,
  email: genericEmailFor(GENERIC_RFC_PHYSICAL),
  phone: data.phone,
  internal: { tags: [], requiresInvoice: false },
  address: {
    street: data.domicilio,
    city: { ...BASIC_CUSTOMER_DEFAULT_CITY }
  }
})).pipe(createCustomerSchema)

/**
 * `basic` marca las altas que deben pasar por el alta básica idempotente (dedup,
 * candado y tope por usuario): el modo `basic` y también el contrato anterior
 * (sin `billingMode`) con RFC genérico. `confirmDuplicate` indica que el usuario ya
 * vio los posibles duplicados y confirmó crear el cliente de todos modos.
 * `siigoManaged` marca las altas con factura (`billingMode: 'invoice'` o contrato
 * anterior con RFC real): esos clientes se crean solo en Siigo y no hay datos que usar.
 */
type CreateCustomerRequestResult
  = | { success: true, siigoManaged?: undefined, data: CreateCustomerInput, basic: { confirmDuplicate: boolean } }
    | { success: true, siigoManaged: true }
    | { success: false, error: z.ZodError }

function billingModeOf(body: unknown) {
  return typeof body === 'object' && body !== null
    ? (body as { billingMode?: unknown }).billingMode
    : undefined
}

function confirmDuplicateOf(body: unknown) {
  return typeof body === 'object' && body !== null
    && (body as { confirmDuplicate?: unknown }).confirmDuplicate === true
}

/**
 * Cuerpo de `POST /api/siigo/customers`. `billingMode: 'basic'` crea un cliente sin
 * factura; sin `billingMode` se conserva el contrato anterior (alta rápida del
 * pedido) solo con RFC genérico. `'invoice'` y el contrato anterior con RFC real
 * devuelven `siigoManaged`: los clientes con factura se crean en Siigo. Cualquier
 * otro `billingMode` se rechaza: no cae al contrato antiguo por accidente.
 */
export function parseCreateCustomerRequest(body: unknown): CreateCustomerRequestResult {
  const mode = billingModeOf(body)

  if (mode !== undefined && mode !== 'basic' && mode !== 'invoice') {
    return {
      success: false,
      error: new z.ZodError([
        { code: 'custom', path: ['billingMode'], message: 'Modo de alta no válido.', input: mode }
      ])
    }
  }

  if (mode === 'invoice') return { success: true, siigoManaged: true }

  if (mode === 'basic') {
    const parsed = basicCustomerSchema.safeParse(body)
    if (!parsed.success) return parsed
    return { success: true, data: parsed.data, basic: { confirmDuplicate: confirmDuplicateOf(body) } }
  }

  const parsed = createCustomerSchema.safeParse(body)
  if (!parsed.success) return parsed

  // Con RFC genérico Siigo no detecta duplicados: mismo camino que el modo básico.
  if (!isGenericRfc(parsed.data.rfcId)) return { success: true, siigoManaged: true }

  return {
    success: true,
    // La bandera «requiere factura» no viene nunca del navegador (revisor-seguridad MEDIO-1).
    data: {
      ...parsed.data,
      internal: {
        code: parsed.data.internal?.code,
        notes: parsed.data.internal?.notes,
        tags: parsed.data.internal?.tags ?? [],
        requiresInvoice: false
      }
    },
    basic: { confirmDuplicate: confirmDuplicateOf(body) }
  }
}

/**
 * Datos fiscales que faltan para que un cliente requiera factura, en términos del
 * input ya validado de create/update. Sirve a PUT y a otras rutas que aceptan la
 * bandera: si falta algo, la bandera no se acepta (revisor-seguridad MEDIO-2).
 */
export function missingInvoiceFiscalData(input: CreateCustomerInput): string[] {
  const missing: string[] = []
  if (!input.rfcId.trim() || isGenericRfc(input.rfcId)) missing.push('RFC')
  if (!input.fiscalRegime?.trim()) missing.push('régimen fiscal')
  if (!input.email?.trim() || isSyntheticEmail(input.email)) missing.push('correo')
  if (!/^\d{5}$/.test(input.address.postalCode?.trim() || '')) missing.push('código postal')
  return missing
}

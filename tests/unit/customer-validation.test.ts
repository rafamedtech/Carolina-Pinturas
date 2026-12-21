import { describe, expect, it } from 'vitest'
import { createCustomerSchema, missingInvoiceFiscalData, parseCreateCustomerRequest } from '../../server/utils/customer-validation'

const validPhysical = {
  personType: 'Physical',
  name: ['María', 'López'],
  rfcId: 'loma850101ab1',
  address: {
    street: 'Av. Reforma 123',
    city: { countryCode: 'MX', stateCode: '9', cityCode: '1' }
  }
}

const validMoral = {
  personType: 'Moral',
  name: ['Pinturas Industriales SA de CV'],
  rfcId: 'PIN900101AB1',
  address: {
    street: 'Calle 5',
    city: { countryCode: 'MX', stateCode: '9', cityCode: '1' }
  }
}

function errorPaths(input: unknown): string[] {
  const result = createCustomerSchema.safeParse(input)
  if (result.success) return []
  return result.error.issues.map(issue => issue.path.join('.'))
}

describe('createCustomerSchema', () => {
  it('acepta persona física válida y normaliza el RFC a mayúsculas', () => {
    const result = createCustomerSchema.safeParse(validPhysical)
    expect(result.success).toBe(true)
    expect(result.success && result.data.rfcId).toBe('LOMA850101AB1')
  })

  it('acepta persona moral con RFC de 12 caracteres', () => {
    expect(createCustomerSchema.safeParse(validMoral).success).toBe(true)
  })

  it('acepta extranjero con RFC genérico sin validar el patrón', () => {
    const result = createCustomerSchema.safeParse({
      ...validMoral,
      personType: 'Foreign',
      rfcId: 'XEXX010101000'
    })
    expect(result.success).toBe(true)
  })

  it('rechaza persona física con un solo campo de nombre', () => {
    expect(errorPaths({ ...validPhysical, name: ['María'] })).toContain('name')
  })

  it('rechaza persona moral con dos campos de nombre', () => {
    expect(errorPaths({ ...validMoral, name: ['Pinturas', 'SA'] })).toContain('name')
  })

  it('rechaza RFC de persona física que no cumple el patrón de 13 caracteres', () => {
    expect(errorPaths({ ...validPhysical, rfcId: 'PIN900101AB1' })).toContain('rfcId')
  })

  it('rechaza RFC de persona moral que no cumple el patrón de 12 caracteres', () => {
    expect(errorPaths({ ...validMoral, rfcId: 'LOMA850101AB1' })).toContain('rfcId')
  })

  it('rechaza dirección sin calle', () => {
    expect(errorPaths({
      ...validPhysical,
      address: { ...validPhysical.address, street: '' }
    })).toContain('address.street')
  })

  it('rechaza ciudad sin códigos', () => {
    const paths = errorPaths({
      ...validPhysical,
      address: { street: 'Av. Reforma', city: { countryCode: '', stateCode: '', cityCode: '' } }
    })
    expect(paths).toEqual(expect.arrayContaining([
      'address.city.countryCode',
      'address.city.stateCode',
      'address.city.cityCode'
    ]))
  })

  it('acepta colonias de más de 20 caracteres', () => {
    const colony = 'Fraccionamiento Jardines del Valle Norte'
    const result = createCustomerSchema.safeParse({
      ...validMoral,
      address: { ...validMoral.address, colony }
    })

    expect(result.success).toBe(true)
    expect(result.success && result.data.address.colony).toBe(colony)
  })

  it('rechaza código postal, teléfono y correo con formato inválido', () => {
    expect(errorPaths({
      ...validPhysical,
      email: 'no-es-correo',
      phone: '12 34',
      address: { ...validPhysical.address, postalCode: '123' }
    })).toEqual(expect.arrayContaining(['email', 'phone', 'address.postalCode']))
  })

  it('acepta teléfono omitido o de 7 a 10 dígitos y rechaza valores fuera del rango', () => {
    for (const phone of [undefined, '1234567', '1234567890']) {
      expect(createCustomerSchema.safeParse({ ...validPhysical, phone }).success).toBe(true)
    }
    for (const phone of ['', '123456', '12345678901', '+526641234567']) {
      expect(errorPaths({ ...validPhysical, phone })).toContain('phone')
    }
  })
})

// Resultado del alta básica: con `data` y `basic` (los demás casos son errores o `siigoManaged`).
function parseBasic(body: unknown) {
  const result = parseCreateCustomerRequest(body)
  if (!result.success || result.siigoManaged) throw new Error('Se esperaba un alta básica válida.')
  return result
}

describe('parseCreateCustomerRequest', () => {
  const basic = {
    billingMode: 'basic',
    name: 'maría de los ángeles pérez lópez',
    commercialName: 'Pinturas Maria',
    phone: '6641234567',
    domicilio: 'Calle 10 #123, Col. Centro'
  }

  it('modo básico: deriva RFC genérico, correo sintético, ciudad por omisión y sin factura', () => {
    const result = parseBasic(basic)

    expect(result.data).toMatchObject({
      personType: 'Physical',
      name: ['MARÍA DE LOS ÁNGELES', 'PÉREZ LÓPEZ'],
      rfcId: 'XAXX010101000',
      commercialName: 'Pinturas Maria',
      email: 'xaxx010101000@sincorreo.mx',
      phone: '6641234567',
      internal: { tags: [], requiresInvoice: false },
      address: {
        street: 'Calle 10 #123, Col. Centro',
        city: { countryCode: 'Mx', stateCode: '02', cityCode: '004' }
      }
    })
  })

  it('modo básico: un solo nombre usa el marcador de apellido que exige Siigo', () => {
    expect(parseBasic({ ...basic, name: 'oxxo' }).data.name).toEqual(['OXXO', '.'])
  })

  it('modo básico: exige nombre y domicilio, sin datos fiscales', () => {
    const result = parseCreateCustomerRequest({ billingMode: 'basic' })

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.issues.map(issue => issue.path.join('.')).sort()).toEqual(['domicilio', 'name'])
  })

  it('modo básico: ignora datos fiscales enviados por el cliente', () => {
    const result = parseBasic({ ...basic, rfcId: 'LOMA850101AB1', internal: { requiresInvoice: true } })

    expect(result.data.rfcId).toBe('XAXX010101000')
    expect(result.data.internal?.requiresInvoice).toBe(false)
  })

  it('modo básico: confirmDuplicate solo vale con true y no pasa al payload', () => {
    expect(parseCreateCustomerRequest(basic)).toMatchObject({ success: true, basic: { confirmDuplicate: false } })
    expect(parseCreateCustomerRequest({ ...basic, confirmDuplicate: true }))
      .toMatchObject({ success: true, basic: { confirmDuplicate: true } })

    for (const confirmDuplicate of ['true', 1, null, 'yes']) {
      expect(parseCreateCustomerRequest({ ...basic, confirmDuplicate }))
        .toMatchObject({ success: true, basic: { confirmDuplicate: false } })
    }

    expect('confirmDuplicate' in parseBasic({ ...basic, confirmDuplicate: true }).data).toBe(false)
  })

  it('sin billingMode y con RFC genérico entra al alta básica idempotente', () => {
    const generic = { ...validPhysical, rfcId: 'xaxx010101000' }

    const result = parseBasic(generic)
    expect(result.basic).toEqual({ confirmDuplicate: false })
    expect(result.data.internal?.requiresInvoice).toBe(false)

    expect(parseBasic({ ...generic, confirmDuplicate: true }).basic).toEqual({ confirmDuplicate: true })

    const foreign = parseBasic({ ...validMoral, personType: 'Foreign', rfcId: 'XEXX010101000' })
    expect(foreign.basic).toEqual({ confirmDuplicate: false })
  })

  it('sin billingMode y con RFC real es un cliente con factura: se gestiona en Siigo', () => {
    expect(parseCreateCustomerRequest(validPhysical)).toEqual({ success: true, siigoManaged: true })
    expect(parseCreateCustomerRequest({ ...validPhysical, confirmDuplicate: true }))
      .toEqual({ success: true, siigoManaged: true })
  })

  it('billingMode invoice se gestiona en Siigo sin validar datos fiscales', () => {
    expect(parseCreateCustomerRequest({ ...validPhysical, billingMode: 'invoice' }))
      .toEqual({ success: true, siigoManaged: true })
    expect(parseCreateCustomerRequest({ billingMode: 'invoice' }))
      .toEqual({ success: true, siigoManaged: true })
  })

  it('modo básico: rechaza teléfonos que no sean de 7 a 10 dígitos', () => {
    expect(parseCreateCustomerRequest({ ...basic, phone: '66-41' }).success).toBe(false)
  })

  it('billingMode desconocido se rechaza en vez de caer al contrato antiguo', () => {
    for (const billingMode of ['Invoice', 'invoice ', 'factura', 1, null]) {
      const result = parseCreateCustomerRequest({ ...validPhysical, billingMode })

      expect(result.success, `billingMode ${String(billingMode)} debe rechazarse`).toBe(false)
      if (result.success) continue
      expect(result.error.issues.map(issue => issue.path.join('.'))).toContain('billingMode')
    }
  })

  it('sin billingMode y con RFC genérico la bandera de factura solo la decide el servidor', () => {
    const result = parseBasic({
      ...validPhysical,
      rfcId: 'XAXX010101000',
      internal: { requiresInvoice: true, tags: ['a'] }
    })

    expect(result.data.internal).toMatchObject({ requiresInvoice: false, tags: ['a'] })
  })
})

describe('missingInvoiceFiscalData', () => {
  const base = {
    ...validPhysical,
    fiscalRegime: '616',
    email: 'maria@example.com',
    address: { ...validPhysical.address, postalCode: '22000' }
  } as const

  it('un cliente con datos fiscales completos no reporta faltantes', () => {
    const parsed = createCustomerSchema.parse(base)
    expect(missingInvoiceFiscalData(parsed)).toEqual([])
  })

  it('rechaza RFC genérico, correo sintético y CP ausente o incompleto', () => {
    const parsed = createCustomerSchema.parse({
      ...base,
      rfcId: 'XAXX010101000',
      email: 'xaxx010101000@sincorreo.mx',
      address: { ...base.address, postalCode: undefined }
    })
    expect(missingInvoiceFiscalData(parsed).sort()).toEqual(
      ['RFC', 'código postal', 'correo'].sort()
    )
  })

  it('rechaza régimen fiscal ausente', () => {
    const parsed = createCustomerSchema.parse({ ...base, fiscalRegime: undefined })
    expect(missingInvoiceFiscalData(parsed)).toEqual(['régimen fiscal'])
  })
})

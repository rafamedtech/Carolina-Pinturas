import { describe, expect, it, vi } from 'vitest'
import {
  basicCustomerDedupName,
  findBasicDuplicate,
  isStrongDuplicate,
  normalizeCustomerName,
  normalizePhoneDigits
} from '../../server/utils/siigo-customer-dedup'
import type { CreateCustomerInput } from '../../server/utils/customer-validation'

vi.mock('../../server/utils/prisma', () => ({ usePrisma: vi.fn() }))

function input(overrides: Partial<CreateCustomerInput> = {}): CreateCustomerInput {
  return {
    personType: 'Physical',
    name: ['MARÍA DE LOS ÁNGELES', 'PÉREZ'],
    rfcId: 'XAXX010101000',
    phone: '664 123 4567'.replace(/\D/g, ''),
    internal: { tags: [], requiresInvoice: false },
    address: { street: 'Calle 10', city: { countryCode: 'Mx', stateCode: '02', cityCode: '004' } },
    ...overrides
  }
}

function row(id: string, phones: Array<string | null>, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: ['MARIA DE LOS ANGELES', 'PEREZ'],
    displayName: 'MARIA DE LOS ANGELES PEREZ',
    commercialName: 'Pinturas Maria',
    phones: phones.map(number => ({ number })),
    ...extra
  }
}

function fakeDb(ids: string[], rows: ReturnType<typeof row>[]) {
  return {
    $queryRaw: vi.fn().mockResolvedValue(ids.map(id => ({ id }))),
    siigoCustomer: {
      findMany: vi.fn().mockResolvedValue(rows),
      findUnique: vi.fn().mockImplementation(async ({ where }: { where: { id: string } }) => ({
        rawPayload: { id: where.id, type: 'Customer', rfc_id: 'XAXX010101000', person_type: 'Physical' }
      }))
    }
  }
}

describe('normalización para dedup', () => {
  it('pasa a mayúsculas, quita acentos y colapsa espacios', () => {
    expect(normalizeCustomerName('  María   de los  Ángeles ')).toBe('MARIA DE LOS ANGELES')
    expect(normalizeCustomerName('Muñoz Çelik')).toBe('MUNOZ CELIK')
    expect(normalizeCustomerName(undefined)).toBe('')
  })

  it('ignora el marcador de apellido vacío', () => {
    expect(basicCustomerDedupName(['OXXO', '.'])).toBe('OXXO')
    expect(basicCustomerDedupName(['MARÍA', 'LÓPEZ'])).toBe('MARIA LOPEZ')
  })

  it('equivale a la normalización SQL: NFD y letras fuera de una tabla fija', () => {
    const composed = 'Mar\u00eda \u00dd\u00f1and\u00fa'
    const decomposed = 'Mari\u0301a Y\u0301n\u0303andu\u0301'

    expect(normalizeCustomerName(composed)).toBe('MARIA YNANDU')
    expect(normalizeCustomerName(decomposed)).toBe('MARIA YNANDU')
    expect(normalizeCustomerName('\u00dd')).toBe('Y')
  })

  it('compara teléfonos solo por dígitos', () => {
    expect(normalizePhoneDigits('(664) 123-4567')).toBe('6641234567')
    expect(isStrongDuplicate('6641234567', row('a', ['664 123 4567']))).toBe(true)
    expect(isStrongDuplicate('6641234567', row('a', ['6649999999']))).toBe(false)
    expect(isStrongDuplicate(undefined, row('a', ['6641234567']))).toBe(false)
    expect(isStrongDuplicate('6641234567', row('a', [null]))).toBe(false)
  })
})

describe('findBasicDuplicate', () => {
  it('sin nombre comparable no consulta la base', async () => {
    const db = fakeDb([], [])

    const result = await findBasicDuplicate(input({ name: ['.'] }), db as never)

    expect(result).toEqual({ kind: 'none' })
    expect(db.$queryRaw).not.toHaveBeenCalled()
  })

  it('sin coincidencias de nombre devuelve none', async () => {
    const db = fakeDb([], [])

    expect(await findBasicDuplicate(input(), db as never)).toEqual({ kind: 'none' })
    expect(db.siigoCustomer.findMany).not.toHaveBeenCalled()
  })

  it('consulta con el nombre normalizado y el RFC genérico', async () => {
    const db = fakeDb([], [])

    await findBasicDuplicate(input(), db as never)

    const [strings, ...values] = db.$queryRaw.mock.calls[0]!
    expect(values).toContain('XAXX010101000')
    expect(values).toContain('MARIA DE LOS ANGELES PEREZ')
    const sql = strings.join('?')
    expect(sql).toContain('requires_invoice = false')
    // No devuelve proveedores y normaliza con NFD + marcas combinantes, no con una tabla fija.
    expect(sql).toContain('is_customer = true')
    expect(sql).toContain('normalize(display_name, NFD)')
    expect(sql).not.toContain('translate(')
    expect(values).toContain('[\u0300-\u036f]')
  })

  it('compara con el RFC genérico de la captura (físico o extranjero)', async () => {
    const db = fakeDb([], [])

    await findBasicDuplicate(input({ rfcId: 'XEXX010101000' }), db as never)

    expect(db.$queryRaw.mock.calls[0]!.slice(1)).toContain('XEXX010101000')
  })

  it('lee el JSON completo solo de la coincidencia fuerte, no de las candidatas', async () => {
    const weakDb = fakeDb(['a', 'b'], [row('a', ['6649999999']), row('b', [])])
    await findBasicDuplicate(input(), weakDb as never)
    expect(weakDb.siigoCustomer.findMany.mock.calls[0]![0].select).not.toHaveProperty('rawPayload')
    expect(weakDb.siigoCustomer.findUnique).not.toHaveBeenCalled()

    const strongDb = fakeDb(['a', 'b'], [row('a', ['6649999999']), row('b', ['6641234567'])])
    await findBasicDuplicate(input(), strongDb as never)
    expect(strongDb.siigoCustomer.findMany.mock.calls[0]![0].select).not.toHaveProperty('rawPayload')
    expect(strongDb.siigoCustomer.findUnique).toHaveBeenCalledOnce()
    expect(strongDb.siigoCustomer.findUnique).toHaveBeenCalledWith({ where: { id: 'b' }, select: { rawPayload: true } })
  })

  it('nombre y teléfono iguales: coincidencia fuerte con el cliente normalizado', async () => {
    const db = fakeDb(['a', 'b'], [row('a', ['6649999999']), row('b', ['664 123 4567'])])

    const result = await findBasicDuplicate(input(), db as never)

    expect(result.kind).toBe('strong')
    if (result.kind !== 'strong') return
    expect(result.customer).toMatchObject({ id: 'b', name: ['MARIA DE LOS ANGELES', 'PEREZ'], rfc_id: 'XAXX010101000' })
  })

  it('solo el nombre coincide: coincidencia débil con candidatos', async () => {
    const db = fakeDb(['a', 'b'], [row('a', ['6649999999']), row('b', [])])

    const result = await findBasicDuplicate(input(), db as never)

    expect(result).toEqual({
      kind: 'weak',
      candidates: [
        { id: 'a', name: 'MARIA DE LOS ANGELES PEREZ', commercialName: 'Pinturas Maria', phone: '6649999999' },
        { id: 'b', name: 'MARIA DE LOS ANGELES PEREZ', commercialName: 'Pinturas Maria', phone: null }
      ]
    })
  })

  it('sin teléfono en la captura nunca es coincidencia fuerte', async () => {
    const db = fakeDb(['a'], [row('a', ['6641234567'])])

    const result = await findBasicDuplicate(input({ phone: undefined }), db as never)

    expect(result.kind).toBe('weak')
  })
})

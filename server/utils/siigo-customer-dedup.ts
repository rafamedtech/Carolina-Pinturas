import { Prisma, type PrismaClient } from '../../generated/prisma/client'
import type { SiigoCustomer } from '~/types/siigo'
import { basicCustomerName } from '~/utils/customerTypology'
import type { CreateCustomerInput } from './customer-validation'
import { normalizeSiigoCustomer, type SiigoCustomerApiResponse } from './siigo-customers'
import { usePrisma } from './prisma'

type DedupClient = Prisma.TransactionClient | PrismaClient

/** Máximo de coincidencias que se consultan y se muestran al usuario. */
const MAX_DUPLICATE_MATCHES = 10

/**
 * Expresión SQL del nombre normalizado de `siigo_customers.display_name`: NFD, sin marcas
 * combinantes (`\u0300-\u036f`, escape de regex de Postgres, así el texto es ASCII), mayúsculas,
 * espacios colapsados y sin el marcador « .» final.
 *
 * Es el MISMO texto del índice `siigo_customers_basic_name_idx`
 * (`supabase/migrations/*_siigo_customers_alta_basica_indices.sql`; `tests/unit/siigo-customer-dedup.test.ts`
 * verifica que coinciden). Va como literal, nunca como parámetro enlazado: con el patrón de
 * marcas como parámetro, la expresión de la consulta llevaría un `$n` dentro y no coincidiría
 * con la indexada, sobre todo en plan genérico. Cambiarla exige una
 * migración nueva que reemplace el índice. Constante fija: jamás se le concatena entrada de usuario.
 */
export const BASIC_NAME_SQL_EXPRESSION = String.raw`regexp_replace(btrim(regexp_replace(upper(regexp_replace(normalize(display_name, NFD), '[\u0300-\u036f]', '', 'g')), '[[:space:]]+', ' ', 'g')), ' [.]$', '')`

/** Mayúsculas, sin acentos y con espacios colapsados: la clave de comparación de nombres. */
export function normalizeCustomerName(value: string | null | undefined) {
  return (value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleUpperCase('es-MX')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizePhoneDigits(value: string | null | undefined) {
  return (value ?? '').replace(/\D/g, '')
}

/** Nombre comparable de un alta básica (sin el marcador de apellido vacío). */
export function basicCustomerDedupName(name: string[]) {
  return normalizeCustomerName(basicCustomerName(name))
}

export interface BasicDuplicateCandidate {
  id: string
  name: string
  commercialName: string | null
  phone: string | null
}

interface DuplicateRow {
  id: string
  displayName: string
  commercialName: string | null
  phones: Array<{ number: string | null }>
}

export type BasicDuplicateResult
  = | { kind: 'none' }
    | { kind: 'strong', customer: SiigoCustomer }
    | { kind: 'weak', candidates: BasicDuplicateCandidate[] }

/**
 * Coincidencia fuerte: mismo nombre y mismo teléfono. Coincidencia débil: solo el
 * nombre (o el nombre coincide pero falta el teléfono en alguno de los dos lados).
 */
export function isStrongDuplicate(inputPhone: string | undefined, row: DuplicateRow) {
  const wanted = normalizePhoneDigits(inputPhone)
  if (!wanted) return false
  return row.phones.some(phone => normalizePhoneDigits(phone.number) === wanted)
}

function toCandidate(row: DuplicateRow): BasicDuplicateCandidate {
  return {
    id: row.id,
    name: row.displayName,
    commercialName: row.commercialName,
    phone: row.phones.find(phone => phone.number)?.number ?? null
  }
}

/**
 * Busca clientes del alta básica (mismo RFC genérico, sin factura, activos y no
 * proveedores) con el mismo nombre normalizado. La normalización ocurre en SQL
 * (`normalize` NFD + quitar marcas combinantes + mayúsculas, sin extensiones) porque
 * `siigo_customers.display_name` conserva acentos y espacios tal como se capturó.
 * `rfc_id`, `is_customer = true`, `requires_invoice = false` y la expresión coinciden con el
 * índice parcial `siigo_customers_basic_name_idx`; sin él la consulta sigue igual, solo más lenta.
 */
export async function findBasicDuplicate(
  input: CreateCustomerInput,
  db: DedupClient = usePrisma()
): Promise<BasicDuplicateResult> {
  const wantedName = basicCustomerDedupName(input.name)
  if (!wantedName) return { kind: 'none' }

  const matches = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id::text AS id
    FROM siigo_customers
    WHERE rfc_id = ${input.rfcId}
      AND is_customer = true
      AND requires_invoice = false
      AND (active IS NULL OR active = true)
      AND ${Prisma.raw(BASIC_NAME_SQL_EXPRESSION)} = ${wantedName}
    ORDER BY created_at DESC
    LIMIT ${MAX_DUPLICATE_MATCHES}
  `
  if (!matches.length) return { kind: 'none' }

  const rows = await db.siigoCustomer.findMany({
    where: { id: { in: matches.map(match => match.id) } },
    select: {
      id: true,
      name: true,
      displayName: true,
      commercialName: true,
      phones: { select: { number: true }, orderBy: { position: 'asc' } }
    },
    orderBy: { createdAt: 'desc' }
  })
  if (!rows.length) return { kind: 'none' }

  const strong = rows.find(row => isStrongDuplicate(input.phone, row))
  if (strong) {
    // El JSON completo solo se lee de la fila que se reutiliza.
    const stored = await db.siigoCustomer.findUnique({
      where: { id: strong.id },
      select: { rawPayload: true }
    })
    const raw = (stored?.rawPayload && typeof stored.rawPayload === 'object' && !Array.isArray(stored.rawPayload)
      ? stored.rawPayload
      : {}) as Record<string, unknown>

    return {
      kind: 'strong',
      customer: normalizeSiigoCustomer({
        ...raw,
        id: strong.id,
        name: strong.name
      } as SiigoCustomerApiResponse)
    }
  }

  return { kind: 'weak', candidates: rows.map(toCandidate) }
}

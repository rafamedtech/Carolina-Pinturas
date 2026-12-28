import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import type { CustomerReservation } from '../../server/utils/siigo-customer-reservations'

type Row = CustomerReservation & Record<string, unknown>

/** Estados que cubre cada índice único parcial, leídos de la migración real (no copiados). */
function openStates(index: string) {
  const directory = resolve(process.cwd(), 'supabase/migrations')
  const file = readdirSync(directory).find(name => name.endsWith('_siigo_customer_creation_reservations.sql'))!
  const sql = readFileSync(resolve(directory, file), 'utf8')
  const predicate = sql.match(new RegExp(`CREATE UNIQUE INDEX ${index}\\s+ON [^;]+?WHERE state ([^;]+);`))?.[1]
  if (!predicate) throw new Error(`La migración no define el índice ${index}.`)
  return [...predicate.matchAll(/'(\w+)'/g)].map(match => match[1]!)
}

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === 'OR') return (expected as Array<Record<string, unknown>>).some(option => matches(row, option))
    const value = row[key]
    if (expected === null || typeof expected !== 'object') return value === expected
    const filter = expected as { in?: unknown[], not?: unknown, lte?: Date }
    if (filter.in) return filter.in.includes(value)
    if (filter.lte) return (value as Date) <= filter.lte
    if ('not' in filter) return value !== filter.not
    throw new Error(`Filtro no soportado por el doble: ${JSON.stringify(expected)}`)
  })
}

/**
 * Doble de `prisma.siigoCustomerCreationReservation` con los índices únicos parciales de
 * la migración. Las transacciones se serializan y revierten; la concurrencia real de
 * PostgreSQL se prueba en tests/integration/customer-reservations.integration.ts.
 */
export function memoryReservations() {
  const nameStates = openStates('siigo_customer_reservations_open_name')
  const userStates = openStates('siigo_customer_reservations_open_user')
  const rows: Row[] = []
  let queue: Promise<unknown> = Promise.resolve()

  const table = {
    async createManyAndReturn({ data }: { data: Array<Partial<Row>> }) {
      return data.flatMap((item) => {
        const row = { id: randomUUID(), state: 'pending', siigoCustomerId: null, ...item } as Row
        const conflict = rows.some(other =>
          (other.nameKey === row.nameKey && nameStates.includes(other.state) && nameStates.includes(row.state))
          || (other.userEmail === row.userEmail && userStates.includes(other.state) && userStates.includes(row.state)))
        if (conflict) return []
        rows.push(row)
        return [{ ...row }]
      })
    },
    async findMany({ where }: { where: Record<string, unknown> }) {
      return rows.filter(row => matches(row, where)).map(row => ({ ...row }))
    },
    async updateMany({ where, data }: { where: Record<string, unknown>, data: Partial<Row> }) {
      const found = rows.filter(row => matches(row, where))
      for (const row of found) Object.assign(row, data)
      return { count: found.length }
    }
  }

  function transaction<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(async () => {
      const before = rows.map(row => ({ ...row }))
      try {
        return await run()
      } catch (error) {
        rows.splice(0, rows.length, ...before)
        throw error
      }
    })
    queue = result.catch(() => undefined)
    return result
  }

  return {
    rows,
    transaction,
    db: { siigoCustomerCreationReservation: table } as never,
    open: () => rows.filter(row => ['pending', 'posted'].includes(row.state))
  }
}

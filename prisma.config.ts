import 'dotenv/config'
import { defineConfig } from 'prisma/config'

export default defineConfig({
  schema: 'prisma/schema.prisma',
  // Respaldo de CVR-22.1 (fase 3b): sin esto Prisma lo ve como tabla sobrante y propone borrarlo.
  experimental: { externalTables: true },
  tables: { external: ['public._backup_cvr_sales_orders_22_1'] },
  datasource: {
    url: process.env.DIRECT_URL
      || process.env.DATABASE_URL
      || 'postgresql://postgres:postgres@127.0.0.1:55322/postgres'
  }
})

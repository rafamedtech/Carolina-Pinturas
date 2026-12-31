# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Internal admin panel for Carolina Pinturas (Siigo México dealer). Nuxt 4 + Nuxt UI 4 SSR app. **Siigo is the source of truth for products and customers** (server-side only; products are mirrored to `siigo_products`, product writes (admin) and customer create/update (order-entry roles) go back to Siigo); **internal orders live in PostgreSQL/Supabase via Prisma** with full historical snapshots. Siigo México has no orders resource — creating/changing an order only writes to Postgres. Siigo invoices and payment receipts are created only through their explicit routes and only when `NUXT_SIIGO_INVOICE_WRITES_ENABLED` (invoices, `siigo-invoices.ts`) / `NUXT_SIIGO_FISCAL_WRITES_ENABLED` (receipts, `siigo-vouchers.ts`) allow it; both default to `false`.

**Code maps:** read `docs/CODEMAPS/` (routes with role guards, pages, models, integrations, tables read by CVRTRANSPORT) before exploring the code.

Spanish is the product language: routes, DB fields, roles, and user-facing strings are Spanish. Match that when adding code.

## Commands

```bash
bun run dev            # dev server (sets --max-http-header-size for large Supabase auth cookies)
bun run build          # prisma generate + nuxt build
bun run lint           # eslint, --max-warnings 0
bun run lint:fix
bun run check       # nuxt typecheck (vue-tsc); `typecheck` is an alias
bun run test        # vitest run — never `bun test`
```

CI (`.github/workflows/ci.yml`) runs `lint`, `check`, `test` (unit) and `build`. `db-migrate.yml` applies migrations only after `ci` passed for the same files (`scripts/ci-gate.sh`). The `test:*-db` suites are not in CI. Full local verification: `bun run db:validate && bun run test && bun run lint && bun run check && bun run build`.

### Database

Local Supabase runs on ports **55320–55329** (non-default, to coexist with other Supabase projects). Studio: `http://127.0.0.1:55323`.

```bash
bun run db:start / db:stop / db:reset
bun run db:generate    # prisma generate → output at generated/prisma
bun run db:validate    # prisma validate
bun run db:drift       # diff datasource vs schema.prisma, fails on drift
bun run db:lint        # supabase db lint --local
```

**Do NOT use `prisma migrate dev`.** SQL migrations in `supabase/migrations` are the source of truth for the schema; `prisma/schema.prisma` defines the app model. Create migrations with `supabase migration new <name>`, then keep both in sync and verify with `db:validate` + `db:drift`.

## Architecture

### Auth (Supabase Auth, two layers)

- **Server** `server/utils/supabase.ts` → `getVerifiedSupabaseClaims()` verifies the Supabase JWT from cookies (uses `@supabase/ssr` `createServerClient` with `encode: 'tokens-only'`). `server/middleware/supabase-session.ts` runs it on every request to refresh session cookies.
- **App identity** `server/utils/auth.ts`: `getAppSession()` maps the verified `claims.sub` to a row in `public.app_users` (Prisma `AppUser`). Inactive users or unknown roles throw 403. Use `requireUser(event)` / `requireRole(event, roles)` to gate every server route.
- **Client** `app/middleware/auth.global.ts` + `useAuth()` composable guard page navigation. `/lista-precios` is fully public (bypasses both middlewares).
- Public sign-up is disabled; users are created in Supabase dashboard and get an `app_users` row (default role `vendedor`).

### Roles & access control — `app/utils/roleAccess.ts`

Six roles: `admin`, `mostrador`, `vendedor`, `repartidor`, `igualaciones`, `consulta` (read-only across modules; `requireRole` lets it through on GET/HEAD for data routes). This file is the single source of role→permission logic (who can create orders, which order statuses each role may set/edit, per-role home path, per-role path access). **Change permissions here, not scattered across components/routes.** Server routes must independently enforce with `requireRole` — client checks are UX only.

### Siigo integration — `server/utils/siigo.ts`

Pure logic (HTTP client, errors, normalizers, invoice builder) comes from `@rafamedtech/nuxt-shared/siigo-mexico`; the `server/utils/siigo*.ts` files configure and re-export it.

OAuth token fetched server-side only, cached in module memory (~23h), never exposed to the browser. `siigoConfigured()` gates every Siigo route; when unconfigured the UI shows an explicit connection state instead of mock data. Uses Siigo México contract: `https://api.siigo.mx`, `SiigoAPI-Application-Id` header (default `CarolinaPinturas`).

### Orders — Prisma models in `prisma/schema.prisma`

On save, the server **re-fetches the customer from Siigo and reads every product from the local catalog (`getStoredProducts`)** rather than trusting the browser payload; it does not rewrite the products (only `fillProductAccountGroups` completes a missing product line, in one query). It then stores immutable snapshots: `SiigoProduct` keeps queryable columns with prices/taxes/warehouses normalized into related tables; `raw_payload` keeps the full Siigo JSON for forward-compat; each order line snapshots code/name/unit/price/tax/payload as they were at creation. Every status change records timestamp, user, role, and optional note (`SalesOrderStatusHistory`). Order statuses are DB-driven (`order_statuses` table / `OrderStatus` model).

### Layout

- `app/` — Nuxt app: `pages/` (file routes, Spanish paths), `components/` (grouped by feature: `orders/`, `prices/`, `customers/`, `home/`, `inbox/`, `settings/`), `composables/` (`useAuth`, `useOrderDraft`, catalog composables), `utils/` (role/status/auth helpers).
- `server/` — `api/` (h3 route handlers, verb-suffixed files), `middleware/`, `utils/` (prisma client, siigo, auth, validation).
- `generated/prisma/` — generated client (gitignored, regenerated by `db:generate`/`postinstall`).

## Conventions

- **Package manager: Bun ≥ 1.5** (`engines.bun`, `bun.lock`). Node 22 still runs nuxt, eslint, prisma and vitest.
- **Tests: `bun run test` (Vitest), never `bun test`.** `bun test` starts Bun's own runner, which cannot run these `@nuxt/test-utils` suites.
- **Do not use `bun fmt`:** it conflicts with the ESLint style rules and breaks multi-statement Vue handlers (`@click="a(); b()"`). `bun run lint` stays the source of truth for style.
- Bun skips versions published less than a day ago (`bunfig.toml`); list fresh releases in `minimumReleaseAgeExcludes`.
- ESLint stylistic config: no comma-dangle, 1tbs brace style (`nuxt.config.ts`).
- Never expose secrets as `NUXT_PUBLIC_*`: no `sb_secret_`/`service_role` keys, no Postgres URLs. `server/utils/supabase.ts` actively rejects a `sb_secret_` publishable key. Siigo credentials and `DATABASE_URL`/`DIRECT_URL` are server-only.
- `DATABASE_URL` uses the Supabase Transaction Pooler (6543); `DIRECT_URL` uses direct/Session Pooler (5432) for schema commands (prisma.config.ts reads `DIRECT_URL` first).
- Operations that create/modify/void fiscal documents are intentionally disabled until the Siigo contract is validated in a safe test environment.

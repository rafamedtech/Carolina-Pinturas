#!/usr/bin/env node
// Hook PreToolUse (Claude Code y Codex) para el Supabase MCP local `carolina-local`.
//
// El endpoint local (`http://127.0.0.1:55321/mcp`) no tiene autenticación y
// no respeta `read_only=true`: sigue ofreciendo `execute_sql` y
// `apply_migration`. Este hook deja pasar solo herramientas de metadatos y
// rechaza (exit 2) cualquier otra. SQL y migraciones van por los scripts del
// repo (`supabase migration new`, `bun run db:reset:local`) con autorización.

import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const ALLOWED_TOOLS = new Set(['list_tables', 'list_migrations'])
export const SERVER = /^mcp__.*carolina[-_]local.*__/i

export function blockReason(tool) {
  if (typeof tool !== 'string' || !SERVER.test(tool)) return null
  const parts = tool.split('__')
  if (parts.length === 3 && ALLOWED_TOOLS.has(parts[2])) return null
  return `carolina-local solo admite ${[...ALLOWED_TOOLS].join(' y ')}. Para SQL o migraciones usa los scripts del repo contra la instancia local y pide autorización al usuario.`
}

const invokedDirectly = Boolean(process.argv[1])
  && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  try {
    const { tool_name: tool } = JSON.parse(readFileSync(0, 'utf8'))
    const reason = blockReason(tool)
    if (reason) {
      console.error(reason)
      process.exitCode = 2
    }
  } catch {
    console.error('La comprobación de herramientas de carolina-local falló. Revisa el hook antes de continuar.')
    process.exitCode = 2
  }
}

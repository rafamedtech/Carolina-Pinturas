import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ALLOWED_TOOLS, blockReason } from '../../.claude/scripts/mcp-carolina-guard.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const hook = fileURLToPath(new URL('../../.claude/scripts/mcp-carolina-guard.mjs', import.meta.url))
const read = (path: string) => readFileSync(new URL(path, `file://${root}`), 'utf8')

// Herramientas que publica el Supabase MCP local (`tools/list`, Supabase CLI 2.95).
const LOCAL_TOOLS = [
  'apply_migration',
  'execute_sql',
  'generate_typescript_types',
  'get_advisors',
  'get_logs',
  'get_project_url',
  'get_publishable_keys',
  'list_extensions',
  'list_migrations',
  'list_tables',
  'search_docs'
]

function runHook(tool: string) {
  return spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_name: tool, tool_input: {} }),
    encoding: 'utf8'
  })
}

describe('mcp-carolina-guard', () => {
  it('allows only metadata tools', () => {
    expect([...ALLOWED_TOOLS].sort()).toEqual(['list_migrations', 'list_tables'])
    for (const tool of ['list_tables', 'list_migrations']) {
      expect(runHook(`mcp__carolina-local__${tool}`).status).toBe(0)
    }
  })

  it('blocks every other local tool, without executing it', () => {
    for (const tool of LOCAL_TOOLS.filter(name => !ALLOWED_TOOLS.has(name))) {
      const result = runHook(`mcp__carolina-local__${tool}`)
      expect(result.status, tool).toBe(2)
      expect(result.stderr).toMatch(/carolina-local solo admite/)
    }
  })

  it('covers alias variants and malformed names', () => {
    expect(blockReason('mcp__carolina_local__execute_sql')).toBeTruthy()
    expect(blockReason('mcp__Carolina-Local__apply_migration')).toBeTruthy()
    expect(blockReason('mcp__carolina-local__list_tables__extra')).toBeTruthy()
    expect(blockReason('mcp__claude_ai_Notion__notion-fetch')).toBeNull()
  })

  it('fails closed on invalid input', () => {
    const result = spawnSync(process.execPath, [hook], { input: 'no-json', encoding: 'utf8' })
    expect(result.status).toBe(2)
  })
})

describe('carolina-local configuration', () => {
  const mcp = JSON.parse(read('.mcp.json')) as { mcpServers: Record<string, { type: string, url: string }> }
  const codex = read('.codex/config.toml')
  const settings = JSON.parse(read('.claude/settings.json')) as {
    permissions: { allow: string[], deny: string[] }
    hooks: { PreToolUse: { matcher: string }[] }
  }
  const codexHooks = JSON.parse(read('.codex/hooks.json')) as { hooks: { PreToolUse: { matcher: string }[] } }

  it('registers only the local alias in both clients, pointing to the repo ports', () => {
    expect(Object.keys(mcp.mcpServers)).toEqual(['carolina-local'])
    const claudeUrl = new URL(mcp.mcpServers['carolina-local']!.url)
    expect(mcp.mcpServers['carolina-local']!.type).toBe('http')

    const servers = [...codex.matchAll(/^\[mcp_servers\.([^\]]+)\]$/gm)].map(match => match[1])
    expect(servers).toEqual(['carolina-local'])
    const codexUrl = new URL(codex.match(/^url = "([^"]+)"$/m)![1]!)

    for (const url of [claudeUrl, codexUrl]) {
      expect(['127.0.0.1', 'localhost']).toContain(url.hostname)
      expect(Number(url.port)).toBeGreaterThanOrEqual(55320)
      expect(Number(url.port)).toBeLessThanOrEqual(55329)
      expect(url.pathname).toBe('/mcp')
      expect(url.searchParams.get('features')).toBe('database')
    }
    expect(codexUrl.href).toBe(claudeUrl.href)
  })

  it('limits Codex to the allowed tools', () => {
    const enabled = JSON.parse(codex.match(/^enabled_tools = (\[.*\])$/m)![1]!) as string[]
    expect(enabled.sort()).toEqual([...ALLOWED_TOOLS].sort())
  })

  it('limits Claude Code permissions to the allowed tools', () => {
    const allowed = settings.permissions.allow.filter(rule => rule.startsWith('mcp__carolina-local__'))
    expect(allowed.map(rule => rule.split('__')[2]).sort()).toEqual([...ALLOWED_TOOLS].sort())
    for (const tool of LOCAL_TOOLS.filter(name => !ALLOWED_TOOLS.has(name))) {
      expect(settings.permissions.deny).toContain(`mcp__carolina-local__${tool}`)
    }
  })

  it('routes every carolina-local tool through the hook in both clients', () => {
    for (const { hooks } of [settings, codexHooks]) {
      const matchers = hooks.PreToolUse.map(entry => new RegExp(entry.matcher))
      for (const tool of LOCAL_TOOLS) {
        expect(matchers.some(matcher => matcher.test(`mcp__carolina-local__${tool}`)), tool).toBe(true)
      }
      expect(matchers.some(matcher => matcher.test('mcp__carolina_local__execute_sql'))).toBe(true)
    }
  })
})

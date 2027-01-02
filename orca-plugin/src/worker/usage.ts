// Counts which tools agents actually use, from `agent.tool.after` (observe only).
// Only a tool name, its kind and the agent kind are kept: never the input or output,
// except that for the Skill tool the skill's name (a short identifier) replaces the
// generic "Skill" name.
import type { UsageRow } from '../model'

export interface UsageStore {
  since: number
  rows: UsageRow[]
}

export const MAX_ROWS = 500
const NAME = /^[A-Za-z0-9_.:@/-]{1,120}$/

export function emptyUsage(now: number): UsageStore {
  return { since: now, rows: [] }
}

export function readUsage(value: unknown, now: number): UsageStore {
  if (!value || typeof value !== 'object') return emptyUsage(now)
  const v = value as { since?: unknown; rows?: unknown }
  const rows = Array.isArray(v.rows)
    ? v.rows.filter(
        (r): r is UsageRow =>
          !!r &&
          typeof r === 'object' &&
          typeof (r as UsageRow).name === 'string' &&
          typeof (r as UsageRow).count === 'number' &&
          Array.isArray((r as UsageRow).agents)
      )
    : []
  return { since: typeof v.since === 'number' ? v.since : now, rows }
}

/** The name and kind to count for one tool call, or null to skip it. */
export function classify(tool: string, input: unknown): { name: string; kind: UsageRow['kind'] } | null {
  if (typeof tool !== 'string' || !tool) return null
  if (/^skill$/i.test(tool)) {
    const skill =
      input && typeof input === 'object' ? (input as Record<string, unknown>).skill : undefined
    if (typeof skill === 'string' && NAME.test(skill)) return { name: skill, kind: 'skill' }
    return { name: 'Skill', kind: 'skill' }
  }
  const name = tool.slice(0, 120)
  if (!NAME.test(name)) return null
  return { name, kind: /^mcp__/i.test(name) ? 'mcp' : 'tool' }
}

/** The MCP server part of an `mcp__server__tool` name. */
export function mcpServer(name: string): string {
  return /^mcp__(.+?)__/i.exec(name)?.[1] ?? ''
}

export function record(store: UsageStore, tool: string, input: unknown, agent: string, now: number): boolean {
  const hit = classify(tool, input)
  if (!hit) return false
  const who = typeof agent === 'string' && NAME.test(agent) ? agent : 'unknown'
  let row = store.rows.find((r) => r.name === hit.name && r.kind === hit.kind)
  if (!row) {
    // A full table drops its least used, oldest row, so a new name is always counted.
    if (store.rows.length >= MAX_ROWS) {
      store.rows.sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)
      store.rows.length = MAX_ROWS - 1
    }
    row = { name: hit.name, kind: hit.kind, count: 0, agents: [], lastAt: 0 }
    store.rows.push(row)
  }
  row.count += 1
  row.lastAt = now
  if (!row.agents.includes(who) && row.agents.length < 20) row.agents.push(who)
  return true
}

// Synthetic data for tests, checks and screenshots. No real bot names, items or plans.
import type { Snapshot } from './model'
import { build, type Raw } from './worker/build'

export const NOW = Date.UTC(2026, 11, 16, 9, 0, 0)
const H = 3_600_000
const D = 24 * H
export const BOT_A = '11111111-1111-4111-8111-111111111111'
export const BOT_B = '22222222-2222-4222-8222-222222222222'

export function sampleRaw(now = NOW): Raw {
  const iso = (t: number) => new Date(t).toISOString()
  return {
    now,
    orca: {
      ok: true,
      error: '',
      bots: [
        { id: BOT_A, name: 'Alpha', agent: 'claude', paused: false },
        { id: BOT_B, name: 'Beta', agent: 'codex', paused: true }
      ],
      items: {
        [BOT_A]: [
          { number: 101, title: 'Pick a colour for the report', status: 'needs_you', question: { text: 'Blue or green?', at: now - 2 * H }, wait: null, lastActivityAt: now - 2 * H, closedAt: 0 },
          { number: 102, title: 'Build the export', status: 'in_progress', question: null, wait: null, lastActivityAt: now - 30 * H, closedAt: 0 },
          { number: 103, title: 'Ship the fix', status: 'done', question: null, wait: null, lastActivityAt: now - D, closedAt: now - D },
          { number: 104, title: 'Write the guide', status: 'done', question: null, wait: null, lastActivityAt: now - 2 * D, closedAt: now - 2 * D }
        ],
        [BOT_B]: [
          { number: 201, title: 'Wait for the vendor', status: 'waiting', question: null, wait: { text: 'vendor reply', at: now - 4 * D }, lastActivityAt: now - 4 * D, closedAt: 0 },
          { number: 202, title: 'Plan next week', status: 'planned', question: null, wait: null, lastActivityAt: now - H, closedAt: 0 }
        ]
      }
    },
    mistakes: {
      available: true,
      records: [
        { v: 1, id: 'm-1', at: iso(now - D), kind: 'logged', bot: { id: BOT_A, name: 'Alpha' }, severity: 'medium', cause: 'skipped-verification', what: 'Reported done before the tests ran' },
        { v: 1, id: 'm-2', at: iso(now - 3 * D), kind: 'logged', bot: { id: BOT_A, name: 'Alpha' }, severity: 'high', cause: 'skipped-verification', what: 'Missed a failing check' },
        { v: 1, id: 'm-3', at: iso(now - 8 * D), kind: 'logged', bot: { id: BOT_B, name: 'Beta' }, severity: 'low', cause: 'misread-request', what: 'Built the wrong page' },
        { v: 1, id: 'm-4', at: iso(now - 2 * D), kind: 'logged', bot: { id: BOT_B, name: 'Beta' }, severity: 'low', cause: 'environment', what: 'Network was down' },
        { v: 1, id: 'm-5', at: iso(now - 2 * D), kind: 'logged', bot: { id: BOT_B, name: 'Beta' }, severity: 'low', cause: 'other', what: 'Withdrawn one' },
        { v: 1, id: 'c-1', at: iso(now - D), kind: 'withdrawn', ref: 'm-5' }
      ]
    },
    proofs: { available: true, records: [{ v: 1, id: 'p-1', at: iso(now - D), kind: 'test', item: '#103', ref: 'tests passed', bot: { id: BOT_A, name: 'Alpha' } }] },
    tasks: {
      dir: 'C:\\tasks',
      available: true,
      plans: [
        { workspace: 'demo-app', name: 'export.md', source: '# Export\nStatus: Doing\n\n## Steps\n✅ Read the data\n🔄 Write the file ~2h\n⬜ Add tests\n', modifiedAt: now - 2 * H },
        { workspace: 'docs-site', name: 'guide.md', source: '# Guide\nStatus: Done\n\n- [done] Draft\n- [done] Review\n```\n⬜ not a step\n```\n', modifiedAt: now - 5 * D },
        { workspace: 'docs-site', name: 'api.md', source: '# API\nStatus: In review\n\n- [done] Outline\n- [todo] Examples\n', modifiedAt: now - D }
      ]
    },
    workspaces: [
      { id: 'ws-1', name: 'demo-app', path: 'C:/work/demo-app', state: 'working', lastActivityAt: now - 60_000 },
      { id: 'ws-2', name: 'docs', path: 'C:/work/docs-site', state: 'permission', lastActivityAt: now - 120_000 },
      { id: 'ws-3', name: 'idle', path: 'C:/work/idle', state: 'inactive', lastActivityAt: 0 }
    ],
    sessions: {
      available: true,
      list: [
        { workspaceId: 'ws-1', messageCount: 40, totalTokens: 120_000 },
        { workspaceId: 'ws-1', messageCount: 10, totalTokens: 30_000 },
        { workspaceId: 'ws-2', messageCount: 5, totalTokens: 8_000 },
        { workspaceId: null, messageCount: 2, totalTokens: 1_000 }
      ]
    },
    usage: {
      since: now - 3 * D,
      rows: [
        { name: 'mcp__chrome-devtools__take_screenshot', kind: 'mcp', count: 12, agents: ['claude'], lastAt: now - 5 * 60_000 },
        { name: 'Bash', kind: 'tool', count: 340, agents: ['claude', 'codex'], lastAt: now - 60_000 },
        { name: 'task-plan', kind: 'skill', count: 4, agents: ['claude'], lastAt: now - H }
      ]
    },
    appPath: ''
  }
}

export function sampleSnapshot(now = NOW): Snapshot {
  return build(sampleRaw(now))
}

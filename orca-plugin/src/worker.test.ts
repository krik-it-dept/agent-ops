// Runs the worker over a mock host with injected inputs: no real Orca, files or Agent Ops data.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { BOT_A, BOT_B, NOW, sampleRaw } from './fixtures'
import { statusText } from './model'
import { REFRESH_THROTTLE_MS, start, USAGE_KEY, type Deps } from './worker'
import { build, fit, keepUnread, LAST_RESORT_ROWS, MAX_PLANS, MAX_STEPS, planDetail, PUSH_LIMIT, snapshotBytes } from './worker/build'
import { parsePlan } from './worker/plans'
import { classify, emptyUsage, MAX_ROWS, record } from './worker/usage'

function fakeModule(deps: Partial<Deps> = {}) {
  let stop: (() => Promise<void>) | null = null
  const launched: string[] = []
  const full: Deps = {
    runner: async () => {
      throw new Error('the real orca must not run in tests')
    },
    now: () => NOW,
    collect: async (_orca, _runner, usage) => ({ ...sampleRaw(), usage }),
    launch: (p) => {
      launched.push(p)
    },
    findApp: () => 'C:\\Programs\\AgentOps\\agent-ops.exe',
    readPlan: async (key) => {
      const p = sampleRaw().tasks.plans.find((x) => `${x.workspace}/${x.name}` === key)
      return p ? p.source : null
    },
    ...deps
  }
  return {
    launched,
    module: {
      default: (orca: OrcaWorkerApi) => {
        stop = start(orca, full)
      },
      deactivate: async () => stop?.()
    }
  }
}

test('builds needs-you, stuck and bots from Orca items', () => {
  const s = build(sampleRaw())
  assert.deepEqual(
    s.needsYou.map((r) => [r.number, r.detail]),
    [[101, 'Blue or green?']]
  )
  assert.deepEqual(s.stuck.map((r) => r.number).sort(), [102, 201])
  assert.deepEqual(s.bots.map((b) => b.name), ['Alpha', 'Beta'])
  const alpha = s.bots[0]!
  assert.equal(alpha.items.length, 2)
  assert.equal(alpha.items[0]!.status, 'needs_you')
  // A paused bot is quiet on purpose.
  const paused = sampleRaw()
  paused.orca.bots[0]!.paused = true
  assert.deepEqual(build(paused).stuck.map((r) => r.number), [201])
  assert.equal(statusText(s), '1 need you · 2 stuck')
})

test('groups mistakes by cause, drops withdrawn ones and flags recurring', () => {
  const p = build(sampleRaw()).problems
  const skipped = p.causes.find((c) => c.cause === 'skipped-verification')!
  // Calendar weeks from Monday, like the app: Sunday's mistake is last week, not this week.
  assert.equal(skipped.week, 1)
  assert.equal(skipped.lastWeek, 1)
  assert.equal(skipped.recurring, true)
  assert.equal(p.causes.find((c) => c.cause === 'environment')!.recurring, false)
  assert.equal(p.causes.some((c) => c.cause === 'other'), false)
  assert.equal(p.causes.find((c) => c.cause === 'misread-request')!.lastWeek, 1)
  assert.deepEqual(p.doneWithoutProof.map((r) => r.number), [104])
})

test("one bot's proof does not cover another bot's item with the same number", () => {
  const raw = sampleRaw()
  raw.orca.items[BOT_B]!.push({ number: 103, title: 'Other bot, same number', status: 'done', question: null, wait: null, lastActivityAt: NOW - 86_400_000, closedAt: NOW - 86_400_000 })
  const flagged = build(raw).problems.doneWithoutProof.map((r) => `${r.bot}#${r.number}`)
  assert.equal(flagged.includes('Beta#103'), true)
  assert.equal(flagged.includes('Alpha#103'), false)
})

test('a failed launch is reported, not thrown', async () => {
  const { module } = fakeModule({ launch: () => Promise.reject(new Error('ENOENT')) })
  const worker = await mountWorker(module, { host: mockHost({ results: { 'statusBar.update': { ok: true } } }) })
  const r = await worker.request('agentops.open')
  assert.equal(r.opened, false)
  await worker.deactivate()
})

test('says so when Agent Ops is not found, and starts nothing', async () => {
  const { module, launched } = fakeModule({ findApp: () => '' })
  const worker = await mountWorker(module, { host: mockHost({ results: { 'statusBar.update': { ok: true } } }) })
  const r = await worker.request('agentops.open')
  assert.equal(r.opened, false)
  assert.match(r.reason, /not found on this PC/)
  assert.deepEqual(launched, [])
  await worker.deactivate()
})

test('a bot that cannot be read keeps its last rows, with their age', () => {
  const last = build(sampleRaw())
  const raw = sampleRaw(NOW + 60_000)
  raw.orca.bots[0]!.unread = 'Orca refused: locked'
  delete raw.orca.items[BOT_A]
  const next = keepUnread(build(raw), last)
  const alpha = next.bots.find((b) => b.id === BOT_A)!
  assert.deepEqual(alpha.unread, { checkedAt: NOW, error: 'Orca refused: locked' })
  assert.equal(alpha.items.length, 2)
  assert.deepEqual(next.counts, last.counts)
  // Still unread: the age stays that of the last good read.
  const again = keepUnread(build(raw), next)
  assert.equal(again.bots.find((b) => b.id === BOT_A)!.unread!.checkedAt, NOW)
  assert.deepEqual(again.counts, last.counts)
  // With nothing to keep, the bot is shown without rows.
  assert.equal(keepUnread(build(raw), null).bots.find((b) => b.id === BOT_A)!.unread!.checkedAt, 0)
})

test('shows nothing for done-without-proof when there is no proof log', () => {
  const raw = sampleRaw()
  raw.proofs = { available: false, records: [] }
  assert.deepEqual(build(raw).problems.doneWithoutProof, [])
})

test('lists the open plans newest first, counts the rest, and matches workspaces by folder name', () => {
  const s = build(sampleRaw())
  assert.deepEqual(s.tasks.counts, { total: 3, open: 2, closed: 1, shown: 2, unread: 0 })
  assert.deepEqual(s.tasks.plans.map((p) => p.name), ['export', 'api'])
  const exp = s.tasks.plans[0]!
  assert.equal(exp.label, 'Doing')
  assert.equal(exp.done, 1)
  assert.equal(exp.total, 3)
  assert.equal(exp.workspaceId, 'ws-1')
  assert.equal(exp.modifiedAt, NOW - 2 * 3_600_000)
  assert.equal(s.tasks.plans[1]!.workspaceId, 'ws-2')
  // The snapshot carries no steps: the panel asks for them with plan.steps.
  assert.equal('steps' in exp, false)
  assert.equal(parsePlan('Status: Blocked\n\u274C stuck step <!-- Executors: Claude -->').steps[0]!.text, 'stuck step')
})

test('caps the plan steps of plan.steps', () => {
  const detail = planDetail(Array.from({ length: 200 }, (_, i) => `\u2B1C step ${i}`).join('\n'))
  assert.equal(detail.total, 200)
  assert.equal(detail.steps.length, MAX_STEPS)
})

/** A folder like the owner's: many plans, most with long step lists, a third of them closed. */
function bigRaw(count: number) {
  const raw = sampleRaw()
  raw.tasks.plans = Array.from({ length: count }, (_, i) => ({
    workspace: `project-${i % 7}`,
    name: `2026-01-01-plan-number-${i}.md`,
    source: `# Plan ${i}\nStatus: ${i % 3 === 0 ? 'Done' : 'Doing'}\n\n${Array.from({ length: 150 }, (_, n) => `- [${n < 40 ? 'done' : 'todo'}] Step ${n} of plan ${i}: ${'a long sentence about the work '.repeat(8)}`).join('\n')}\n`,
    modifiedAt: NOW - i * 60_000
  }))
  return raw
}

test('a snapshot of 1000 plans stays under the 256 KiB push limit', () => {
  const s = fit(build(bigRaw(1000)))
  assert.equal(s.tasks.counts.total, 1000)
  assert.equal(s.tasks.counts.open + s.tasks.counts.closed, 1000)
  assert.equal(s.tasks.plans.length, MAX_PLANS)
  assert.equal(s.tasks.counts.shown, MAX_PLANS)
  assert.ok(snapshotBytes(s) < PUSH_LIMIT, `snapshot is ${snapshotBytes(s)} bytes`)
  // Newest open plans: plan 0 is closed, plan 1 is the newest open one.
  assert.equal(s.tasks.plans[0]!.name, '2026-01-01-plan-number-1')
})

test('fit trims a snapshot that is still too big, and leaves a small one alone', () => {
  const small = build(sampleRaw())
  assert.equal(fit(small), small)
  const s = build(sampleRaw())
  s.tasks.plans = Array.from({ length: 2000 }, (_, i) => ({ ...s.tasks.plans[0]!, key: `w/${i}.md`, name: `plan-${i}` }))
  const trimmed = fit(s, 20_000)
  assert.ok(snapshotBytes(trimmed) <= 20_000)
  assert.equal(trimmed.tasks.counts.shown, trimmed.tasks.plans.length)
  assert.equal(s.tasks.plans.length, 2000)
})

test('every push the worker sends stays under the limit, and plan.steps answers on demand', async () => {
  const { module } = fakeModule({ collect: async (_o, _r, usage) => ({ ...bigRaw(1000), usage }) })
  const worker = await mountWorker(module, { host: mockHost({ results: { 'statusBar.update': { ok: true } } }) })
  const answer = await worker.request('snapshot.get')
  assert.ok(snapshotBytes(answer) < PUSH_LIMIT)
  await worker.request('snapshot.refresh')
  const pushes = worker.posts.filter((p) => p.event === 'snapshot.changed')
  assert.ok(pushes.length >= 1)
  for (const p of pushes) assert.ok(snapshotBytes(p.payload) < PUSH_LIMIT, `push is ${snapshotBytes(p.payload)} bytes`)
  await worker.deactivate()
})

test('plan.steps reads a listed plan and refuses any other key', async () => {
  const asked: unknown[] = []
  const { module } = fakeModule({
    readPlan: async (key) => {
      asked.push(key)
      return sampleRaw().tasks.plans.find((x) => `${x.workspace}/${x.name}` === key)?.source ?? null
    }
  })
  const worker = await mountWorker(module, { host: mockHost({ results: { 'statusBar.update': { ok: true } } }) })
  await worker.request('snapshot.get')
  const d = await worker.request('plan.steps', { key: 'demo-app/export.md' })
  assert.equal(d.total, 3)
  assert.equal(d.steps[1]!.text, 'Write the file')
  // docs-site/guide.md exists but is closed, so the listing did not show it: refused without a file read.
  for (const key of ['docs-site/guide.md', '../secret.md', 'demo-app/nothing.md'])
    await assert.rejects(() => worker.request('plan.steps', { key }))
  assert.deepEqual(asked, ['demo-app/export.md'])
  await worker.deactivate()
})

test('fit caps needs-you, stuck, live and bots as a last resort and warns', () => {
  const s = build(sampleRaw())
  const row = s.needsYou[0]!
  s.needsYou = Array.from({ length: 400 }, (_, i) => ({ ...row, number: i, detail: 'x'.repeat(500) }))
  s.stuck = s.needsYou.slice()
  s.counts = { needsYou: s.needsYou.length, stuck: s.stuck.length }
  s.live = Array.from({ length: 400 }, (_, i) => ({ id: `w${i}`, name: 'y'.repeat(500), state: 'working', lastActivityAt: 0 }))
  const warnings: string[] = []
  const t = fit(s, 50_000, (m) => warnings.push(m))
  assert.equal(t.needsYou.length, LAST_RESORT_ROWS)
  assert.equal(t.stuck.length, LAST_RESORT_ROWS)
  assert.equal(t.live.length, LAST_RESORT_ROWS)
  // The lists are capped, the totals are not: the status bar and badges keep the real numbers.
  assert.deepEqual(t.counts, { needsYou: 400, stuck: 400 })
  assert.equal(statusText(t), '400 need you \u00B7 400 stuck')
  assert.ok(warnings.length >= 1)
  assert.ok(warnings.every((w) => /is (still )?\d+ bytes/.test(w)), warnings.join(' | '))
  assert.equal(s.needsYou.length, 400)
  // Within budget: no cap and no warning.
  const quiet: string[] = []
  fit(build(sampleRaw()), 50_000, (m) => quiet.push(m))
  assert.deepEqual(quiet, [])
})
test('fit sends only the counts, with a notice, when the last resort is still over the push limit', () => {
  const s = build(sampleRaw())
  const row = s.needsYou[0]!
  s.needsYou = Array.from({ length: 400 }, (_, i) => ({ ...row, number: i, detail: 'x'.repeat(20_000) }))
  s.counts = { needsYou: 400, stuck: 0 }
  const warnings: string[] = []
  const t = fit(s, 50_000, (m) => warnings.push(m))
  assert.ok(snapshotBytes(t) < PUSH_LIMIT, `snapshot is ${snapshotBytes(t)} bytes`)
  assert.deepEqual(t.needsYou, [])
  assert.deepEqual(t.counts, { needsYou: 400, stuck: 0 })
  assert.match(t.notice ?? '', /only the counts are shown/)
  assert.ok(warnings.some((w) => /over the push limit/.test(w)))
  assert.equal(build(sampleRaw()).notice, undefined)
})

test('sums tokens per workspace and lists live workspaces', () => {
  const s = build(sampleRaw())
  assert.equal(s.tokens.total, 159_000)
  assert.equal(s.tokens.rows[0]!.workspace, 'demo-app')
  assert.equal(s.tokens.rows[0]!.tokens, 150_000)
  assert.deepEqual(s.live.map((w) => w.id), ['ws-2', 'ws-1'])
})

test('still counts a new tool when the usage table is full', () => {
  const u = emptyUsage(NOW)
  for (let i = 0; i < MAX_ROWS; i++) assert.equal(record(u, `tool_${i}`, {}, 'claude', NOW + i), true)
  record(u, 'tool_7', {}, 'claude', NOW)
  assert.equal(record(u, 'brand_new_skill_tool', {}, 'claude', NOW + 9999), true)
  assert.equal(u.rows.length, MAX_ROWS)
  const added = u.rows.find((r) => r.name === 'brand_new_skill_tool')
  assert.equal(added?.count, 1)
  // The least used, oldest row made room; the one used twice stays.
  assert.equal(u.rows.some((r) => r.name === 'tool_0'), false)
  assert.equal(u.rows.find((r) => r.name === 'tool_7')?.count, 2)
})

test('keeps only tool names, never input or output', () => {
  const u = emptyUsage(NOW)
  assert.equal(record(u, 'mcp__chrome-devtools__click', { secret: 'x' }, 'claude', NOW), true)
  assert.equal(record(u, 'Skill', { skill: 'task-plan', args: 'private text' }, 'claude', NOW), true)
  assert.equal(record(u, 'has spaces and; stuff', {}, 'claude', NOW), false)
  assert.deepEqual(classify('Read', { file_path: 'C:/x' }), { name: 'Read', kind: 'tool' })
  const text = JSON.stringify(u)
  assert.equal(text.includes('secret'), false)
  assert.equal(text.includes('private text'), false)
  assert.deepEqual(
    u.rows.map((r) => [r.name, r.kind]),
    [
      ['mcp__chrome-devtools__click', 'mcp'],
      ['task-plan', 'skill']
    ]
  )
})

test('answers the panel, updates the status bar and records tool calls', async () => {
  const host = mockHost({ results: { 'workspace.open': { opened: true }, 'statusBar.update': { ok: true } } })
  const { module, launched } = fakeModule()
  const worker = await mountWorker(module, { host })
  const s = await worker.request('snapshot.get')
  assert.equal(s.needsYou.length, 1)
  const bar = host.callsOf('statusBar.update') as { id: string; text: string }[]
  assert.equal(bar.at(-1)!.id, 'agent-ops-count')
  assert.equal(bar.at(-1)!.text, '1 need you · 2 stuck')

  const decision = await worker.hooks.fire('agent.tool.after', {
    agent: 'claude',
    workspaceId: null,
    tool: 'mcp__chrome-devtools__navigate_page',
    input: { url: 'https://example.com/private' },
    output: { text: 'page body' }
  })
  assert.equal(decision.kind, 'continue')
  await new Promise((r) => setTimeout(r, 10))
  const after = await worker.request('snapshot.refresh')
  const row = after.usage.rows.find((r) => r.name === 'mcp__chrome-devtools__navigate_page')
  assert.equal(row?.count, 1)

  assert.deepEqual(await worker.request('workspace.jump', { workspaceId: 'ws-1' }), { opened: true })
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-1' }])

  const opened = await worker.request('agentops.open')
  assert.equal(opened.opened, true)
  assert.deepEqual(launched, ['C:\\Programs\\AgentOps\\agent-ops.exe'])

  await worker.deactivate()
  const stored = JSON.stringify(host.data().storage[USAGE_KEY])
  assert.equal(stored.includes('navigate_page'), true)
  assert.equal(stored.includes('private'), false)
  assert.equal(stored.includes('page body'), false)
  assert.deepEqual(worker.refusals, [])
})

test('answers a new panel from the stored snapshot before reading again', async () => {
  const cached = build(sampleRaw())
  cached.bots = cached.bots.slice(0, 1)
  let calls = 0
  const { module } = fakeModule({
    collect: async (_o, _r, usage) => {
      calls += 1
      await new Promise((r) => setTimeout(r, 50))
      return { ...sampleRaw(), usage }
    }
  })
  const host = mockHost({ storage: { snapshot: cached as never }, results: { 'statusBar.update': { ok: true } } })
  const worker = await mountWorker(module, { host })
  const first = await worker.request('snapshot.get')
  assert.equal(first.bots.length, 1)
  const fresh = await worker.request('snapshot.refresh')
  assert.equal(fresh.bots.length, 2)
  assert.ok(calls >= 1)
  await worker.deactivate()
})

test('keeps the last bots when Orca stops answering', async () => {
  let calls = 0
  let clock = NOW
  const { module } = fakeModule({
    now: () => clock,
    collect: async (_o, _r, usage) => {
      calls += 1
      const raw = { ...sampleRaw(), usage }
      if (calls > 1) raw.orca = { ok: false, error: 'Orca did not answer.', bots: [], items: {} }
      return raw
    }
  })
  const worker = await mountWorker(module, { host: mockHost({ results: { 'statusBar.update': { ok: true } } }) })
  await worker.request('snapshot.get')
  // Within the throttle a refresh answers the last snapshot without reading again.
  assert.equal((await worker.request('snapshot.refresh')).orca.ok, true)
  assert.equal(calls, 1)
  clock += REFRESH_THROTTLE_MS + 1
  const stale = await worker.request('snapshot.refresh')
  assert.equal(stale.orca.ok, false)
  assert.equal(stale.bots.length, 2)
  assert.equal(stale.needsYou.length, 1)
  // The second read without an answer must not turn into "Nothing needs you".
  clock += REFRESH_THROTTLE_MS + 1
  const later = await worker.request('snapshot.refresh')
  assert.equal(calls, 3)
  assert.equal(later.orca.ok, false)
  assert.equal(later.bots.length, 2)
  assert.equal(later.needsYou.length, 1)
  assert.deepEqual(later.problems.doneWithoutProof, stale.problems.doneWithoutProof)
  assert.equal(later.problems.doneWithoutProof.length, 1)
  assert.equal(later.checkedAt, stale.checkedAt)
  await worker.deactivate()
})

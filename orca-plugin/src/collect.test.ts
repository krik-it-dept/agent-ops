// readPlans, readPlanByKey and isClosedPlan against real temp folders, links and junctions included.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { isClosedPlan } from './worker/build'
import { agentOpsExecutable, readOrca, readPlanByKey, readPlans } from './worker/collect'
import { BOT_A, BOT_B } from './fixtures'

function folder(): { root: string; outside: string; done: () => void } {
  const base = mkdtempSync(join(tmpdir(), 'agent-ops-plugin-'))
  const root = join(base, 'tasks')
  const outside = join(base, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
  return { root, outside, done: () => rmSync(base, { recursive: true, force: true }) }
}

function plan(dir: string, name: string, text = '# P\nStatus: Doing\n\n- [todo] one\n', ageMs = 0): void {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, text)
  const t = new Date(Date.now() - ageMs)
  utimesSync(file, t, t)
}

/** A junction on Windows (no privilege needed), a directory symlink elsewhere. */
const link = (target: string, path: string): void => symlinkSync(target, path, 'junction')

test('finds Agent Ops where the installer puts it, then in the older folders', () => {
  const at = (...parts: string[]) => join('L', 'Programs', ...parts)
  const real = at('AgentOps', 'agent-ops.exe')
  const old = at('agent-ops', 'agent-ops.exe')
  assert.equal(agentOpsExecutable('L', (p) => p === real), real)
  assert.equal(agentOpsExecutable('L', () => true), real)
  for (const path of [old, at('Agent Ops', 'agent-ops.exe'), at('Agent Ops', 'Agent Ops.exe')])
    assert.equal(agentOpsExecutable('L', (p) => p === path), path)
  assert.equal(agentOpsExecutable('L', () => false), '')
})

const BOT_C = '33333333-3333-4333-8333-333333333333'
/** An orca that lists two bots of this PC and one of a paired server; `items` answers for each bot. */
function orca(items: (bot: string) => string, asked: string[] = []) {
  return async (args: readonly string[]) => {
    if (args[1] === 'list')
      return JSON.stringify({ ok: true, result: { bots: [
        { id: BOT_A, name: 'Alpha' }, { id: BOT_B, name: 'Beta' },
        { id: BOT_C, name: 'Gamma', server: { name: 'sample-laptop', on: 'sample-laptop' } }
      ], unreachable: [] } })
    const bot = args[args.indexOf('--bot') + 1]!
    asked.push(bot)
    return items(bot)
  }
}
const ONE = JSON.stringify({ ok: true, result: { items: [{ number: 1, title: 'One', status: 'planned' }] } })

test('readOrca skips a bot on another server and goes on past one it cannot read', async () => {
  const asked: string[] = []
  const r = await readOrca(orca((bot) => (bot === BOT_A ? JSON.stringify({ ok: false, error: { message: 'No bot named x' } }) : ONE), asked))
  assert.equal(r.ok, true)
  assert.equal(r.items[BOT_B]!.length, 1)
  assert.match(r.bots[0]!.unread ?? '', /No bot named x/)
  assert.equal(r.bots[1]!.unread, undefined)
  assert.equal(r.bots[2]!.server, 'sample-laptop')
  assert.equal(asked.includes(BOT_C), false)
})

test('readOrca asks for the open items when the newest 100 leave some out', async () => {
  const newest = Array.from({ length: 100 }, (_, i) => ({ number: 200 - i, title: `Done ${i}`, status: 'done' }))
  const old = { number: 7, title: 'Old question', status: 'needs_you', question: 'Still open?' }
  const answer = (items: unknown[], open: number) => JSON.stringify({ ok: true, result: { items, counts: { done: 100, needs_you: open } } })
  const calls: string[][] = []
  const run = (open: number) => async (args: readonly string[]) => {
    if (args[1] === 'list') return JSON.stringify({ ok: true, result: { bots: [{ id: BOT_A, name: 'Alpha' }] } })
    calls.push([...args])
    return answer(args.includes('--all') ? newest : [old], open)
  }
  const r = await readOrca(run(1))
  assert.equal(r.items[BOT_A]!.length, 101)
  assert.equal(r.items[BOT_A]!.at(-1)!.number, 7)
  assert.equal(calls.length, 2)
  // Nothing is missing: no second call.
  calls.length = 0
  await readOrca(run(0))
  assert.equal(calls.length, 1)
})

test('readOrca says Orca is down when no bot gets an answer', async () => {
  const r = await readOrca(orca(() => { throw new Error('Orca did not answer.') }))
  assert.equal(r.ok, false)
  assert.equal(r.error, 'Orca did not answer.')
})

test('readPlans lists plan files, skips readme, hidden and archive folders, and links', async () => {
  const f = folder()
  try {
    plan(join(f.root, 'alpha'), 'one.md')
    plan(join(f.root, 'alpha'), 'README.md')
    plan(join(f.root, 'alpha'), 'notes.txt')
    plan(join(f.root, '.hidden'), 'secret.md')
    plan(join(f.root, 'Archive'), 'old.md')
    plan(f.outside, 'stolen.md')
    link(f.outside, join(f.root, 'linked'))
    const r = await readPlans(f.root)
    assert.deepEqual(r.plans.map((p) => `${p.workspace}/${p.name}`), ['alpha/one.md'])
    assert.equal(r.unread, 0)
    assert.equal(r.available, true)
    assert.equal((await readPlans(join(f.root, 'missing'))).available, false)
  } finally {
    f.done()
  }
})

test('readPlans reads the newest plans first and reports what the budget left out', async () => {
  const f = folder()
  try {
    for (let i = 0; i < 6; i += 1) plan(join(f.root, `w${i % 2}`), `p${i}.md`, `# P${i}\n`, i * 60_000)
    const byCount = await readPlans(f.root, { files: 4, bytes: 1_000_000 })
    assert.deepEqual(byCount.plans.map((p) => p.name), ['p0.md', 'p1.md', 'p2.md', 'p3.md'])
    assert.equal(byCount.unread, 2)
    // Each file is 6 bytes ("# Pn\n"): a 13-byte budget holds two.
    const byBytes = await readPlans(f.root, { files: 100, bytes: 13 })
    assert.deepEqual(byBytes.plans.map((p) => p.name), ['p0.md', 'p1.md'])
    assert.equal(byBytes.unread, 4)
    assert.ok(byBytes.plans[0]!.modifiedAt >= byBytes.plans[1]!.modifiedAt)
  } finally {
    f.done()
  }
})

test('readPlanByKey reads a plan one folder below the Tasks folder', async () => {
  const f = folder()
  try {
    plan(join(f.root, 'alpha'), 'one.md', 'Status: Doing\n')
    assert.equal(await readPlanByKey(f.root, 'alpha/one.md'), 'Status: Doing\n')
    assert.equal(await readPlanByKey(f.root, 'alpha/missing.md'), null)
  } finally {
    f.done()
  }
})

test('readPlanByKey refuses traversal, odd names, hidden folders and archive', async () => {
  const f = folder()
  try {
    plan(join(f.root, 'alpha'), 'one.md')
    plan(join(f.root, '.hidden'), 'secret.md')
    plan(join(f.root, 'Archive'), 'old.md')
    plan(join(f.root, 'alpha'), 'README.md')
    plan(f.outside, 'stolen.md')
    const keys = [
      '../outside/stolen.md',
      'alpha/../../outside/stolen.md',
      '../stolen.md',
      'alpha\\..\\..\\outside\\stolen.md',
      'alpha/sub/one.md',
      'one.md',
      '',
      '/one.md',
      'alpha/',
      'alpha/one.txt',
      'alpha/README.md',
      '.hidden/secret.md',
      'Archive/old.md',
      'archive/old.md',
      'alpha/.one.md',
      'C:/x/one.md',
      `${f.outside}/stolen.md`,
      'alpha/one.md\u0000',
      'a'.repeat(500) + '/one.md'
    ]
    for (const key of keys) assert.equal(await readPlanByKey(f.root, key), null, `key ${JSON.stringify(key.slice(0, 40))}`)
    for (const key of [undefined, null, 7, {}, ['alpha/one.md']]) assert.equal(await readPlanByKey(f.root, key), null)
    assert.equal(await readPlanByKey('', 'alpha/one.md'), null)
  } finally {
    f.done()
  }
})

test('readPlanByKey refuses a junction inside the Tasks folder that points outside it', async () => {
  const f = folder()
  try {
    plan(f.outside, 'stolen.md', 'outside secret')
    link(f.outside, join(f.root, 'linked'))
    assert.equal(await readPlanByKey(f.root, 'linked/stolen.md'), null)
    // A real folder holding a link to an outside file is refused too.
    mkdirSync(join(f.root, 'real'))
    try {
      symlinkSync(join(f.outside, 'stolen.md'), join(f.root, 'real', 'file.md'), 'file')
      assert.equal(await readPlanByKey(f.root, 'real/file.md'), null)
    } catch (e) {
      // Creating a file symlink needs a privilege on Windows; the folder case above is the one that matters.
      if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e
    }
  } finally {
    f.done()
  }
})

test('readPlanByKey and readPlans work when the Tasks folder itself is a junction', async () => {
  const f = folder()
  try {
    plan(join(f.root, 'alpha'), 'one.md', 'inside')
    const alias = join(f.outside, 'tasks-alias')
    link(f.root, alias)
    assert.equal(await readPlanByKey(alias, 'alpha/one.md'), 'inside')
    assert.deepEqual((await readPlans(alias)).plans.map((p) => p.name), ['one.md'])
  } finally {
    f.done()
  }
})

test('isClosedPlan reads the Status stage, with Vietnamese words and accents', () => {
  const closed = ['Done', 'done - merged', 'Xong', 'Merged', 'Shipped', 'Closed', 'Complete', 'Cancelled', 'Canceled', 'Abandoned', 'Ho\u00E0n th\u00E0nh', '\u0110\u00E3 xong', '\u0111\u00E3 xong - \u0111\u00E3 merge', 'Ho\u0061\u0300n tha\u0300nh']
  for (const label of closed) assert.equal(isClosedPlan(label, []), true, label)
  const open = ['Doing', 'In review', 'Blocked', 'Undone', 'Not done', 'Waiting - done by owner']
  for (const label of open) assert.equal(isClosedPlan(label, [{ status: 'todo' }]), false, label)
  assert.equal(isClosedPlan('', [{ status: 'done' }, { status: 'done' }]), true)
  assert.equal(isClosedPlan('', [{ status: 'done' }, { status: 'todo' }]), false)
  assert.equal(isClosedPlan('', []), false)
})
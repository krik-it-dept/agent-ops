// readPlans, readPlanByKey and isClosedPlan against real temp folders, links and junctions included.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { isClosedPlan } from './worker/build'
import { readPlanByKey, readPlans } from './worker/collect'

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
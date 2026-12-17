import { assert, test } from 'orca/testing'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sampleRaw } from './fixtures'
import { build, fit, planDetail, snapshotBytes } from './worker/build'
import { readConfiguredPlan, readRepoTaskLists } from './worker/collect'
import { parsePlan } from './worker/plans'
import { MAX_TASK_LIST_BYTES, newestSection, normalizeTaskList, parseTaskListSources, readTaskListSources, taskListState } from './task-lists'

test('lists completed repository task lists and reads only configured files by ID', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-repo-checklist-'))
  try {
    const path = join(root, 'Task list.md')
    const text = '# Task list\n## 2026-12-16\n- ✅ Shipped\n'
    await writeFile(path, text)
    const sources = [{ path, label: 'Example' }, { path: join(root, 'absent', 'Task list.md'), label: 'Missing' }]
    const files = await readRepoTaskLists(sources)
    const raw = sampleRaw()
    raw.tasks = { dir: '', available: true, plans: files.plans, sourceProblems: files.problems }
    const snapshot = fit(build(raw))
    assert.deepEqual(snapshot.tasks.sourceProblems, ['Missing: Not found'])
    assert.equal(snapshot.tasks.counts.open, 0)
    assert.equal(snapshot.tasks.counts.readOnly, 1)
    assert.ok(snapshotBytes(snapshot) < 256 * 1024)
    const row = snapshot.tasks.plans[0]!
    assert.equal(row.label, 'Done')
    assert.equal(row.workspace, 'Example')
    assert.equal(row.readOnly, true)
    const paths = { dataDir: root, tasksDir: '', readOnlyTaskSources: sources, mistakesDir: '', proofsDir: '' }
    assert.deepEqual(planDetail((await readConfiguredPlan(paths, row.key))!), { total: 1, steps: [{ status: 'done', text: 'Shipped' }] })
    assert.equal(await readConfiguredPlan({ ...paths, readOnlyTaskSources: [] }, row.key), null)
    assert.equal(await readFile(path, 'utf8'), text)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('reads the task-list marks: unmarked top-level bullets are not started, indented ones are notes', () => {
  const text = '# Task list\nIntro\n## 2026-12-16 Ship\n- ✅ Done one\n- ⚠️ Partly\n- ❌ Blocked\n- Not started\n  - a note\n```\n- ✅ in a fence\n```\n'
  assert.deepEqual(parsePlan(normalizeTaskList(text)).steps, [
    { status: 'done', text: 'Done one' },
    { status: 'partial', text: 'Partly' },
    { status: 'blocked', text: 'Blocked' },
    { status: 'todo', text: 'Not started' }
  ])
  assert.equal(normalizeTaskList(text).split('\n').length, text.split('\n').length)
})

test('names why a list was not read: too large is never reported as not found', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-repo-checklist-big-'))
  try {
    const big = join(root, 'big', 'Task list.md')
    await mkdir(join(root, 'big'))
    await writeFile(big, Buffer.alloc(MAX_TASK_LIST_BYTES + 1, 0x20))
    const ok = join(root, 'ok', 'Task list.md')
    await mkdir(join(root, 'ok'))
    await writeFile(ok, `## 2026-12-17\n- ✅ Fits\n${' '.repeat(600 * 1024)}`)
    const files = await readRepoTaskLists([
      { path: big, label: 'Big' },
      { path: ok, label: 'Over the old cap' },
      { path: join(root, 'gone', 'Task list.md'), label: 'Gone' }
    ])
    assert.deepEqual(files.problems, ['Big: Too large (over 4 MiB)', 'Gone: Not found'])
    assert.equal(files.plans.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('takes the list state from the newest section, like the app', () => {
  const state = (text: string) => taskListState(parsePlan(newestSection(normalizeTaskList(text))).steps.map((s) => s.status))
  assert.equal(state('## New\n- ✅ One\n## Old\n- ❌ Long ago\n- Never done\n'), 'Done')
  assert.equal(state('## New\n- ✅ One\n- Two\n## Old\n- ✅ x\n'), 'In progress')
  assert.equal(state('## New\n- Two\n'), 'Not started')
  assert.equal(state('## New\n- ⚠️ Half\n- ✅ One\n'), 'Partly done')
  assert.equal(state('## New\n```\n## Not a section\n```\n- ✅ One\n## Old\n- ❌ x\n'), 'Done')
  const raw = sampleRaw()
  raw.tasks.plans.push({ workspace: 'Repo', name: 'Task list.md', readOnlyKey: 'repo-task-list/a', modifiedAt: 0,
    source: normalizeTaskList('## New\n- ✅ One\n## Old\n- ❌ Long ago\n') })
  assert.equal(build(raw).tasks.plans.find((p) => p.readOnly)?.label, 'Done')
})

test('keeps saved sources that are valid when one entry is bad', () => {
  const good = { path: 'C:\\Repo\\Task list.md', label: 'Repo' }
  assert.deepEqual(readTaskListSources([good, { path: 'relative', label: 'x' }, { ...good }, 7]), [good])
  assert.equal(parseTaskListSources([good, { path: 'relative', label: 'x' }]), null)
})

test('fit trims open plans before the read-only lists', () => {
  const raw = sampleRaw()
  for (let i = 0; i < 90; i++) raw.tasks.plans.push({ workspace: `ws${i}`, name: `p${i}.md`, modifiedAt: i, source: '- [todo] x' })
  raw.tasks.plans.push({ workspace: 'Repo', name: 'Task list.md', readOnlyKey: 'repo-task-list/a', modifiedAt: 0, source: '- [done] x' })
  const full = build(raw)
  const fitted = fit(full, snapshotBytes(full) - 2000)
  assert.ok(fitted.tasks.plans.length < full.tasks.plans.length)
  assert.ok(fitted.tasks.plans.some((p) => p.readOnly))
  assert.equal(fitted.tasks.counts.shown, fitted.tasks.plans.filter((p) => !p.readOnly).length)
})

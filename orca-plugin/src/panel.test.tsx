// The panel against a stand-in worker that answers with synthetic data.
import { assert, mockHost, mount, test } from 'orca/testing'
import { sampleSnapshot } from './fixtures'
import * as panel from './panel'

function disclosure(view: Awaited<ReturnType<typeof mount>>, title: string) {
  const element = view.findAll({ type: 'Collapsible' }).find((item) => item.props.title === title)
  assert.ok(element, `Missing disclosure "${title}"`)
  return element
}

function dotStatuses(view: Awaited<ReturnType<typeof mount>>) {
  const dots = view.findAll({ type: 'Image' })
  const slots = view.findAll({ type: 'Box' }).filter(({ props }) => props.width === 6 && props.height === 6 && props.shrink === false)
  assert.equal(slots.length, dots.length)
  return dots.map(({ props }) => String(props.src).match(/^assets\/status-(?:light|dark)-(fine|active|attention)\.png$/)?.[1])
}

test('shows the three tabs, counts and jumps to a workspace', async () => {
  const jumps: string[] = []
  const host = mockHost({
    requests: {
      'snapshot.get': () => sampleSnapshot(),
      'snapshot.refresh': () => sampleSnapshot(),
      'workspace.jump': ({ workspaceId }) => {
        jumps.push(workspaceId)
        return { opened: true }
      },
      'plan.steps': () => ({ steps: [{ status: 'done', text: 'Read the data' }], total: 1 }),
      'agentops.open': () => ({ opened: false, reason: 'Agent Ops is not installed on this PC.' })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '1 need you' }))
  assert.ok(view.find({ text: '2 stuck' }))
  assert.equal(view.rowsOf({ label: 'Needs you' }).length, 1)
  assert.equal(view.rowsOf({ label: 'Stuck' }).length, 2)

  await view.press({ label: 'Open Agent Ops' })
  assert.ok(view.find({ text: 'Agent Ops is not installed on this PC.' }))

  await view.select({ label: 'Agent Ops' }, 'problems')
  assert.ok(view.summary().some((l) => l.startsWith('Table "Mistakes by cause"')))
  await view.select({ label: 'Agent Ops' }, 'tasks')
  await view.toggle(disclosure(view, 'export'))
  await view.press({ text: 'Show workspace' })
  assert.deepEqual(jumps, ['ws-1'])

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('marks a bot that is out of date and one on another server', async () => {
  const s = sampleSnapshot()
  s.bots[0]!.unread = { checkedAt: s.checkedAt, error: 'Orca refused: locked' }
  s.bots.push({ ...s.bots[1]!, id: 'far', name: 'Gamma', server: 'sample-laptop', open: {}, items: [], stuck: false })
  const view = await mount(panel, { host: mockHost({ requests: { 'snapshot.get': () => s } }) })
  assert.match(String(disclosure(view, 'Alpha').props.description), /^Out of date/)
  assert.match(String(disclosure(view, 'Gamma').props.description), /^On Orca server sample-laptop .* items not read$/)
  await view.toggle(disclosure(view, 'Alpha'))
  assert.ok(view.find({ text: `Items from ${new Date(s.checkedAt).toLocaleString('en-GB')}. Orca refused: locked` }))
  await view.toggle(disclosure(view, 'Gamma'))
  assert.ok(view.find({ text: "This bot lives on another computer. Agent Ops reads only this PC's bots." }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows the notice when only the counts could be sent', async () => {
  const s = sampleSnapshot()
  s.notice = 'There is too much to show here (300 KiB), so only the counts are shown. Open Agent Ops for the lists.'
  const view = await mount(panel, { host: mockHost({ requests: { 'snapshot.get': () => s } }) })
  assert.ok(view.find({ text: s.notice }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('says when the mistake log and Tasks folder are missing', async () => {
  const s = sampleSnapshot()
  s.problems.mistakesAvailable = false
  s.tasks = { dir: '', available: false, counts: { total: 0, open: 0, closed: 0, shown: 0, unread: 0 }, plans: [] }
  const view = await mount(panel, { host: mockHost({ requests: { 'snapshot.get': () => s } }) })
  await view.select({ label: 'Agent Ops' }, 'problems')
  assert.ok(view.summary().some((l) => l.includes('No mistake log yet')))
  await view.select({ label: 'Agent Ops' }, 'tasks')
  assert.ok(view.summary().some((l) => l.includes('No Tasks folder')))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('fetches a plan\'s steps only when it is selected', async () => {
  const asked: string[] = []
  const host = mockHost({
    requests: {
      'snapshot.get': () => sampleSnapshot(),
      'plan.steps': ({ key }) => {
        asked.push(key)
        return { steps: [{ status: 'done', text: 'Read the data' }, { status: 'todo', text: 'Add tests' }], total: 2 }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.select({ label: 'Agent Ops' }, 'tasks')
  assert.deepEqual(asked, [])
  assert.equal(disclosure(view, 'export').props.open, false)
  assert.equal(disclosure(view, 'api').props.open, false)
  await view.toggle(disclosure(view, 'export'))
  assert.deepEqual(asked, ['demo-app/export.md'])
  assert.ok(view.summary().includes('List "Plan steps": 2 item(s)'))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
test('drops cached steps when the plan file time or step count changes', async () => {
  const asked: string[] = []
  const host = mockHost({
    requests: {
      'snapshot.get': () => sampleSnapshot(),
      'plan.steps': ({ key }) => {
        asked.push(key)
        return { steps: [{ status: 'done', text: `read ${asked.length}` }], total: 3 }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.select({ label: 'Agent Ops' }, 'tasks')
  await view.toggle(disclosure(view, 'export'))
  assert.equal(asked.length, 1)

  // The same plan again, as after a refresh: nothing changed, so no second read.
  await view.post('snapshot.changed', sampleSnapshot())
  assert.equal(asked.length, 1)

  // The file was saved: a new file time reads the steps again, at once, for the open plan.
  const touched = sampleSnapshot()
  touched.tasks.plans.find((p) => p.key === 'demo-app/export.md')!.modifiedAt += 60_000
  await view.post('snapshot.changed', touched)
  assert.equal(asked.length, 2)

  // A different step count does the same.
  const grown = sampleSnapshot()
  const plan = grown.tasks.plans.find((p) => p.key === 'demo-app/export.md')!
  plan.modifiedAt += 60_000
  plan.total += 1
  await view.post('snapshot.changed', grown)
  assert.equal(asked.length, 3)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows status dots and toggles all bot groups', async () => {
  const sample = sampleSnapshot()
  sample.bots.push(
    { ...sample.bots[0]!, id: 'working', name: 'Working', stuck: false, open: { waiting: 1 }, items: [] },
    { ...sample.bots[0]!, id: 'idle', name: 'Idle', stuck: false, open: {}, items: [] }
  )
  const view = await mount(panel, { host: mockHost({ requests: { 'snapshot.get': () => sample } }), theme: 'dark' })
  assert.equal(view.find({ type: 'Badge', text: '2 stuck' })?.props.tone, 'warning')
  assert.deepEqual(dotStatuses(view), [...Array(4).fill('attention'), 'active', 'fine'])
  for (const image of view.findAll({ type: 'Image' })) assert.match(String(image.props.src), /^assets\/status-dark-/)
  assert.equal(disclosure(view, 'Alpha').props.open, false)
  assert.ok(!/[\u{1F7E0}-\u{1F7E2}]/u.test(JSON.stringify(view.tree())))
  await view.toggle(disclosure(view, 'Beta'))
  assert.equal(view.rowsOf({ label: 'Beta open items' }).length, 2)
  assert.deepEqual(dotStatuses(view), [...Array(5).fill('attention'), 'active', 'fine'])
  const betaKeys = view.rowsOf({ label: 'Beta open items' })
  await view.selectRows({ label: 'Beta open items' }, [betaKeys[1]!])
  assert.deepEqual(dotStatuses(view), [...Array(4).fill('attention'), 'fine', 'active', 'fine'])
  await view.press({ text: 'Collapse all' })
  assert.ok(view.find({ text: 'Expand all' }))
  await view.press({ text: 'Expand all' })
  assert.ok(view.find({ text: 'Collapse all' }))
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('keeps titles in uncapped one-line table cells and shows only the selected detail', async () => {
  const sample = sampleSnapshot()
  const title = 'Review the long mockup title and confirm the changes before publishing'
  sample.needsYou[0]!.title = title
  const view = await mount(panel, { host: mockHost({ requests: { 'snapshot.get': () => sample } }) })
  assert.equal(view.find({ type: 'IconButton', label: 'Open Agent Ops' })?.props.tooltip, 'Open Agent Ops')
  const table = view.find({ type: 'Table', label: 'Needs you' })
  assert.equal(table?.props.maxHeight, 'none')
  assert.deepEqual(table?.props.rows, [{ key: 'Alpha-101', cells: { title: `• Alpha #101 ${title}` } }])
  assert.ok(view.find({ text: 'Blue or green?' }))
  const [first, second] = sample.stuck
  assert.ok(view.find({ text: first!.detail }))
  assert.equal(view.find({ text: second!.detail }), null)
  await view.selectRows({ label: 'Stuck' }, [`${second!.bot}-${second!.number}`])
  assert.ok(view.find({ text: second!.detail }))
  assert.equal(view.find({ text: first!.detail }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('pages large flagged lists and keeps the last item reachable', async () => {
  const sample = sampleSnapshot()
  sample.needsYou = Array.from({ length: 1000 }, (_, i) => ({
    ...sample.needsYou[0]!, number: i + 1
  }))
  sample.counts.needsYou = sample.needsYou.length
  const view = await mount(panel, { host: mockHost({ requests: { 'snapshot.get': () => sample } }) })
  assert.equal(view.rowsOf({ label: 'Needs you' }).length, 50)
  assert.ok(view.find({ text: '1–50 of 1000' }))
  for (let page = 1; page < 20; page++) await view.press({ text: 'Next' })
  assert.ok(view.rowsOf({ label: 'Needs you' }).includes('Alpha-1000'))
  assert.equal(view.find({ text: 'Next' })?.props.disabled, true)
  await view.press({ text: 'Previous' })
  assert.ok(view.find({ text: '901–950 of 1000' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a blocked plan dot in both task layouts and expands workspace groups', async () => {
  const sample = sampleSnapshot()
  sample.tasks.plans[0]!.label = 'Blocked - waiting on approval'
  sample.tasks.plans.push(
    { ...sample.tasks.plans[0]!, key: 'demo-app/unstaged.md', name: 'unstaged', label: '' },
    { ...sample.tasks.plans[0]!, key: 'demo-app/read-only.md', name: 'read-only', label: 'In progress', readOnly: true }
  )
  let loads = 0
  const host = mockHost({
    requests: {
      'snapshot.get': () => sample,
      'plan.steps': () => {
        loads++
        return { steps: [{ status: 'doing', text: 'Read the data' }], total: 1 }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.select({ label: 'Agent Ops' }, 'tasks')
  assert.equal(disclosure(view, 'unstaged').props.description?.toString().includes('No status'), true)
  assert.equal(disclosure(view, 'read-only').props.description?.toString().includes('Read-only'), true)
  assert.deepEqual(dotStatuses(view), ['attention', 'active'])
  await view.select({ label: 'View' }, 'tree')
  assert.equal(dotStatuses(view).length, 0)
  assert.equal(disclosure(view, 'demo-app').props.open, false)
  await view.press({ text: 'Expand all' })
  assert.equal(loads, 0)
  assert.deepEqual(dotStatuses(view), ['attention', 'active'])
  await view.toggle(disclosure(view, 'export'))
  assert.equal(loads, 1)
  assert.deepEqual(dotStatuses(view), ['attention', 'active', 'active'])
  assert.ok(!/[\u{1F7E0}-\u{1F7E2}]/u.test(JSON.stringify(view.tree())))
  await view.press({ text: 'Collapse all' })
  assert.equal(disclosure(view, 'demo-app').props.open, false)
  assert.deepEqual(dotStatuses(view), [])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

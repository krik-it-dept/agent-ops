// `orca plugin check` renders the panel with stand-in Orca and Agent Ops data.
import { defineCheck } from 'orca/testing'
import { sampleRaw, sampleSnapshot } from './fixtures'
import { build } from './worker/build'
import { normalizeTaskList } from './task-lists'

const s = sampleSnapshot()
const statusDots = sampleSnapshot()
statusDots.needsYou[0]!.title = 'Review the long export title before publishing the updated report'
statusDots.bots.push(
  { ...statusDots.bots[0]!, id: 'working-bot', name: 'Gamma', open: { in_progress: 1 }, stuck: false, items: [] },
  { ...statusDots.bots[0]!, id: 'idle-bot', name: 'Delta', open: {}, stuck: false, items: [] }
)
const taskStatuses = sampleSnapshot()
taskStatuses.tasks.plans[0]!.label = 'Blocked - waiting for approval'
taskStatuses.tasks.plans.push(
  { ...taskStatuses.tasks.plans[0]!, key: 'demo-app/follow-up.md', name: 'follow-up', label: 'Planning', done: 0, total: 0 },
  { ...taskStatuses.tasks.plans[0]!, key: 'demo-app/unstaged.md', name: 'unstaged', label: '', done: 0, total: 0 }
)
for (const key of ['shown', 'open', 'total'] as const) taskStatuses.tasks.counts[key] += 2

const empty = sampleSnapshot()
empty.counts = { needsYou: 0, stuck: 0 }
empty.bots = []
empty.needsYou = []
empty.stuck = []
empty.problems.mistakesAvailable = false
empty.tasks = { dir: '', available: false, counts: { total: 0, open: 0, closed: 0, shown: 0, unread: 0 }, plans: [] }

const repoSample = sampleRaw()
repoSample.tasks.plans.push({
  workspace: 'Sample repository', name: 'Task list.md', readOnlyKey: 'repo-task-list/sample',
  modifiedAt: repoSample.now, source: normalizeTaskList('## 2026-12-16\n- [x] Read the checklist')
})
repoSample.tasks.sourceProblems = ['Missing sample repository: Not found', 'Big sample repository: Too large (over 4 MiB)']

export default defineCheck({
  repoTasks: { requests: { 'snapshot.get': build(repoSample) }, persisted: { plugin: { tab: 'tasks' } } },
  statusDots: { requests: { 'snapshot.get': statusDots }, theme: 'dark' },
  statusDotsLight: { requests: { 'snapshot.get': statusDots }, theme: 'light' },
  sample: { requests: { 'snapshot.get': s } },
  empty: { requests: { 'snapshot.get': empty } },
  problems: { requests: { 'snapshot.get': s }, persisted: { plugin: { tab: 'problems' } } },
  tasks: { requests: { 'snapshot.get': taskStatuses }, persisted: { plugin: { tab: 'tasks' } } },
  tasksByWorkspace: {
    requests: { 'snapshot.get': taskStatuses },
    persisted: { plugin: { tab: 'tasks', taskView: 'tree' } }
  }
})

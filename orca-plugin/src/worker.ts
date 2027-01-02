// The Agent Ops worker. Read-only: it reads Orca and Agent Ops data, counts tool
// names from `agent.tool.after` (observe only), and keeps the status bar count
// current. It never uses agent.tool.before or agent.prompt.before, and it changes
// nothing outside its own storage, except showing a workspace or starting the
// Agent Ops program when the person presses those buttons.
import { spawn } from 'node:child_process'
import type { OrcaWorkerApi } from 'orca/worker'
import { statusText, type Snapshot } from './model'
import { build, fit, keepUnread, planDetail, usageView, type Raw } from './worker/build'
import {
  agentOpsExecutable,
  agentOpsPaths,
  orcaExecutable,
  processRunner,
  readLog,
  readOrca,
  readConfiguredPlan,
  readRepoTaskLists,
  readPlans,
  readSessions,
  readWorkspaces,
  type Runner
} from './worker/collect'
import { readUsage, record, type UsageStore } from './worker/usage'

export const REFRESH_MS = 2 * 60_000
export const USAGE_KEY = 'usage'
export const SNAPSHOT_KEY = 'snapshot'
export const STATUS_ID = 'agent-ops-count'
const FLUSH_MS = 10_000
const POST_USAGE_MS = 5_000
export const REFRESH_THROTTLE_MS = 15_000

/** What tests replace: the orca runner, the raw-input reader and the clock. */
export interface Deps {
  runner: Runner
  now: () => number
  collect: (orca: OrcaWorkerApi, runner: Runner, usage: UsageStore, now: number) => Promise<Raw>
  launch: (path: string) => void | Promise<void>
  /** The installed program, '' when there is none. */
  findApp: () => string
  /** The source of one plan file by its snapshot key; null when it cannot be read. */
  readPlan: (key: unknown) => Promise<string | null>
}

/** Starts the program detached; rejects instead of crashing the worker when it cannot start. */
export function launchDetached(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, [], { detached: true, stdio: 'ignore', windowsHide: false, shell: false })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

export async function collectRaw(orca: OrcaWorkerApi, runner: Runner, usage: UsageStore, now: number): Promise<Raw> {
  const paths = await agentOpsPaths()
  const [orcaData, mistakes, proofs, tasks, workspaces, sessions, repoTasks] = await Promise.all([
    readOrca(runner),
    readLog(paths.mistakesDir, now),
    readLog(paths.proofsDir, now),
    readPlans(paths.tasksDir),
    readWorkspaces(orca.host),
    readSessions(orca.host),
    readRepoTaskLists(paths.readOnlyTaskSources)
  ])
  return {
    now, orca: orcaData, mistakes, proofs, workspaces, sessions, usage, appPath: agentOpsExecutable(),
    tasks: {
      ...tasks,
      available: tasks.available || paths.readOnlyTaskSources.length > 0,
      plans: [...tasks.plans, ...repoTasks.plans],
      sourceProblems: repoTasks.problems
    }
  }
}

const defaults: Deps = {
  runner: processRunner(orcaExecutable()),
  now: Date.now,
  collect: collectRaw,
  launch: (path) => launchDetached(path),
  findApp: () => agentOpsExecutable(),
  readPlan: async (key) => readConfiguredPlan(await agentOpsPaths(), key)
}

let stop: (() => Promise<void>) | null = null

/** A stored snapshot of this version's shape; an older one (plan steps inside, no counts) is dropped. */
function isCurrentSnapshot(v: unknown): v is Snapshot {
  if (!v || typeof v !== 'object') return false
  const s = v as Partial<Snapshot>
  return Array.isArray(s.bots) && !!s.counts && !!s.tasks && typeof s.tasks.counts === 'object' && s.tasks.counts !== null
}

export function start(orca: OrcaWorkerApi, deps: Deps = defaults): () => Promise<void> {
  let snapshot: Snapshot | null = null
  let running: Promise<Snapshot> | null = null
  let usage: UsageStore = readUsage(null, deps.now())
  let dirty = false
  let lastRefreshAt = 0
  let postTimer: ReturnType<typeof setTimeout> | null = null
  const loaded = Promise.all([
    orca.storage.get(USAGE_KEY).then((v) => {
      usage = readUsage(v, deps.now())
    }),
    // The last snapshot, so a new panel draws at once while the slow Orca calls run.
    orca.storage.get(SNAPSHOT_KEY).then((v) => {
      if (isCurrentSnapshot(v)) snapshot ??= v
    })
  ]).catch(() => undefined)

  /** The snapshot with the current tool counts, trimmed to what one push may carry. */
  function withUsage(s: Snapshot): Snapshot {
    return fit({ ...s, usage: usageView(usage) }, undefined, (m) => orca.log(m))
  }

  async function flush(): Promise<void> {
    if (!dirty) return
    dirty = false
    try {
      await orca.storage.set(USAGE_KEY, usage as never)
    } catch {
      dirty = true
    }
  }

  async function status(s: Snapshot): Promise<void> {
    if (!orca.host.has('statusBar.update')) return
    const tone = !s.orca.ok ? 'warning' : s.counts.needsYou ? 'accent' : s.counts.stuck ? 'warning' : 'neutral'
    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_ID,
        text: s.orca.ok ? statusText(s) : 'Agent Ops: Orca unreachable',
        tone,
        tooltip: `Agent Ops, checked ${new Date(s.checkedAt).toLocaleTimeString('en-GB')}`,
        visible: true
      })
    } catch {
      /* the status bar is desktop only */
    }
  }

  function refresh(): Promise<Snapshot> {
    running ??= (async () => {
      await loaded
      const raw = await deps.collect(orca, deps.runner, usage, deps.now())
      const built = keepUnread(build(raw), snapshot)
      // Orca down: keep showing the last bots with the error, like the app's stale banner, for
      // as long as it stays down. The time shown is that of the last read that worked.
      if (!built.orca.ok && snapshot) {
        built.bots = snapshot.bots
        built.needsYou = snapshot.needsYou
        built.stuck = snapshot.stuck
        built.counts = snapshot.counts
        built.problems.doneWithoutProof = snapshot.problems.doneWithoutProof
        built.checkedAt = snapshot.checkedAt
      }
      // Never bigger than Orca accepts in one push: it drops a panel push over 256 KiB.
      const next = fit(built, undefined, (m) => orca.log(m))
      snapshot = next
      lastRefreshAt = deps.now()
      await orca.storage.set(SNAPSHOT_KEY, next as never).catch(() => undefined)
      await status(next)
      orca.panels.post('snapshot.changed', next)
      return next
    })().finally(() => {
      running = null
    })
    return running
  }

  const subs = [
    orca.hooks.on('agent.tool.after', (event) => {
      void loaded.then(() => {
        if (!record(usage, event.tool, event.input, event.agent, deps.now())) return
        dirty = true
        // Open panels see the new count within seconds, not at the next 2-minute refresh.
        postTimer ??= setTimeout(() => {
          postTimer = null
          if (snapshot) orca.panels.post('snapshot.changed', withUsage(snapshot))
        }, POST_USAGE_MS)
      })
    }),
    orca.panels.handle('snapshot.get', async () => {
      await loaded
      const s = snapshot ?? (await refresh())
      // Tool counts change between refreshes; always answer the current ones.
      return withUsage(s)
    }),
    // Throttled: a refresh within REFRESH_THROTTLE_MS of the last one answers that one.
    orca.panels.handle('snapshot.refresh', async () => {
      if (running) return running
      if (snapshot && deps.now() - lastRefreshAt < REFRESH_THROTTLE_MS) return withUsage(snapshot)
      return refresh()
    }),
    // The steps of one plan, read from its file when the person opens it: the snapshot carries none.
    orca.panels.handle('plan.steps', async ({ key }) => {
      await loaded
      // Only a plan the last listing showed: a key the panel was never given is refused, not looked for.
      const listed = typeof key === 'string' && !!snapshot?.tasks.plans.some((p) => p.key === key)
      const source = listed ? await deps.readPlan(key) : null
      if (source === null) throw Object.assign(new Error('That plan could not be read.'), { code: 'invalid_params' })
      return planDetail(source)
    }),
    orca.panels.handle('workspace.jump', async ({ workspaceId }) => {
      if (typeof workspaceId !== 'string' || !workspaceId || workspaceId.length > 300)
        throw Object.assign(new Error('Not a workspace.'), { code: 'invalid_params' })
      const r = await orca.host.call('workspace.open', { workspaceId })
      return { opened: r.opened === true }
    }),
    orca.panels.handle('agentops.open', async () => {
      const path = deps.findApp()
      if (!path)
        return { opened: false, reason: 'Agent Ops was not found on this PC (Programs\\AgentOps). Install it, then try again.' }
      try {
        await deps.launch(path)
        return { opened: true, reason: '' }
      } catch (e) {
        orca.log(`Agent Ops launch failed: ${e instanceof Error ? e.message : String(e)}`)
        return { opened: false, reason: 'Agent Ops could not be started.' }
      }
    })
  ]
  const timer = setInterval(() => void refresh().catch((e) => orca.log(`refresh failed: ${String(e)}`)), REFRESH_MS)
  const flusher = setInterval(() => void flush(), FLUSH_MS)
  void refresh().catch((e) => orca.log(`refresh failed: ${String(e)}`))

  return async () => {
    clearInterval(timer)
    clearInterval(flusher)
    if (postTimer) clearTimeout(postTimer)
    for (const s of subs) s.dispose()
    await flush()
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  stop = start(orca)
}

export async function deactivate(): Promise<void> {
  await stop?.()
  stop = null
}

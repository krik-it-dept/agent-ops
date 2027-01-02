// Gathers the raw inputs for build(). Everything here only reads:
// - the orca program with fixed read verbs (no shell, 10 s timeout, 8 MiB limit),
//   the same calls as the app's Orca reader (src/main/modules/orca/cli.ts);
// - Agent Ops' own files: config.json (tasksDir, readOnlyTaskSources, agentDataDir), the mistake and
//   proof logs, plan files in the Tasks folder (256 KiB cap, links not followed) and
//   the configured repository Task list.md files (4 MiB cap, no links on the path);
// - Orca's host API: workspace.list and agent.listSessions.
import { defaultTaskLists, readTaskList, readTaskListSources, TASK_LIST_PROBLEM_TEXT, taskListId, type TaskListSource } from '../task-lists'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { CLOSED, type RawBot, type RawItem, type RawSession, type RawWorkspace } from './build'

export const CLI_TIMEOUT_MS = 10_000
export const CLI_MAX_BUFFER = 8 * 1024 * 1024
export const FILE_CAP = 256 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MONTH_FILE = /^\d{4}-\d{2}\.jsonl$/

export type Runner = (args: readonly string[]) => Promise<string>

export function localAppData(): string {
  return process.env.LOCALAPPDATA ?? join(process.env.USERPROFILE ?? '', 'AppData', 'Local')
}

export function orcaExecutable(lad = localAppData()): string {
  return join(lad, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
}

/** Installed Agent Ops: the installer's folder first, then those of older versions; '' when not installed. */
export function agentOpsExecutable(lad = localAppData(), exists = existsSync): string {
  const candidates = [
    join(lad, 'Programs', 'AgentOps', 'agent-ops.exe'),
    join(lad, 'Programs', 'agent-ops', 'agent-ops.exe'),
    join(lad, 'Programs', 'Agent Ops', 'agent-ops.exe'),
    join(lad, 'Programs', 'Agent Ops', 'Agent Ops.exe')
  ]
  return candidates.find((p) => exists(p)) ?? ''
}

export function processRunner(executable: string): Runner {
  const env = { ...process.env }
  delete env.ORCA_ENVIRONMENT
  delete env.ORCA_PAIRING_CODE
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(
        executable,
        [...args],
        { shell: false, windowsHide: true, timeout: CLI_TIMEOUT_MS, maxBuffer: CLI_MAX_BUFFER, encoding: 'utf8', env },
        (error, stdout) => {
          if (error && !String(stdout ?? '').trim().startsWith('{')) reject(new Error('Orca did not answer.'))
          else resolve(String(stdout))
        }
      )
    })
}

/** One retry: the orca program can be slow to answer while Orca is busy. */
async function runTwice(run: Runner, args: string[]): Promise<string> {
  try {
    return await run(args)
  } catch {
    return await run(args)
  }
}

async function call(run: Runner, args: string[]): Promise<Record<string, unknown>> {
  const parsed = JSON.parse(await runTwice(run, args)) as { ok?: boolean; result?: unknown; error?: { message?: string } }
  if (!parsed || parsed.ok === false || !parsed.result || typeof parsed.result !== 'object')
    throw new Refused(parsed?.error?.message ? `Orca refused: ${String(parsed.error.message).slice(0, 200)}` : 'Orca gave no result.')
  return parsed.result as Record<string, unknown>
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const time = (v: unknown): number => {
  if (typeof v === 'number') return v
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : 0
}
/** Keeps only the text and time of a question or wait; other fields are dropped. */
const narrow = (v: unknown): unknown => {
  if (typeof v === 'string') return { text: v.slice(0, 500), at: 0 }
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const text = str(o.text) || str(o.question) || str(o.title)
  return text ? { text: text.slice(0, 500), at: time(o.at) } : null
}

/** A paired server's name from `{ name, on }` or plain text; '' for this PC. */
const serverName = (v: unknown): string =>
  v && typeof v === 'object' ? str((v as Record<string, unknown>).name) || 'another Orca server' : str(v)

/**
 * A bot's items as Orca gives them: the 100 that changed last. When Orca counts more open ones than are in that
 * list, the open ones are asked for too, like the app does, so an old open question does not drop out.
 */
async function listItems(run: Runner, bot: string): Promise<Record<string, unknown>[]> {
  const read = async (...which: string[]) => {
    const r = await call(run, ['bot', 'item', 'list', '--bot', bot, ...which, '--limit', '100', '--json'])
    const items = (Array.isArray(r.items) ? r.items : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    return { items, counts: r.counts && typeof r.counts === 'object' ? (r.counts as Record<string, unknown>) : {} }
  }
  const isOpen = (status: string) => !CLOSED.includes(status)
  const { items, counts } = await read('--all')
  const open = Object.entries(counts).reduce((sum, [status, n]) => sum + (isOpen(status) && typeof n === 'number' ? n : 0), 0)
  if (open <= items.filter((x) => isOpen(str(x.status))).length) return items
  const seen = new Set(items.map((x) => x.number))
  return [...items, ...(await read()).items.filter((x) => !seen.has(x.number))]
}

/** Orca answered with a refusal, so Orca itself is running. */
class Refused extends Error {}

/**
 * This PC's bots and their items. A bot that cannot be read is marked `unread` and the others go on; a bot on
 * a paired server is listed without items, because this Orca does not know them.
 */
export async function readOrca(run: Runner): Promise<{ ok: boolean; error: string; bots: RawBot[]; items: Record<string, RawItem[]> }> {
  try {
    const list = await call(run, ['bot', 'list', '--json'])
    const bots: RawBot[] = (Array.isArray(list.bots) ? list.bots : [])
      .filter((b): b is Record<string, unknown> => !!b && typeof b === 'object' && UUID.test(str((b as Record<string, unknown>).id)))
      .map((b) => ({ id: str(b.id), name: str(b.name) || 'Unnamed bot', agent: str(b.agent), paused: b.paused === true, server: serverName(b.server) }))
    const items: Record<string, RawItem[]> = {}
    const local = bots.filter((b) => !b.server)
    let silent = 0
    // Two calls at a time, like the app's reader.
    for (let i = 0; i < local.length; i += 2) {
      await Promise.all(
        local.slice(i, i + 2).map(async (bot) => {
          let list: Record<string, unknown>[]
          try {
            list = await listItems(run, bot.id)
          } catch (e) {
            if (!(e instanceof Refused)) silent += 1
            bot.unread = e instanceof Error ? e.message : 'Orca could not read this bot.'
            return
          }
          items[bot.id] = list.map((x) => ({
            number: typeof x.number === 'number' ? x.number : 0,
            title: str(x.title).slice(0, 300),
            status: str(x.status),
            question: narrow(x.question),
            wait: narrow(x.wait),
            lastActivityAt: time(x.lastActivityAt) || time(x.updatedAt),
            closedAt: time(x.closedAt)
          }))
        })
      )
    }
    // No answer for any bot: Orca itself went away after the list.
    if (local.length && silent === local.length) throw new Error(local[0]!.unread)
    return { ok: true, error: '', bots, items }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Orca could not be read.', bots: [], items: {} }
  }
}

/** Reads a regular file (no links) up to the cap; null when missing, linked or too big. */
export async function readCapped(path: string, cap = FILE_CAP): Promise<string | null> {
  try {
    const s = await lstat(path)
    if (!s.isFile() || s.size > cap) return null
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

async function dirs(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name)
  } catch {
    return []
  }
}
async function files(path: string, test: (name: string) => boolean): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((d) => d.isFile() && test(d.name)).map((d) => d.name)
  } catch {
    return []
  }
}

export interface AgentOpsPaths {
  dataDir: string
  tasksDir: string
  readOnlyTaskSources: TaskListSource[]
  mistakesDir: string
  proofsDir: string
}

/** Where Agent Ops keeps its data, from its config.json; only the task and log locations are used. */
export async function agentOpsPaths(lad = localAppData()): Promise<AgentOpsPaths> {
  const dataDir = process.env.AGENT_OPS_DATA_DIR || join(lad, 'AgentOps')
  let tasksDir = ''
  let agentDataDir = ''
  let readOnlyTaskSources: TaskListSource[] | undefined
  const text = await readCapped(join(dataDir, 'config.json'))
  if (text)
    try {
      const c = JSON.parse(text) as Record<string, unknown>
      tasksDir = str(c.tasksDir)
      agentDataDir = str(c.agentDataDir)
      if (c.readOnlyTaskSources !== undefined) readOnlyTaskSources = readTaskListSources(c.readOnlyTaskSources)
    } catch {
      /* unreadable config: fall back below */
    }
  if (!tasksDir) tasksDir = (await readCapped(join(dataDir, 'tasks-dir.txt')))?.trim() ?? ''
  const logs = agentDataDir ? join(agentDataDir, 'logs') : dataDir
  return { dataDir, tasksDir, readOnlyTaskSources: readOnlyTaskSources ?? (process.env.AGENT_OPS_DATA_DIR ? [] : defaultTaskLists()), mistakesDir: join(logs, 'mistakes'), proofsDir: join(logs, 'proofs') }
}

/** Every record in the monthly JSONL files of the last `months` months. */
export async function readLog(dir: string, now: number, months = 2): Promise<{ available: boolean; records: unknown[] }> {
  if (!existsSync(dir)) return { available: false, records: [] }
  const keep = new Set<string>()
  const d = new Date(now)
  for (let i = 0; i < months; i++) {
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1))
    keep.add(`${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, '0')}.jsonl`)
  }
  const records: unknown[] = []
  for (const name of await files(dir, (n) => MONTH_FILE.test(n) && keep.has(n))) {
    const text = await readCapped(join(dir, name), 8 * 1024 * 1024)
    for (const line of text?.split(/\r?\n/) ?? []) {
      if (!line.trim()) continue
      try {
        records.push(JSON.parse(line))
      } catch {
        /* a torn last line is skipped */
      }
    }
  }
  return { available: true, records }
}

/** Plan files read per refresh, a safety stop for a runaway folder; the real folder holds under a thousand. */
export const MAX_PLAN_FILES = 5000
/** Total bytes of plan text read per refresh. Newest files are read first, so the cut drops the oldest. */
export const MAX_PLAN_BYTES = 48 * 1024 * 1024

export interface RawPlan {
  workspace: string
  name: string
  source: string
  readOnlyKey?: string
  /** Last change of the file in milliseconds since the epoch, 0 when unknown. */
  modifiedAt: number
}

const repoPlanKey = (source: TaskListSource) => `repo-task-list/${taskListId(source.path)}`

export async function readRepoTaskLists(sources: TaskListSource[]) {
  const plans: RawPlan[] = []
  const problems: string[] = []
  for (const entry of sources) {
    const file = await readTaskList(entry.path)
    if ('problem' in file) {
      problems.push(`${entry.label}: ${TASK_LIST_PROBLEM_TEXT[file.problem]}`)
      continue
    }
    plans.push({ workspace: entry.label, name: 'Task list.md', readOnlyKey: repoPlanKey(entry), source: file.source, modifiedAt: file.modifiedAt })
  }
  return { plans, problems }
}

export async function readConfiguredPlan(paths: AgentOpsPaths, key: unknown) {
  const source = paths.readOnlyTaskSources.find((entry) => repoPlanKey(entry) === key)
  if (!source) return readPlanByKey(paths.tasksDir, key)
  const file = await readTaskList(source.path)
  return 'problem' in file ? null : file.source
}

const isPlanFile = (n: string): boolean => /\.md$/i.test(n) && !/^readme\.md$/i.test(n)

const mtimeOf = (s: { mtimeMs: number }): number => (Number.isFinite(s.mtimeMs) ? Math.round(s.mtimeMs) : 0)

/** A real folder (not a link or junction) directly inside `parent`, with a name a plan folder may have. */
async function isRealDir(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Reads a plan file like readCapped, with its modification time. */
async function readPlanFile(path: string): Promise<{ source: string; modifiedAt: number } | null> {
  try {
    const s = await lstat(path)
    if (!s.isFile() || s.size > FILE_CAP) return null
    return { source: await readFile(path, 'utf8'), modifiedAt: mtimeOf(s) }
  } catch {
    return null
  }
}

/**
 * Lists the plan files first (stat only), newest first, then reads them until the file or byte budget is
 * spent. `unread` counts the plans left out by the budget, so the panel can say the list is partial.
 */
export async function readPlans(
  tasksDir: string,
  limits = { files: MAX_PLAN_FILES, bytes: MAX_PLAN_BYTES }
): Promise<{ dir: string; available: boolean; plans: RawPlan[]; unread: number }> {
  if (!tasksDir || !existsSync(tasksDir)) return { dir: tasksDir, available: false, plans: [], unread: 0 }
  const found: { workspace: string; name: string; size: number; modifiedAt: number }[] = []
  for (const workspace of await dirs(tasksDir)) {
    if (/^archive$/i.test(workspace)) continue
    for (const name of await files(join(tasksDir, workspace), isPlanFile)) {
      try {
        const s = await lstat(join(tasksDir, workspace, name))
        if (s.isFile() && s.size <= FILE_CAP) found.push({ workspace, name, size: s.size, modifiedAt: mtimeOf(s) })
      } catch {
        /* gone between listing and stat */
      }
    }
  }
  found.sort((a, b) => b.modifiedAt - a.modifiedAt || `${a.workspace}/${a.name}`.localeCompare(`${b.workspace}/${b.name}`))
  const plans: RawPlan[] = []
  let bytes = 0
  for (const f of found) {
    if (plans.length >= limits.files || bytes + f.size > limits.bytes) break
    const read = await readPlanFile(join(tasksDir, f.workspace, f.name))
    if (!read) continue
    bytes += f.size
    plans.push({ workspace: f.workspace, name: f.name, ...read })
  }
  return { dir: tasksDir, available: true, plans, unread: found.length - plans.length }
}

/**
 * One plan's source for the panel's on-demand `plan.steps`. `key` is `workspace/file.md`. It must name a plan
 * file exactly one folder below the Tasks folder; the folder and the file must be real (no links or
 * junctions) and their real paths must lie under the real Tasks folder. null when any check fails.
 */
export async function readPlanByKey(tasksDir: string, key: unknown): Promise<string | null> {
  if (!tasksDir || typeof key !== 'string' || key.length > 400) return null
  const parts = key.split('/')
  if (parts.length !== 2) return null
  const [workspace, name] = parts as [string, string]
  const bad = (p: string) => !p || p === '.' || p === '..' || p.startsWith('.') || /[\\/:*?"<>|\u0000-\u001f]/.test(p)
  if (bad(workspace) || bad(name) || /^archive$/i.test(workspace) || !isPlanFile(name)) return null
  try {
    const folder = join(tasksDir, workspace)
    const file = join(folder, name)
    if (!(await isRealDir(folder))) return null
    const root = await realpath(tasksDir)
    const real = await realpath(file)
    const rel = relative(root, real)
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || dirname(rel) === '.' || dirname(dirname(rel)) !== '.') return null
    return (await readPlanFile(file))?.source ?? null
  } catch {
    return null
  }
}
type HostLike = { call(method: string, params?: unknown): Promise<unknown>; has(method: string): boolean }

export async function readWorkspaces(host: HostLike): Promise<RawWorkspace[]> {
  if (!host.has('workspace.list')) return []
  try {
    const r = (await host.call('workspace.list', { includeStatus: true })) as { workspaces?: Record<string, unknown>[] }
    return (r.workspaces ?? []).map((w) => {
      const status = (w.status ?? {}) as Record<string, unknown>
      return {
        id: str(w.id),
        name: str(w.name),
        path: str(w.path),
        state: str(status.state),
        lastActivityAt: typeof status.lastActivityAt === 'number' ? status.lastActivityAt : 0
      }
    })
  } catch {
    return []
  }
}

export async function readSessions(host: HostLike): Promise<{ available: boolean; list: RawSession[] }> {
  if (!host.has('agent.listSessions')) return { available: false, list: [] }
  try {
    const r = (await host.call('agent.listSessions', { limit: 200 })) as { sessions?: Record<string, unknown>[] }
    return {
      available: true,
      list: (r.sessions ?? []).map((s) => ({
        workspaceId: typeof s.workspaceId === 'string' ? s.workspaceId : null,
        messageCount: typeof s.messageCount === 'number' ? s.messageCount : 0,
        totalTokens: typeof s.totalTokens === 'number' ? s.totalTokens : 0
      }))
    }
  } catch {
    return { available: false, list: [] }
  }
}

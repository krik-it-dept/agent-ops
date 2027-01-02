// Builds the snapshot from raw inputs. Pure: no I/O, so tests feed synthetic data.
import type {
  BotRow,
  CauseRow,
  Flagged,
  LiveWorkspace,
  OpenItem,
  PlanDetail,
  PlanCounts,
  PlanRow,
  Problems,
  Snapshot,
  TokenRow
} from '../model'
import type { RawPlan } from './collect'
import { parsePlan } from './plans'
import { newestSection, taskListState } from '../task-lists'
import type { UsageStore } from './usage'

export interface RawBot {
  id: string
  name: string
  agent: string
  paused: boolean
  /** The paired Orca server the bot lives on, '' or absent for this PC. */
  server?: string
  /** Why the bot's items could not be read this time. */
  unread?: string
}
export interface RawItem {
  number: number
  title: string
  status: string
  question: unknown
  wait: unknown
  lastActivityAt: number
  closedAt: number
}
export interface RawWorkspace {
  id: string
  name: string
  path: string
  state: string
  lastActivityAt: number
}
export interface RawSession {
  workspaceId: string | null
  messageCount: number
  totalTokens: number
}
export interface Raw {
  now: number
  orca: { ok: boolean; error: string; bots: RawBot[]; items: Record<string, RawItem[]> }
  mistakes: { available: boolean; records: unknown[] }
  proofs: { available: boolean; records: unknown[] }
  /** unread: plan files left out by the read budget (readPlans); 0 when all were read. */
  tasks: { dir: string; available: boolean; plans: RawPlan[]; unread?: number; sourceProblems?: string[] }
  workspaces: RawWorkspace[]
  sessions: { available: boolean; list: RawSession[] }
  usage: UsageStore
  appPath: string
}

const HOUR = 3_600_000
const DAY = 24 * HOUR
export const CLOSED = ['done', 'canceled', 'cancelled']
const ORDER = ['needs_you', 'in_progress', 'waiting', 'planned']

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const time = (v: unknown): number => {
  if (typeof v === 'number') return v
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : 0
}
const textOf = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (!v || typeof v !== 'object') return ''
  const o = v as Record<string, unknown>
  return str(o.text) || str(o.question) || str(o.title)
}
const atOf = (v: unknown): number => (v && typeof v === 'object' ? time((v as Record<string, unknown>).at) : 0)

export function build(raw: Raw): Snapshot {
  const { now } = raw
  const bots: BotRow[] = []
  const needsYou: Flagged[] = []
  const stuck: Flagged[] = []
  for (const bot of raw.orca.bots) {
    const stuckBefore = stuck.length
    const all = raw.orca.items[bot.id] ?? []
    const open: Record<string, number> = {}
    const items: OpenItem[] = []
    for (const it of all) {
      if (CLOSED.includes(it.status)) continue
      open[it.status] = (open[it.status] ?? 0) + 1
      const row: OpenItem = {
        number: it.number,
        title: it.title,
        status: it.status,
        question: textOf(it.question),
        waitingOn: textOf(it.wait),
        stuck: false,
        lastActivityAt: it.lastActivityAt
      }
      items.push(row)
      const base = { bot: bot.name, number: it.number, title: it.title }
      if (it.status === 'needs_you')
        needsYou.push({ ...base, detail: row.question || 'No question given', since: atOf(it.question) || it.lastActivityAt })
      else if (!bot.paused && it.status === 'in_progress' && it.lastActivityAt && now - it.lastActivityAt > DAY) {
        row.stuck = true
        stuck.push({ ...base, detail: 'In progress with no activity for over 24 h', since: it.lastActivityAt })
      } else if (it.status === 'waiting') {
        const since = atOf(it.wait) || it.lastActivityAt
        if (since && now - since > 3 * DAY) {
          row.stuck = true
          stuck.push({ ...base, detail: `Waiting for over 3 days${row.waitingOn ? `: ${row.waitingOn}` : ''}`, since })
        }
      }
    }
    const rank = (s: string) => (ORDER.includes(s) ? ORDER.indexOf(s) : ORDER.length)
    items.sort((a, b) => rank(a.status) - rank(b.status) || b.lastActivityAt - a.lastActivityAt)
    bots.push({
      id: bot.id,
      name: bot.name,
      agent: bot.agent,
      paused: bot.paused,
      ...(bot.server ? { server: bot.server } : {}),
      ...(bot.unread ? { unread: { checkedAt: 0, error: bot.unread } } : {}),
      stuck: stuck.length > stuckBefore,
      open,
      items,
      readiness: 'Not measured yet (needs the weekly scorecard)'
    })
  }
  bots.sort((a, b) => a.name.localeCompare(b.name))
  needsYou.sort((a, b) => a.since - b.since)
  stuck.sort((a, b) => a.since - b.since)

  const closedItems = raw.orca.bots.flatMap((bot) =>
    (raw.orca.items[bot.id] ?? []).filter((i) => i.status === 'done').map((i) => ({ bot: bot.name, botId: bot.id, ...i }))
  )
  return {
    checkedAt: now,
    orca: { ok: raw.orca.ok, error: raw.orca.error },
    bots,
    needsYou,
    stuck,
    counts: { needsYou: needsYou.length, stuck: stuck.length },
    problems: problems(raw, closedItems),
    tasks: { dir: raw.tasks.dir, available: raw.tasks.available, ...(raw.tasks.sourceProblems?.length ? { sourceProblems: raw.tasks.sourceProblems } : {}), ...plans(raw) },
    live: live(raw.workspaces),
    usage: usageView(raw.usage),
    tokens: tokens(raw),
    appPath: raw.appPath
  }
}

/** Gives each bot that could not be read this time the rows of the last snapshot, with their age. */
export function keepUnread(next: Snapshot, last: Snapshot | null): Snapshot {
  for (const bot of next.bots) {
    const old = bot.unread && last?.bots.find((b) => b.id === bot.id && !b.server)
    if (!bot.unread || !old || !last) continue
    bot.unread.checkedAt = old.unread ? old.unread.checkedAt : last.checkedAt
    bot.open = old.open
    bot.items = old.items
    bot.stuck = old.stuck
    for (const list of ['needsYou', 'stuck'] as const) {
      const rows = last[list].filter((r) => r.bot === old.name)
      next[list] = [...next[list], ...rows].sort((a, b) => a.since - b.since)
      next.counts[list] += rows.length
    }
  }
  return next
}

/** Usage rows kept in the snapshot; the panel shows at most this many. */
export const MAX_USAGE_ROWS = 200

/** The usage counts as the panel shows them: most used first, copied so later counts do not leak in. */
export function usageView(usage: UsageStore): Snapshot['usage'] {
  return {
    since: usage.since,
    rows: usage.rows
      .map((r) => ({ ...r, agents: [...r.agents] }))
      .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)
      .slice(0, MAX_USAGE_ROWS)
  }
}

/** Orca drops a panel push over 256 KiB, so the worker never sends more than this. */
export const PUSH_LIMIT = 256 * 1024
/** What fit() aims for: well under the limit, because the usage counts are added after fitting. */
export const PUSH_BUDGET = 192 * 1024
/** Open items kept per bot when the snapshot is too big; the panel shows 15. */
export const MAX_BOT_ITEMS = 15
/** Last-resort caps (see fit): rows per needs-you, stuck and live list, and bots. */
export const LAST_RESORT_ROWS = 50
export const LAST_RESORT_BOTS = 30

export const snapshotBytes = (s: unknown): number => Buffer.byteLength(JSON.stringify(s), 'utf8')

/**
 * Returns the snapshot itself when it fits the budget; otherwise a trimmed copy. Trims the plan list first
 * (the biggest part), then the other lists. Only if that is not enough does it cap the needs-you, stuck,
 * live and bot lists (a last resort, with a warning), so a push is never dropped by Orca.
 */
export function fit(s: Snapshot, budget = PUSH_BUDGET, warn: (message: string) => void = () => undefined): Snapshot {
  if (snapshotBytes(s) <= budget) return s
  const t: Snapshot = {
    ...s,
    bots: s.bots.map((b) => ({ ...b })),
    needsYou: [...s.needsYou],
    stuck: [...s.stuck],
    live: [...s.live],
    tasks: { ...s.tasks, plans: [...s.tasks.plans] },
    problems: { ...s.problems }
  }
  const over = () => snapshotBytes(t) > budget
  // Open plans go first; the few configured read-only lists are kept as long as possible.
  const readOnly = t.tasks.plans.filter((p) => p.readOnly)
  let open = t.tasks.plans.filter((p) => !p.readOnly)
  while (over() && open.length > 0) {
    open = open.slice(0, Math.floor(open.length / 2))
    t.tasks.plans = [...readOnly, ...open]
    t.tasks.counts = { ...t.tasks.counts, shown: open.length }
  }
  // Only read-only plans are left here, so `shown` (open plans listed) is already 0.
  while (over() && t.tasks.plans.length > 0)
    t.tasks.plans = t.tasks.plans.slice(0, Math.floor(t.tasks.plans.length / 2))
  if (over()) for (const b of t.bots) b.items = b.items.slice(0, MAX_BOT_ITEMS)
  if (over()) t.problems.recent = t.problems.recent.slice(0, 5)
  if (over()) t.usage = { ...t.usage, rows: t.usage.rows.slice(0, 50) }
  if (over()) t.tokens = { ...t.tokens, rows: t.tokens.rows.slice(0, 20) }
  if (over()) t.problems.doneWithoutProof = t.problems.doneWithoutProof.slice(0, 20)
  if (over()) {
    warn(`Agent Ops snapshot is ${snapshotBytes(t)} bytes after trimming; capping bots, needs-you, stuck and live lists`)
    t.needsYou = t.needsYou.slice(0, LAST_RESORT_ROWS)
    t.stuck = t.stuck.slice(0, LAST_RESORT_ROWS)
    t.live = t.live.slice(0, LAST_RESORT_ROWS)
    t.bots = t.bots.slice(0, LAST_RESORT_BOTS).map((b) => ({ ...b, items: b.items.slice(0, 5) }))
    if (snapshotBytes(t) > PUSH_LIMIT) {
      warn(`Agent Ops snapshot is still ${snapshotBytes(t)} bytes, over the push limit; sending the counts only`)
      return tooLarge(t, snapshotBytes(t))
    }
  }
  return t
}

/**
 * The counts without the lists, with a notice: Orca drops a push over the limit, and then the panel
 * would silently stop updating.
 */
function tooLarge(t: Snapshot, bytes: number): Snapshot {
  return {
    ...t,
    bots: [],
    needsYou: [],
    stuck: [],
    live: [],
    tasks: { ...t.tasks, plans: [], counts: { ...t.tasks.counts, shown: 0 }, sourceProblems: t.tasks.sourceProblems?.slice(0, 5) },
    problems: { ...t.problems, causes: t.problems.causes.slice(0, 20), recent: [], doneWithoutProof: [] },
    usage: { ...t.usage, rows: [] },
    tokens: { ...t.tokens, rows: [] },
    notice: `There is too much to show here (${Math.round(bytes / 1024)} KiB), so only the counts are shown. Open Agent Ops for the lists.`
  }
}
/** Monday 00:00 local time of the week holding `at`: the app's calendar-week rule. */
export function weekStart(at: number): number {
  const d = new Date(at)
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7))
  return s.getTime()
}

/** Steps kept per plan in the snapshot; the panel shows at most this many. */
export const MAX_STEPS = 80

function problems(raw: Raw, closed: (RawItem & { bot: string; botId: string })[]): Problems {
  const { now } = raw
  type M = { id: string; at: number; bot: string; cause: string; severity: string; what: string }
  const logged = new Map<string, M>()
  const corrections: Record<string, unknown>[] = []
  for (const r of raw.mistakes.records) {
    if (!r || typeof r !== 'object') continue
    const o = r as Record<string, unknown>
    if (o.kind === 'logged' && str(o.id))
      logged.set(str(o.id), {
        id: str(o.id),
        at: time(o.at),
        bot: textOf(o.bot) || str((o.bot as Record<string, unknown> | undefined)?.name),
        cause: str(o.cause) || 'other',
        severity: str(o.severity),
        what: str(o.what).slice(0, 300)
      })
    else corrections.push(o)
  }
  for (const c of corrections.sort((a, b) => time(a.at) - time(b.at))) {
    const m = logged.get(str(c.ref))
    if (!m) continue
    if (c.kind === 'withdrawn') logged.delete(m.id)
    else if (c.kind === 'triaged') {
      if (str(c.cause)) m.cause = str(c.cause)
      if (str(c.severity)) m.severity = str(c.severity)
    }
  }
  const list = [...logged.values()].filter((m) => m.at && now - m.at <= 30 * DAY)
  const thisWeek = weekStart(now)
  const causes = new Map<string, CauseRow>()
  for (const m of list) {
    const row = causes.get(m.cause) ?? { cause: m.cause, week: 0, lastWeek: 0, days30: 0, recurring: false }
    row.days30 += 1
    if (m.at >= thisWeek) row.week += 1
    else if (m.at >= thisWeek - 7 * DAY) row.lastWeek += 1
    causes.set(m.cause, row)
  }
  for (const row of causes.values()) {
    if (row.cause === 'environment') continue
    const recent = list.filter((m) => m.cause === row.cause && now - m.at <= 14 * DAY)
    const sameBot = new Set<string>()
    const twice = recent.some((m) => {
      if (sameBot.has(m.bot)) return true
      sameBot.add(m.bot)
      return false
    })
    row.recurring = row.days30 >= 3 || twice
  }

  const proven = new Set<string>()
  for (const p of raw.proofs.records)
    if (p && typeof p === 'object') {
      // Item numbers are matched per bot: one bot's proof never covers another bot's item.
      const o = p as Record<string, unknown>
      const bot = (o.bot && typeof o.bot === 'object' ? o.bot : {}) as Record<string, unknown>
      if (str(bot.id)) proven.add(`id:${str(bot.id)}|${str(o.item)}`)
      else if (str(bot.name)) proven.add(`name:${str(bot.name)}|${str(o.item)}`)
    }
  const isProven = (i: { botId: string; bot: string; number: number }) =>
    proven.has(`id:${i.botId}|#${i.number}`) || proven.has(`name:${i.bot}|#${i.number}`)
  const doneWithoutProof: Flagged[] = raw.proofs.available
    ? closed
        .filter((i) => i.closedAt && now - i.closedAt <= 7 * DAY && !isProven(i))
        .sort((a, b) => b.closedAt - a.closedAt)
        .map((i) => ({ bot: i.bot, number: i.number, title: i.title, detail: 'Closed as done with no proof', since: i.closedAt }))
    : []

  return {
    mistakesAvailable: raw.mistakes.available,
    proofsAvailable: raw.proofs.available,
    causes: [...causes.values()].sort((a, b) => b.days30 - a.days30 || a.cause.localeCompare(b.cause)),
    recent: list
      .sort((a, b) => b.at - a.at)
      .slice(0, 20)
      .map(({ at, bot, cause, severity, what }) => ({ at, bot, cause, severity, what })),
    doneWithoutProof
  }
}

const folderName = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.toLowerCase() ?? ''

/** Plans listed in the snapshot: the newest open ones. The rest are only counted. */
export const MAX_PLANS = 100

// \u00e3 etc. are escaped so the file stays plain ASCII: "ho\u00e0n th\u00e0nh" and "\u0111\u00e3 xong" (Vietnamese for completed, already done).
const CLOSED_STAGES =
  /^(done|xong|merged|shipped|closed|complete|completed|cancel+ed|abandoned|ho\u00e0n th\u00e0nh|\u0111\u00e3 xong)(?![\p{L}\p{N}])/u

/** A plan is closed when its Status stage (before " - ") says so, or, with no Status, every step is done. */
export function isClosedPlan(label: string, steps: { status: string }[]): boolean {
  const stage = (label.indexOf(' - ') > 0 ? label.slice(0, label.indexOf(' - ')) : label).trim().toLowerCase()
  if (stage) return CLOSED_STAGES.test(stage.normalize('NFC'))
  return steps.length > 0 && steps.every((s) => s.status === 'done')
}

function plans(raw: Raw): { counts: PlanCounts; plans: PlanRow[] } {
  const open: PlanRow[] = []
  const readOnly: PlanRow[] = []
  let closed = 0
  for (const p of raw.tasks.plans) {
    const parsed = parsePlan(p.source)
    if (p.readOnlyKey) parsed.label = taskListState(parsePlan(newestSection(p.source)).steps.map((s) => s.status))
    else if (isClosedPlan(parsed.label, parsed.steps)) {
      closed += 1
      continue
    }
    const ws = raw.workspaces.find(
      (w) => folderName(w.path) === p.workspace.toLowerCase() || w.name.toLowerCase() === p.workspace.toLowerCase()
    )
    const list = p.readOnlyKey ? readOnly : open
    list.push({
      key: p.readOnlyKey ?? `${p.workspace}/${p.name}`,
      ...(p.readOnlyKey ? { readOnly: true } : {}),
      workspace: p.workspace,
      name: p.name.replace(/\.md$/i, ''),
      label: parsed.label,
      done: parsed.steps.filter((s) => s.status === 'done').length,
      total: parsed.steps.length,
      workspaceId: ws?.id ?? null,
      modifiedAt: p.modifiedAt
    })
  }
  // Newest first; the key breaks ties so the list does not shuffle between refreshes.
  open.sort((a, b) => b.modifiedAt - a.modifiedAt || a.key.localeCompare(b.key))
  const shown = open.slice(0, MAX_PLANS - readOnly.length)
  return {
    counts: { total: raw.tasks.plans.length + (raw.tasks.unread ?? 0), open: open.length, closed, shown: shown.length, ...(readOnly.length ? { readOnly: readOnly.length } : {}), unread: raw.tasks.unread ?? 0 },
    plans: [...readOnly, ...shown]
  }
}

/** The steps of one plan source, capped at MAX_STEPS: the answer to the panel's `plan.steps`. */
export function planDetail(source: string): PlanDetail {
  const parsed = parsePlan(source)
  return { steps: parsed.steps.slice(0, MAX_STEPS), total: parsed.steps.length }
}
function live(list: RawWorkspace[]): LiveWorkspace[] {
  return list
    .filter((w) => w.state === 'working' || w.state === 'permission')
    .map((w) => ({ id: w.id, name: w.name, state: w.state, lastActivityAt: w.lastActivityAt }))
    .sort((a, b) => (a.state === b.state ? b.lastActivityAt - a.lastActivityAt : a.state === 'permission' ? -1 : 1))
}

function tokens(raw: Raw): Snapshot['tokens'] {
  const rows = new Map<string, TokenRow>()
  let total = 0
  for (const s of raw.sessions.list) {
    const ws = s.workspaceId ? raw.workspaces.find((w) => w.id === s.workspaceId) : undefined
    const key = ws?.id ?? s.workspaceId ?? ''
    const row = rows.get(key) ?? {
      workspace: ws?.name ?? (s.workspaceId ? 'Other workspace' : 'No workspace'),
      workspaceId: ws?.id ?? null,
      sessions: 0,
      messages: 0,
      tokens: 0
    }
    row.sessions += 1
    row.messages += num(s.messageCount)
    row.tokens += num(s.totalTokens)
    total += num(s.totalTokens)
    rows.set(key, row)
  }
  return {
    available: raw.sessions.available,
    total,
    sessions: raw.sessions.list.length,
    rows: [...rows.values()].sort((a, b) => b.tokens - a.tokens)
  }
}

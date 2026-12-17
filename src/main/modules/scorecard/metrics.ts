// The scorecard's numbers. Everything here is a pure function of the Orca
// cache (items, their status events and worker links), the mistake and proof
// logs and the bot journals, so it can be tested on synthetic data.
//
// Rules:
// - A task counts as done (or canceled) in the week its status event moved
//   it there. Without such an event in the cache, an item that is done now
//   counts in the week of its closedAt.
// - Cycle time runs from created to done.
// - A needs_you period runs from the status event that set needs_you to the
//   next status event (or now, while it lasts); hours are counted inside the
//   week only.
// - Orca gives worker links no time, so a failed, stopped or missing worker
//   counts in the week its item closed, or last changed while open.
// - A done task is right first time with no mistake logged against its item
//   number (withdrawn and "environment" ones left out) and no failed worker.
// - A done task is proven with at least one proof record for its item.

import type {
  BotJournalEntry,
  BotWeekMetrics,
  LogBot,
  MistakeView,
  ProofView,
  Readiness,
  ReadinessThresholds,
  ScorecardCause,
} from '../../../shared/contracts';
import type { CliEvent, CliItem } from '../orca/cli';
import { localDate, type WeekRange } from './week';

/** Worker states that count as a failure, as on the Today tab. */
export const BAD_WORKER_STATES = ['failed', 'stopped', 'missing'];
export const CANCELED_STATUSES = ['canceled', 'cancelled'];
const BLAMELESS = 'environment';
const HOUR = 3_600_000;

export interface ScoreSources {
  /** Bots Orca knows, in Orca's order. */
  bots: { id: string; name: string }[];
  /** Items per bot ID. */
  items: Record<string, CliItem[]>;
  /** Event history per item UID. */
  history: Record<string, { events: CliEvent[] }>;
  /** Folded mistakes (corrections applied), withdrawn ones included. */
  mistakes: MistakeView[];
  proofs: ProofView[];
  /** Journal entries per lower-case bot ID; a bot without a folder has none. */
  journals: Record<string, BotJournalEntry[]>;
  now: Date;
}

export interface WeekRow {
  key: string;
  bot: LogBot;
  inOrca: boolean;
  metrics: BotWeekMetrics;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const percent = (part: number, whole: number) =>
  whole > 0 ? round1((part / whole) * 100) : null;

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function emptyMetrics(
  journalDone: number | null = null,
): BotWeekMetrics {
  return {
    done: 0,
    canceled: 0,
    opened: 0,
    medianCycleHours: null,
    needsYouTimes: 0,
    needsYouHours: 0,
    workerFailures: 0,
    rightFirstTimeCount: 0,
    rightFirstTime: null,
    proven: 0,
    proofRate: null,
    redone: 0,
    mistakesLogged: 0,
    highSeverity: 0,
    topCauses: [],
    journalDone,
    doneItems: [],
    unproven: [],
  };
}

const statusEvents = (events: readonly CliEvent[]) =>
  events
    .filter((e) => e.kind === 'status' && typeof e.data?.to === 'string')
    .sort((a, b) => a.at - b.at);

/** Times the item moved into one of the statuses. */
export function statusTimes(
  item: CliItem,
  events: readonly CliEvent[],
  statuses: readonly string[],
): number[] {
  const times = statusEvents(events)
    .filter((e) => statuses.includes(String(e.data!.to)))
    .map((e) => e.at);
  if (!times.length && statuses.includes(item.status) && item.closedAt)
    times.push(item.closedAt);
  return times;
}

/** needs_you periods of an item as [start, end] times. */
export function needsYouPeriods(
  item: CliItem,
  events: readonly CliEvent[],
  now: number,
): [number, number][] {
  const status = statusEvents(events);
  const lastSeen = () =>
    item.status === 'needs_you'
      ? now
      : item.closedAt || item.updatedAt || item.createdAt || now;
  if (!status.length)
    return item.status === 'needs_you'
      ? [[item.question?.at || item.updatedAt || item.createdAt || now, now]]
      : [];
  const out: [number, number][] = [];
  if (status[0]!.data!.from === 'needs_you' && item.createdAt)
    out.push([item.createdAt, status[0]!.at]);
  let open: number | null = null;
  for (const e of status) {
    if (open !== null) {
      out.push([open, e.at]);
      open = null;
    }
    if (e.data!.to === 'needs_you') open = e.at;
  }
  if (open !== null) out.push([open, Math.max(open, lastSeen())]);
  return out;
}

const inWeek = (t: number, w: WeekRange) =>
  t >= w.start.getTime() && t < w.end.getTime();
const isOpen = (status: string) =>
  status !== 'done' && !CANCELED_STATUSES.includes(status);

export const botKey = (b: { id: string; name: string }) =>
  b.id ? b.id.toLowerCase() : `name:${b.name.trim().toLowerCase()}`;

/** The row key a mistake belongs to: the Orca bot with its ID or name, else its own. */
function mistakeKey(
  m: MistakeView,
  byName: Map<string, string>,
  known: Set<string>,
): string | null {
  if (m.bot.id) return m.bot.id.toLowerCase();
  const name = m.bot.name.trim().toLowerCase();
  if (!name) return null;
  const id = byName.get(name);
  return id && known.has(id) ? id : `name:${name}`;
}

/** Numbers for one bot's items and mistakes in one week. */
export function botWeek(
  items: readonly CliItem[],
  sources: Pick<ScoreSources, 'history' | 'proofs' | 'now'>,
  mistakes: readonly MistakeView[],
  allMistakes: readonly MistakeView[],
  journal: readonly BotJournalEntry[] | null,
  week: WeekRange,
): BotWeekMetrics {
  const now = sources.now.getTime();
  const m = emptyMetrics();
  const counted = allMistakes.filter(
    (x) => !x.withdrawn && x.cause !== BLAMELESS && x.item,
  );
  const proven = new Set(sources.proofs.map((p) => p.item));
  const cycles: number[] = [];
  const end = Math.min(week.end.getTime(), now);
  for (const item of items) {
    const events = sources.history[item.uid]?.events ?? [];
    const done = statusTimes(item, events, ['done']).filter((t) =>
      inWeek(t, week),
    );
    const workers = item.links.filter(
      (l) =>
        l.kind.toLowerCase() === 'dispatch' &&
        BAD_WORKER_STATES.includes((l.state ?? '').toLowerCase()),
    ).length;
    const workerAt = isOpen(item.status)
      ? item.updatedAt
      : item.closedAt || item.updatedAt;
    if (workers && workerAt && inWeek(workerAt, week))
      m.workerFailures += workers;
    if (done.length) {
      m.done++;
      m.doneItems.push(item.number);
      if (item.createdAt) cycles.push((done.at(-1)! - item.createdAt) / HOUR);
      const tag = `#${item.number}`;
      if (!workers && !counted.some((x) => x.item === tag))
        m.rightFirstTimeCount++;
      if (proven.has(tag)) m.proven++;
      else m.unproven.push(item.number);
    }
    if (
      statusTimes(item, events, CANCELED_STATUSES).some((t) => inWeek(t, week))
    )
      m.canceled++;
    if (item.createdAt && inWeek(item.createdAt, week)) m.opened++;
    for (const [from, to] of needsYouPeriods(item, events, now)) {
      if (inWeek(from, week)) m.needsYouTimes++;
      const overlap = Math.min(to, end) - Math.max(from, week.start.getTime());
      if (overlap > 0) m.needsYouHours += overlap / HOUR;
    }
  }
  m.doneItems.sort((a, b) => a - b);
  m.unproven.sort((a, b) => a - b);
  m.needsYouHours = round1(m.needsYouHours);
  const mid = median(cycles);
  m.medianCycleHours = mid === null ? null : round1(mid);
  m.rightFirstTime = percent(m.rightFirstTimeCount, m.done);
  m.proofRate = percent(m.proven, m.done);

  const logged = mistakes
    .filter((x) => !x.withdrawn && inWeek(Date.parse(x.at), week))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  m.mistakesLogged = logged.length;
  m.highSeverity = logged.filter((x) => x.severity === 'high').length;
  m.redone = logged.filter((x) => x.afterDone).length;
  const causes = new Map<string, MistakeView[]>();
  for (const x of logged)
    if (x.cause !== BLAMELESS)
      causes.set(x.cause, [...(causes.get(x.cause) ?? []), x]);
  m.topCauses = [...causes.entries()]
    .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
    .slice(0, 3)
    .map(([, list]): ScorecardCause => ({
      cause: list[0]!.cause,
      count: list.length,
      examples: list.slice(0, 2).map((x) => ({
        id: x.id,
        what: Array.from(x.what).slice(0, 200).join(''),
        item: x.item,
        severity: x.severity,
        rule: Array.from(x.rule).slice(0, 1000).join(''),
        ruleRef: x.ruleRef,
        fixApproved: x.fixApproved,
      })),
    }));
  if (journal) {
    const first = localDate(week.start);
    const last = localDate(new Date(week.end.getTime() - 1));
    m.journalDone = journal.filter(
      (j) => j.status === 'done' && j.date >= first && j.date <= last,
    ).length;
  }
  return m;
}

/**
 * weekRows gives one row per Orca bot (in Orca's order), then one per bot
 * that only appears in this week's mistakes. Mistakes with no bot at all are
 * counted in `unassigned`.
 */
export function weekRows(
  sources: ScoreSources,
  week: WeekRange,
): { rows: WeekRow[]; unassigned: number } {
  const known = new Set(sources.bots.map((b) => b.id.toLowerCase()));
  const byName = new Map(
    sources.bots.map((b) => [b.name.trim().toLowerCase(), b.id.toLowerCase()]),
  );
  const grouped = new Map<string, MistakeView[]>();
  let unassigned = 0;
  for (const m of sources.mistakes) {
    const key = mistakeKey(m, byName, known);
    if (!key) {
      if (!m.withdrawn && inWeek(Date.parse(m.at), week)) unassigned++;
      continue;
    }
    grouped.set(key, [...(grouped.get(key) ?? []), m]);
  }
  const rows: WeekRow[] = sources.bots.map((b) => {
    const key = b.id.toLowerCase();
    return {
      key,
      bot: { id: b.id, name: b.name },
      inOrca: true,
      metrics: botWeek(
        sources.items[b.id] ?? [],
        sources,
        grouped.get(key) ?? [],
        sources.mistakes,
        sources.journals[key] ?? null,
        week,
      ),
    };
  });
  for (const [key, list] of grouped) {
    if (known.has(key)) continue;
    if (!list.some((x) => !x.withdrawn && inWeek(Date.parse(x.at), week)))
      continue;
    rows.push({
      key,
      bot: { id: list[0]!.bot.id, name: list[0]!.bot.name },
      inOrca: false,
      metrics: botWeek([], sources, list, sources.mistakes, null, week),
    });
  }
  return { rows, unassigned };
}

/** A rate as a whole number, or with one decimal when it is within 1 of the threshold. */
export function rateText(rate: number, threshold: number): string {
  return Math.abs(rate - threshold) < 1
    ? String(Math.floor(rate * 10) / 10)
    : String(Math.round(rate));
}

/**
 * readiness says "Ready for more" when, over the 2 finished weeks, the bot
 * closed enough tasks each week, enough of them right first time and with
 * proof, and logged no more high-severity mistakes than allowed. Otherwise it
 * says "Stabilize first" and why.
 */
export function readiness(
  weeks: { id: string; metrics: BotWeekMetrics }[],
  t: ReadinessThresholds,
): Readiness {
  const reasons: string[] = [];
  for (const w of weeks)
    if (w.metrics.done < t.minDonePerWeek)
      reasons.push(
        `Done ${w.metrics.done} task${w.metrics.done === 1 ? '' : 's'} in ${w.id}; needs at least ${t.minDonePerWeek} a week.`,
      );
  const done = weeks.reduce((n, w) => n + w.metrics.done, 0);
  if (done > 0) {
    // Compared unrounded; one decimal is shown near the threshold, so 79.6%
    // never reads as "80% is below 80%".
    const rft =
      (weeks.reduce((n, w) => n + w.metrics.rightFirstTimeCount, 0) / done) *
      100;
    if (rft < t.rightFirstTime)
      reasons.push(
        `Right first time ${rateText(rft, t.rightFirstTime)}% is below ${t.rightFirstTime}%.`,
      );
    const proof =
      (weeks.reduce((n, w) => n + w.metrics.proven, 0) / done) * 100;
    if (proof < t.proofRate)
      reasons.push(
        `Proof on ${rateText(proof, t.proofRate)}% of done tasks is below ${t.proofRate}%.`,
      );
  } else if (!reasons.length)
    // A threshold of 0 done tasks still needs some work to judge.
    reasons.push(`No tasks done in ${weeks.map((w) => w.id).join(' and ')}.`);
  const high = weeks.reduce((n, w) => n + w.metrics.highSeverity, 0);
  if (high > t.maxHighSeverity)
    reasons.push(
      `${high} high-severity mistake${high === 1 ? '' : 's'} in 2 weeks${t.maxHighSeverity ? `; at most ${t.maxHighSeverity} allowed` : ''}.`,
    );
  return {
    state: reasons.length ? 'stabilize' : 'ready',
    reasons,
    weeks: weeks.map((w) => w.id),
  };
}

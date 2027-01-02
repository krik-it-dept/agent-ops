import type {
  BotItem,
  BotItemLink,
  BotSummary,
  MistakeView,
  Plan,
  SessionSummary,
} from '../shared/contracts';
import { planKey, stage } from './model';

/**
 * The Today screen: one pure function over data the window already reads
 * (bots and their open items, plans, sessions, mistakes). No new IPC.
 */

const HOUR = 3_600_000;
/** An item in progress with no event for longer than this is stuck. */
export const IN_PROGRESS_QUIET_MS = 24 * HOUR;
/** An item waiting for longer than this is stuck. */
export const WAITING_LONG_MS = 3 * 24 * HOUR;
/** A high-severity mistake counts as new for this long, until triaged or withdrawn. */
export const NEW_MISTAKE_MS = 7 * 24 * HOUR;

/** Item statuses that are closed; a closed item never shows on Today. */
export const CLOSED_ITEM_STATUSES = ['done', 'canceled', 'cancelled'];
/** Worker (dispatch link) states that make an item stuck. */
export const BAD_WORKER_STATES = ['failed', 'stopped', 'missing'];
/** Worker states that mean the worker is still running. */
export const RUNNING_WORKER_STATES = [
  'running',
  'started',
  'active',
  'working',
];
/** Worker states that mean the worker ended on purpose; they show nowhere. */
export const FINISHED_WORKER_STATES = [
  'completed',
  'done',
  'finished',
  'succeeded',
  'success',
  'canceled',
  'cancelled',
];

export interface TodayBot {
  bot: Pick<BotSummary, 'id' | 'name' | 'agent' | 'paused'>;
  items: BotItem[];
}
export interface TodayInput {
  bots: TodayBot[];
  /** Plans. */
  plans: Plan[];
  /** Plan keys the ledger marks stale. */
  stale: Record<string, boolean>;
  sessions: SessionSummary[];
  mistakes: MistakeView[];
  now: string;
}

export interface TodayItemRef {
  botId: string;
  botName: string;
  item: BotItem;
}
export interface CurrentWork {
  botId: string;
  botName: string;
  agent: string;
  paused: boolean;
  /** Items in progress. */
  items: BotItem[];
  /** Running workers, with the item they belong to. */
  workers: { item: BotItem; worker: BotItemLink }[];
  /**
   * Workers in any other state (queued, pending, dispatched, unknown), so
   * none vanishes; the window shows their raw state name.
   */
  other: { item: BotItem; worker: BotItemLink }[];
}
export type StuckReason =
  | { kind: 'quiet'; ref: TodayItemRef; since: string }
  | { kind: 'waiting'; ref: TodayItemRef; since: string }
  | { kind: 'worker'; ref: TodayItemRef; worker: BotItemLink }
  | { kind: 'plan-stale'; plan: Plan }
  | { kind: 'plan-blocked'; plan: Plan };
export interface NeedsYou {
  questions: TodayItemRef[];
  plans: Plan[];
  sessions: SessionSummary[];
  mistakes: MistakeView[];
}
export interface Today {
  current: CurrentWork[];
  stuck: StuckReason[];
  needsYou: NeedsYou;
}

const time = (value: string) => {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
};
/** Strictly older than `limit`; an unreadable time never counts. */
const olderThan = (value: string, now: number, limit: number) => {
  const t = time(value);
  return Number.isFinite(t) && now - t > limit;
};
const lower = (s: string) => s.trim().toLowerCase();
export const isClosed = (item: Pick<BotItem, 'status'>) =>
  CLOSED_ITEM_STATUSES.includes(lower(item.status));
const workers = (item: BotItem) =>
  item.links.filter((l) => lower(l.kind) === 'dispatch');
const planDone = (plan: Plan) => lower(stage(plan.status)) === 'done';

export function buildToday(input: TodayInput): Today {
  const now = time(input.now);
  const current: CurrentWork[] = [];
  const stuck: StuckReason[] = [];
  const questions: TodayItemRef[] = [];
  for (const { bot, items } of input.bots) {
    const open = items.filter((i) => !isClosed(i));
    const work: CurrentWork = {
      botId: bot.id,
      botName: bot.name,
      agent: bot.agent,
      paused: bot.paused,
      items: [],
      workers: [],
      other: [],
    };
    for (const item of open) {
      const ref = { botId: bot.id, botName: bot.name, item };
      const status = lower(item.status);
      if (status === 'in_progress') {
        work.items.push(item);
        // The newest event on the item is its update time. A paused bot is
        // quiet on purpose, so its quiet items are not stuck.
        if (!bot.paused && olderThan(item.updatedAt, now, IN_PROGRESS_QUIET_MS))
          stuck.push({ kind: 'quiet', ref, since: item.updatedAt });
      }
      if (status === 'waiting' && olderThan(item.since, now, WAITING_LONG_MS))
        stuck.push({ kind: 'waiting', ref, since: item.since });
      if (status === 'needs_you') questions.push(ref);
      // Dispatch links are in the order Orca recorded them, oldest first, so a
      // failed worker followed by any worker that did not fail is a retry.
      const dispatches = workers(item);
      dispatches.forEach((worker, index) => {
        const state = lower(worker.state);
        if (RUNNING_WORKER_STATES.includes(state))
          work.workers.push({ item, worker });
        else if (BAD_WORKER_STATES.includes(state)) {
          const retried = dispatches
            .slice(index + 1)
            .some((w) => !BAD_WORKER_STATES.includes(lower(w.state)));
          if (!retried) stuck.push({ kind: 'worker', ref, worker });
        } else if (!FINISHED_WORKER_STATES.includes(state))
          work.other.push({ item, worker });
      });
    }
    if (work.items.length || work.workers.length || work.other.length)
      current.push(work);
  }
  const plans = input.plans.filter((p) => !planDone(p));
  for (const plan of plans) {
    if (lower(stage(plan.status)) === 'blocked')
      stuck.push({ kind: 'plan-blocked', plan });
    else if (input.stale[planKey(plan)] === true)
      stuck.push({ kind: 'plan-stale', plan });
  }
  const byTime = (a: string, b: string) => (time(a) || 0) - (time(b) || 0);
  questions.sort((a, b) => byTime(a.item.since, b.item.since));
  return {
    current,
    stuck,
    needsYou: {
      questions,
      plans: plans.filter((p) => /^waiting for owner/i.test(p.status)),
      sessions: input.sessions.filter((s) => s.state === 'waiting'),
      mistakes: input.mistakes.filter(
        (m) =>
          m.severity === 'high' &&
          !m.withdrawn &&
          !m.triaged &&
          Number.isFinite(time(m.at)) &&
          !olderThan(m.at, now, NEW_MISTAKE_MS),
      ),
    },
  };
}

/** What Today knows about one source: it answered, is being read, or could not be read. */
export type SourceState = 'ready' | 'reading' | 'failed';
export interface TodaySources {
  plans: SourceState;
  bots: SourceState;
  sessions: SourceState;
  mistakes: SourceState;
}
const listed = (names: string[]) =>
  names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/**
 * What a section may not claim yet, or '' when every source it needs has
 * answered. "Nothing" is true only then. `shown` is the number of entries from
 * the other sources, or from an earlier read.
 */
export function notKnown(
  sources: TodaySources,
  needs: readonly (keyof TodaySources)[],
  shown = 0,
): string {
  const of = (state: SourceState) =>
    listed(needs.filter((name) => sources[name] === state));
  const failed = of('failed');
  const reading = of('reading');
  return [
    failed &&
      `${shown ? 'May be incomplete' : 'Not known'}: ${failed} could not be read.`,
    reading && `Reading ${reading}…`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** Which bots' items are missing on Today or are old, in plain sentences. */
export function botGaps(
  bots: readonly Pick<BotSummary, 'name' | 'server' | 'unread'>[],
  when: (at: string) => string,
): string[] {
  const remote = bots.filter((b) => b.server).map((b) => b.name);
  return [
    ...(remote.length
      ? [
          `Not included: ${listed(remote)}, on another server. Agent Ops reads only this PC's bots.`,
        ]
      : []),
    ...bots
      .filter((b) => !b.server && b.unread)
      .map((b) =>
        b.unread!.checkedAt
          ? `Items of ${b.name} are from ${when(b.unread!.checkedAt)}.`
          : `Items of ${b.name} were never read.`,
      ),
  ];
}

/** How many things wait on the owner, for the tab badge. */
export function needsYouCount(today: Today) {
  const n = today.needsYou;
  return (
    n.questions.length + n.plans.length + n.sessions.length + n.mistakes.length
  );
}

import { describe, expect, it } from 'vitest';
import type {
  BotItem,
  BotItemLink,
  MistakeView,
  Plan,
  SessionSummary,
} from '../shared/contracts';
import {
  botGaps,
  buildToday,
  IN_PROGRESS_QUIET_MS,
  NEW_MISTAKE_MS,
  needsYouCount,
  notKnown,
  WAITING_LONG_MS,
  type TodayInput,
} from './today';

const NOW = '2026-12-16T12:00:00.000Z';
const ago = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString();
const H = 3_600_000;

let n = 0;
function item(over: Partial<BotItem> = {}): BotItem {
  n += 1;
  return {
    uid: `uid-${n}`,
    number: n,
    title: `Item ${n}`,
    status: 'in_progress',
    doneMeans: '',
    question: '',
    waitingOn: '',
    since: ago(H),
    updatedAt: ago(H),
    links: [],
    ...over,
  };
}
const worker = (state: string, kind = 'dispatch'): BotItemLink => ({
  kind,
  ref: `ctx_${state}`,
  title: `Worker ${state}`,
  state,
  agent: 'claude',
});
function plan(over: Partial<Plan> = {}): Plan {
  return {
    project: 'p',
    projectName: 'P',
    repo: 'r',
    root: '',
    gh: '',
    name: over.name ?? 'plan',
    owner: '',
    goal: '',
    spec: '',
    next: '',
    status: 'Implementing',
    tone: 'doing',
    step: 0,
    mtime: NOW,
    revision: '',
    decisions: [],
    questions: [],
    milestones: [],
    steps: [],
    source: 'tasks',
    workspace: 'w',
    file: 'plan.md',
    ...over,
  } as Plan;
}
function session(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's',
    agent: 'claude',
    cwd: 'C:/x',
    workspace: 'w',
    startedAt: ago(H),
    lastAt: ago(H),
    state: 'active',
    waiting: '',
    lastPrompt: '',
    todos: [],
    notes: [],
    compactions: 0,
    ...over,
  };
}
function mistake(over: Partial<MistakeView> = {}): MistakeView {
  return {
    id: 'm',
    at: ago(H),
    bot: { id: '', name: 'Bot' },
    agent: '',
    cause: 'other',
    severity: 'high',
    loggedCause: 'other',
    what: 'x',
    why: '',
    rule: '',
    ruleRef: '',
    item: '',
    afterDone: false,
    foundBy: 'self',
    cwd: '',
    triaged: false,
    withdrawn: false,
    fixApproved: false,
    notes: [],
    recurring: [],
    ...over,
  };
}
const bot = (items: BotItem[], name = 'Bot A') => ({
  bot: { id: `id-${name}`, name, agent: 'claude', paused: false },
  items,
});
const input = (over: Partial<TodayInput> = {}): TodayInput => ({
  bots: [],
  plans: [],
  stale: {},
  sessions: [],
  mistakes: [],
  now: NOW,
  ...over,
});

describe('buildToday: needs you', () => {
  it('lists every live needs_you item with its question, oldest first', () => {
    const a = item({ status: 'needs_you', question: 'Q1?', since: ago(2 * H) });
    const b = item({ status: 'needs_you', question: 'Q2?', since: ago(5 * H) });
    const c = item({ status: 'needs_you', question: 'Q3?' });
    const t = buildToday(input({ bots: [bot([a, b]), bot([c], 'Bot B')] }));
    expect(t.needsYou.questions.map((q) => q.item.question)).toEqual([
      'Q2?',
      'Q1?',
      'Q3?',
    ]);
    expect(t.needsYou.questions[2]!.botName).toBe('Bot B');
  });
  it('never shows a closed item anywhere', () => {
    const closed = ['done', 'canceled', 'Done', 'cancelled'].map((status) =>
      item({
        status,
        question: 'Old?',
        since: ago(30 * 24 * H),
        updatedAt: ago(30 * 24 * H),
        links: [worker('failed'), worker('running')],
      }),
    );
    const t = buildToday(input({ bots: [bot(closed)] }));
    expect(t.needsYou.questions).toEqual([]);
    expect(t.stuck).toEqual([]);
    expect(t.current).toEqual([]);
  });
  it('lists plans waiting for the owner, not done ones', () => {
    const t = buildToday(
      input({
        plans: [
          plan({ name: 'a', status: 'Waiting for owner - pick a date' }),
          plan({ name: 'b', status: 'waiting for owner' }),
          plan({ name: 'c', status: 'Waiting for CI' }),
          plan({ name: 'd', status: 'Done' }),
        ],
      }),
    );
    expect(t.needsYou.plans.map((p) => p.name)).toEqual(['a', 'b']);
  });
  it('lists only waiting sessions', () => {
    const states = ['active', 'waiting', 'idle', 'quiet', 'ended', 'note'];
    const t = buildToday(
      input({
        sessions: states.map((state) =>
          session({ id: state, state: state as SessionSummary['state'] }),
        ),
      }),
    );
    expect(t.needsYou.sessions.map((s) => s.id)).toEqual(['waiting']);
  });
  it('lists new untriaged high-severity mistakes only', () => {
    const t = buildToday(
      input({
        mistakes: [
          mistake({ id: 'new' }),
          mistake({ id: 'edge', at: ago(NEW_MISTAKE_MS) }),
          mistake({ id: 'old', at: ago(NEW_MISTAKE_MS + 1) }),
          mistake({ id: 'medium', severity: 'medium' }),
          mistake({ id: 'withdrawn', withdrawn: true }),
          mistake({ id: 'triaged', triaged: true }),
          mistake({ id: 'bad-time', at: 'nope' }),
        ],
      }),
    );
    expect(t.needsYou.mistakes.map((m) => m.id)).toEqual(['new', 'edge']);
  });
  it('counts all four parts', () => {
    const t = buildToday(
      input({
        bots: [bot([item({ status: 'needs_you', question: 'Q' })])],
        plans: [plan({ status: 'Waiting for owner' })],
        sessions: [session({ state: 'waiting' })],
        mistakes: [mistake()],
      }),
    );
    expect(needsYouCount(t)).toBe(4);
  });
});

describe('buildToday: stuck', () => {
  it('flags in progress only after more than 24 h with no event', () => {
    const at = item({ updatedAt: ago(IN_PROGRESS_QUIET_MS) });
    const over = item({ updatedAt: ago(IN_PROGRESS_QUIET_MS + 1) });
    const t = buildToday(input({ bots: [bot([at, over])] }));
    expect(t.stuck).toHaveLength(1);
    expect(t.stuck[0]).toMatchObject({ kind: 'quiet', ref: { item: over } });
  });
  it('flags waiting only after more than 3 days', () => {
    const at = item({ status: 'waiting', since: ago(WAITING_LONG_MS) });
    const over = item({ status: 'waiting', since: ago(WAITING_LONG_MS + 1) });
    const t = buildToday(input({ bots: [bot([at, over])] }));
    expect(t.stuck).toEqual([
      {
        kind: 'waiting',
        ref: expect.objectContaining({ item: over }),
        since: over.since,
      },
    ]);
  });
  it('does not flag an old planned or needs_you item as quiet', () => {
    const old = ago(10 * 24 * H);
    const t = buildToday(
      input({
        bots: [
          bot([
            item({ status: 'planned', since: old, updatedAt: old }),
            item({ status: 'needs_you', since: old, updatedAt: old }),
          ]),
        ],
      }),
    );
    expect(t.stuck).toEqual([]);
  });
  it('ignores unreadable times', () => {
    const t = buildToday(
      input({
        bots: [
          bot([
            item({ updatedAt: '' }),
            item({ status: 'waiting', since: 'x' }),
          ]),
        ],
      }),
    );
    expect(t.stuck).toEqual([]);
  });
  it('flags failed, stopped and missing workers, not running or completed ones', () => {
    const i = item({
      status: 'planned',
      links: [
        worker('completed'),
        worker('running'),
        worker('failed'),
        worker('Stopped'),
        worker('missing'),
        worker('failed', 'pr'),
      ],
    });
    const t = buildToday(input({ bots: [bot([i])] }));
    expect(
      t.stuck.map((s) => (s.kind === 'worker' ? s.worker.state : s.kind)),
    ).toEqual(['failed', 'Stopped', 'missing']);
  });
  it('does not keep an item stuck on an older failed worker once a retry runs or finished', () => {
    const retried = item({
      status: 'planned',
      links: [worker('failed'), worker('missing'), worker('running')],
    });
    const done = item({
      status: 'planned',
      links: [worker('failed'), worker('completed')],
    });
    const stillBad = item({
      status: 'planned',
      links: [worker('running'), worker('failed')],
    });
    const t = buildToday(input({ bots: [bot([retried, done, stillBad])] }));
    expect(t.stuck).toHaveLength(1);
    expect(t.stuck[0]).toMatchObject({
      kind: 'worker',
      ref: { item: stillBad },
    });
    // The running retry still shows under Current work.
    expect(t.current[0]!.workers.map((w) => w.item.uid)).toEqual([
      retried.uid,
      stillBad.uid,
    ]);
  });
  it('does not flag a quiet in-progress item on a paused bot', () => {
    const quiet = item({ updatedAt: ago(IN_PROGRESS_QUIET_MS + 1) });
    const waiting = item({
      status: 'waiting',
      since: ago(WAITING_LONG_MS + 1),
    });
    const failed = item({ status: 'planned', links: [worker('failed')] });
    const paused = {
      bot: { id: 'p', name: 'Paused', agent: 'claude', paused: true },
      items: [quiet, waiting, failed],
    };
    const t = buildToday(input({ bots: [paused] }));
    expect(t.stuck.map((s) => s.kind)).toEqual(['waiting', 'worker']);
    // The item is still current work, shown with the Paused mark.
    expect(t.current[0]).toMatchObject({ paused: true, items: [quiet] });
  });
  it('reads times with a +07:00 offset as the instant they name', () => {
    // 2026-12-15 19:00 +07:00 is 2026-12-15 12:00 UTC, exactly 24 h before now.
    const at = item({ updatedAt: '2026-12-15T19:00:00.000+07:00' });
    const over = item({ updatedAt: '2026-12-15T18:59:59.999+07:00' });
    // Read as local time without the offset, both would differ by 7 h.
    const waitAt = item({
      status: 'waiting',
      since: '2026-12-13T19:00:00+07:00',
    });
    const waitOver = item({
      status: 'waiting',
      since: '2026-12-13T18:59:59+07:00',
    });
    const t = buildToday(input({ bots: [bot([at, over, waitAt, waitOver])] }));
    expect(
      t.stuck.map((s) =>
        s.kind === 'quiet' || s.kind === 'waiting' ? s.ref.item.uid : '',
      ),
    ).toEqual([over.uid, waitOver.uid]);
  });
  it('flags Blocked and stale plans once each, never done plans', () => {
    const blocked = plan({ name: 'b', status: 'Blocked - no key' });
    const both = plan({ name: 'both', status: 'Blocked' });
    const stale = plan({ name: 's' });
    const doneStale = plan({ name: 'd', status: 'Done' });
    const fine = plan({ name: 'f' });
    const t = buildToday(
      input({
        plans: [blocked, both, stale, doneStale, fine],
        stale: {
          'p/r/both': true,
          'p/r/s': true,
          'p/r/d': true,
          'p/r/f': false,
        },
      }),
    );
    expect(
      t.stuck.map((s) => ('plan' in s ? `${s.kind}:${s.plan.name}` : '')),
    ).toEqual(['plan-blocked:b', 'plan-blocked:both', 'plan-stale:s']);
  });
});

describe('buildToday: current work', () => {
  it('shows per bot its in-progress items and running workers', () => {
    const doing = item({ links: [worker('running'), worker('completed')] });
    const planned = item({ status: 'planned', links: [worker('running')] });
    const t = buildToday(
      input({
        bots: [
          bot([doing, planned]),
          bot([item({ status: 'planned' })], 'Idle'),
        ],
      }),
    );
    expect(t.current).toHaveLength(1);
    expect(t.current[0]!.items).toEqual([doing]);
    expect(t.current[0]!.workers.map((w) => w.item.uid)).toEqual([
      doing.uid,
      planned.uid,
    ]);
  });
  it('shows queued, pending, dispatched and unknown workers with their raw state', () => {
    const states = ['queued', 'Pending', 'dispatched', 'unknown', ''];
    const i = item({
      status: 'planned',
      links: [
        ...states.map((s) => worker(s)),
        worker('completed'),
        worker('failed', 'pr'),
      ],
    });
    const t = buildToday(input({ bots: [bot([i])] }));
    expect(t.stuck).toEqual([]);
    expect(t.current).toHaveLength(1);
    expect(t.current[0]!.items).toEqual([]);
    expect(t.current[0]!.workers).toEqual([]);
    expect(t.current[0]!.other.map((w) => w.worker.state)).toEqual(states);
  });
  it('keeps an item with a queued retry after a failure out of stuck', () => {
    const i = item({
      status: 'planned',
      links: [worker('failed'), worker('queued')],
    });
    const t = buildToday(input({ bots: [bot([i])] }));
    expect(t.stuck).toEqual([]);
    expect(t.current[0]!.other.map((w) => w.worker.state)).toEqual(['queued']);
  });
  it('is empty with no data', () => {
    const t = buildToday(input());
    expect(t).toEqual({
      current: [],
      stuck: [],
      needsYou: { questions: [], plans: [], sessions: [], mistakes: [] },
    });
  });
});

describe('what Today does not know', () => {
  const ready = {
    plans: 'ready',
    bots: 'ready',
    sessions: 'ready',
    mistakes: 'ready',
  } as const;
  it('is empty only when every source a section needs has answered', () => {
    expect(notKnown(ready, ['plans', 'bots'])).toBe('');
    expect(notKnown({ ...ready, mistakes: 'failed' }, ['plans', 'bots'])).toBe(
      '',
    );
    expect(notKnown({ ...ready, bots: 'reading' }, ['plans', 'bots'])).toBe(
      'Reading bots…',
    );
    expect(
      notKnown(
        {
          plans: 'reading',
          bots: 'failed',
          sessions: 'reading',
          mistakes: 'reading',
        },
        ['plans', 'bots', 'sessions', 'mistakes'],
      ),
    ).toBe(
      'Not known: bots could not be read. Reading plans, sessions and mistakes…',
    );
    expect(notKnown({ ...ready, bots: 'failed' }, ['plans', 'bots'], 3)).toBe(
      'May be incomplete: bots could not be read.',
    );
  });
  it('names bots that are missing or old', () => {
    const b = (name: string, server = '', checkedAt?: string) => ({
      name,
      server,
      unread: checkedAt === undefined ? null : { checkedAt, error: 'x' },
    });
    expect(botGaps([b('A')], String)).toEqual([]);
    expect(
      botGaps(
        [b('A'), b('B', 'sample-laptop'), b('C', '', NOW), b('D', '', '')],
        () => 'Yesterday 18:00',
      ),
    ).toEqual([
      "Not included: B, on another server. Agent Ops reads only this PC's bots.",
      'Items of C are from Yesterday 18:00.',
      'Items of D were never read.',
    ]);
  });
});

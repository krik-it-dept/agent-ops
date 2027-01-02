// Scorecard tests on synthetic data only: made-up bots, items and mistakes in
// temporary folders. Times are local, like the scorecard's calendar weeks.

import {
  utimesSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_READINESS,
  type MistakeView,
  type ProofView,
} from '../../../shared/contracts';
import { put, tempDir } from '../../lib/safe-io/test-helpers';
import { contentProblem } from '../backup/rules';
import { logMistake, correctMistake } from '../mistakes/mistakes';
import { logProof } from '../mistakes/proofs';
import { logPaths } from '../mistakes/store';
import { emptyCache, saveCache, type OrcaCache } from '../orca/cache';
import type { BotFiles } from '../orca/files';
import type { CliEvent, CliItem } from '../orca/cli';
import {
  parseConfig,
  parseReadiness,
  serializeConfig,
  defaultConfig,
} from '../settings/config';
import { SettingsStore } from '../settings/config-store';
import { buildScorecard } from './build';
import { runScorecard } from './command';
import { approveFix, listFixes, refTarget, type CatalogMatch } from './fixes';
import {
  botWeek,
  median,
  needsYouPeriods,
  readiness,
  weekRows,
  type ScoreSources,
} from './metrics';
import { ScorecardService } from './service';
import { readSnapshot } from './snapshot';
import { parseWeek, shiftWeek, weekName, weekOf, weekStart } from './week';

const H = 3_600_000;
/** A local time in December 2026. */
const dec = (day: number, hour = 0, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();
const NOW = new Date(2026, 11, 16, 10); // Wednesday of 2026-W51
/** Tuesday of 2026-W52: the grace period of 2026-W50 is over. */
const LATE = new Date(2026, 11, 22, 10);
const W50 = parseWeek('2026-W50', NOW)!;
const W51 = parseWeek('2026-W51', NOW)!;
const ALPHA = 'aaaaaaaa-1111-4111-8111-111111111111';
const BETA = 'bbbbbbbb-2222-4222-8222-222222222222';
const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function item(n: number, over: Partial<CliItem> = {}): CliItem {
  return {
    uid: uid(n),
    number: n,
    title: `Sample task ${n}`,
    status: 'done',
    doneMeans: '',
    question: null,
    wait: null,
    links: [],
    lastEventId: null,
    createdAt: dec(1),
    updatedAt: dec(1),
    closedAt: null,
    ...over,
  };
}
let eventId = 0;
const status = (at: number, from: string, to: string): CliEvent => ({
  id: `e${++eventId}`,
  kind: 'status',
  at,
  data: { from, to },
});
function mistake(over: Partial<MistakeView> = {}): MistakeView {
  return {
    id: `m-${uid(++eventId).replace(/^0{8}/, 'cccccccc')}`,
    at: new Date(dec(9, 12)).toISOString(),
    bot: { id: ALPHA, name: 'Sample Alpha' },
    agent: 'Claude',
    cause: 'skipped-verification',
    severity: 'medium',
    loggedCause: 'skipped-verification',
    what: 'Said done before the check ran',
    why: '',
    rule: 'Run the check first',
    ruleRef: '',
    item: '',
    afterDone: false,
    foundBy: 'owner',
    cwd: '',
    triaged: false,
    withdrawn: false,
    fixApproved: false,
    notes: [],
    recurring: [],
    ...over,
  };
}
const proof = (item: string): ProofView => ({
  id: `p-${uid(++eventId)}`,
  at: new Date(dec(9)).toISOString(),
  kind: 'test',
  item,
  ref: 'C:/sample/test-output.txt',
  note: '',
  bot: { id: ALPHA, name: 'Sample Alpha' },
});
/** A catalog item as the fix check sees it. */
function match(
  name: string,
  kind: 'rule' | 'skill',
  lastChanged: string,
  inRepo = true,
): CatalogMatch {
  return {
    name,
    kind,
    lastChanged,
    inRepo,
    locations: [
      inRepo
        ? { source: 'repo-skills', label: 'agent-skills/skills', path: 'C:/x' }
        : { source: 'claude-skills', label: '~/.claude/skills', path: 'C:/y' },
    ],
  };
}
function sources(over: Partial<ScoreSources> = {}): ScoreSources {
  return {
    bots: [
      { id: ALPHA, name: 'Sample Alpha' },
      { id: BETA, name: 'Sample Beta' },
    ],
    items: {},
    history: {},
    mistakes: [],
    proofs: [],
    journals: {},
    now: NOW,
    ...over,
  };
}
const history = (pairs: [CliItem, CliEvent[]][]) =>
  Object.fromEntries(
    pairs.map(([i, events]) => [
      i.uid,
      { lastEventId: events.at(-1)?.id ?? null, events },
    ]),
  );

describe('calendar weeks', () => {
  it('start on Monday 00:00 local time and are named by ISO week', () => {
    expect(W50.start).toEqual(new Date(2026, 11, 7));
    expect(W50.end).toEqual(new Date(2026, 11, 14));
    // Sunday evening still belongs to the week that started on Monday.
    expect(weekOf(new Date(2026, 11, 13, 23, 59)).id).toBe('2026-W50');
    expect(weekOf(new Date(2026, 11, 14, 0, 0)).id).toBe('2026-W51');
    expect(weekStart(new Date(2026, 11, 16, 10))).toEqual(
      new Date(2026, 11, 14),
    );
    expect(weekName(weekStart(new Date(2026, 0, 1)))).toBe('2026-W01');
    expect(weekName(weekStart(new Date(2027, 0, 1)))).toBe('2026-W53');
    expect(parseWeek('2026-W53', NOW)?.start).toEqual(new Date(2026, 11, 28));
    expect(parseWeek('2025-W53', NOW)).toBeNull();
    expect(parseWeek('last', NOW)?.id).toBe('2026-W50');
    expect(parseWeek('this', NOW)?.id).toBe('2026-W51');
    expect(shiftWeek(W51, -2).id).toBe('2026-W49');
    for (const bad of ['2026-W00', '2026-W54', '../x', '2026-50', 'next'])
      expect(parseWeek(bad, NOW)).toBeNull();
  });
});

describe('weekly metrics', () => {
  it('counts done tasks exactly as the item status events say for a past week', () => {
    const a = item(1, { closedAt: dec(8, 9) });
    const b = item(2, { closedAt: dec(4, 9) });
    const c = item(3, { closedAt: dec(15, 9) }); // reopened and done again later
    const d = item(4, { closedAt: dec(10, 9) }); // no events cached: closedAt counts
    const e = item(5, { closedAt: dec(15) });
    const f = item(6, { status: 'canceled', closedAt: dec(11) });
    const g = item(7, { status: 'in_progress', createdAt: dec(9) });
    const events = history([
      [
        a,
        [
          status(dec(2), 'planned', 'in_progress'),
          status(dec(8, 9), 'in_progress', 'done'),
        ],
      ],
      [b, [status(dec(4, 9), 'in_progress', 'done')]],
      [
        c,
        [
          status(dec(12, 9), 'in_progress', 'done'),
          status(dec(14, 8), 'done', 'in_progress'),
          status(dec(15, 9), 'in_progress', 'done'),
        ],
      ],
      [e, [status(dec(15), 'in_progress', 'done')]],
      [f, [status(dec(11), 'planned', 'canceled')]],
    ]);
    const items = [a, b, c, d, e, f, g];
    const m = botWeek(items, sources({ history: events }), [], [], null, W50);
    // The events say: a (8 Dec) and c (12 Dec) moved to done in W50; d has no
    // events and closed on 10 Dec.
    const fromEvents = Object.values(events)
      .flatMap((h) => h.events)
      .filter(
        (ev) =>
          ev.data?.to === 'done' &&
          ev.at >= W50.start.getTime() &&
          ev.at < W50.end.getTime(),
      ).length;
    expect(fromEvents).toBe(2);
    expect(m.done).toBe(fromEvents + 1);
    expect(m.doneItems).toEqual([1, 3, 4]);
    expect(m.canceled).toBe(1);
    expect(m.opened).toBe(1);
    const next = botWeek(
      items,
      sources({ history: events }),
      [],
      [],
      null,
      W51,
    );
    expect(next.doneItems).toEqual([3, 5]);
  });

  it('takes the median cycle time from created to done', () => {
    expect(median([])).toBeNull();
    expect(median([30, 10, 20])).toBe(20);
    expect(median([40, 10, 30, 20])).toBe(25);
    const items = [10, 20, 40].map((h, i) =>
      item(i + 1, { createdAt: dec(8) - h * H, closedAt: dec(8) }),
    );
    expect(botWeek(items, sources(), [], [], null, W50).medianCycleHours).toBe(
      20,
    );
    const even = [10, 20, 31, 40].map((h, i) =>
      item(i + 1, { createdAt: dec(9) - h * H, closedAt: dec(9) }),
    );
    expect(botWeek(even, sources(), [], [], null, W50).medianCycleHours).toBe(
      25.5,
    );
  });

  it('counts needs_you periods and the hours inside the week only', () => {
    const a = item(1, { status: 'in_progress', updatedAt: dec(15, 2) });
    const events = history([
      [
        a,
        [
          status(dec(7, 10), 'in_progress', 'needs_you'),
          status(dec(7, 14), 'needs_you', 'in_progress'),
          // Sunday 22:00 to Monday 02:00: 2 hours in W50, 2 in W51.
          status(dec(13, 22), 'in_progress', 'needs_you'),
          status(dec(14, 2), 'needs_you', 'in_progress'),
        ],
      ],
    ]);
    const m = botWeek([a], sources({ history: events }), [], [], null, W50);
    expect(m.needsYouTimes).toBe(2);
    expect(m.needsYouHours).toBe(6);
    const next = botWeek([a], sources({ history: events }), [], [], null, W51);
    expect(next.needsYouTimes).toBe(0);
    expect(next.needsYouHours).toBe(2);
    // Still waiting on the owner, with no cached events: from the question until now.
    const open = item(2, {
      status: 'needs_you',
      question: { text: 'Which option?', at: dec(16, 7) },
      updatedAt: dec(16, 7),
    });
    expect(needsYouPeriods(open, [], NOW.getTime())).toEqual([
      [dec(16, 7), NOW.getTime()],
    ]);
    const live = botWeek([open], sources(), [], [], null, W51);
    expect(live).toMatchObject({ needsYouTimes: 1, needsYouHours: 3 });
  });

  it('counts right first time and proof per done task, with mistakes logged next to them', () => {
    const done = (n: number, links: CliItem['links'] = []) =>
      item(n, { closedAt: dec(9, n), links });
    const worker = (state: string) => ({
      kind: 'dispatch',
      ref: 'ctx_sample',
      title: 'Sample worker',
      state,
      agent: 'claude',
    });
    const items = [
      done(1),
      done(2),
      done(3, [worker('failed'), worker('completed')]),
      done(4),
      done(5),
      done(6, [worker('completed')]),
    ];
    const all = [
      mistake({ item: '#2' }),
      mistake({ item: '#4', cause: 'environment' }),
      mistake({ item: '#5', withdrawn: true }),
      // Logged by another bot, against this bot's item: still not right first time.
      mistake({ item: '#6', bot: { id: BETA, name: 'Sample Beta' } }),
    ];
    const own = all.filter((m) => m.bot.id === ALPHA);
    const m = botWeek(
      items,
      sources({ proofs: [proof('#1'), proof('#2'), proof('#9')] }),
      own,
      all,
      null,
      W50,
    );
    expect(m.done).toBe(6);
    expect(m.rightFirstTimeCount).toBe(3); // 1, 4 (environment), 5 (withdrawn)
    expect(m.rightFirstTime).toBe(50);
    expect(m.workerFailures).toBe(1);
    expect(m.proven).toBe(2);
    expect(m.proofRate).toBe(33.3);
    expect(m.unproven).toEqual([3, 4, 5, 6]);
    expect(m.mistakesLogged).toBe(2); // the withdrawn one is left out
  });

  it('gives the top 3 causes with examples and leaves environment out', () => {
    const at = (h: number) => new Date(dec(8, h)).toISOString();
    const list = [
      mistake({ cause: 'regression', at: at(1), what: 'Old one' }),
      mistake({ cause: 'regression', at: at(5), what: 'Newest one' }),
      mistake({ cause: 'regression', at: at(3), what: 'Middle one' }),
      mistake({ cause: 'stale-context', at: at(2) }),
      mistake({ cause: 'stale-context', at: at(2) }),
      mistake({
        cause: 'tool-misuse',
        at: at(2),
        severity: 'high',
        afterDone: true,
      }),
      mistake({ cause: 'other', at: at(2) }),
      mistake({ cause: 'environment', at: at(2) }),
      mistake({ cause: 'environment', at: at(2) }),
      mistake({ cause: 'environment', at: at(2) }),
      mistake({ cause: 'environment', at: at(2) }),
    ];
    const m = botWeek([], sources(), list, list, null, W50);
    expect(m.topCauses.map((c) => [c.cause, c.count])).toEqual([
      ['regression', 3],
      ['stale-context', 2],
      ['other', 1],
    ]);
    expect(m.topCauses[0]!.examples.map((e) => e.what)).toEqual([
      'Newest one',
      'Middle one',
    ]);
    expect(m).toMatchObject({ mistakesLogged: 11, highSeverity: 1, redone: 1 });
  });

  it('gives an empty week zeros and no rates instead of failing', () => {
    const { rows, unassigned } = weekRows(sources(), W50);
    expect(unassigned).toBe(0);
    expect(rows.map((r) => r.bot.name)).toEqual([
      'Sample Alpha',
      'Sample Beta',
    ]);
    for (const r of rows)
      expect(r.metrics).toMatchObject({
        done: 0,
        medianCycleHours: null,
        rightFirstTime: null,
        proofRate: null,
        needsYouHours: 0,
        mistakesLogged: 0,
        topCauses: [],
        journalDone: null,
      });
    expect(
      readiness(
        [{ id: '2026-W50', metrics: rows[0]!.metrics }],
        DEFAULT_READINESS,
      ),
    ).toEqual({
      state: 'stabilize',
      reasons: ['Done 0 tasks in 2026-W50; needs at least 5 a week.'],
      weeks: ['2026-W50'],
    });
  });

  it('shows bots with no logs, and bots that only appear in the logs', () => {
    const items = { [ALPHA]: [1, 2].map((n) => item(n, { closedAt: dec(9) })) };
    const { rows, unassigned } = weekRows(
      sources({
        items,
        journals: {
          [ALPHA]: [
            { date: '2026-12-09', item: 1, status: 'done', title: 'One' },
            { date: '2026-12-09', item: 2, status: 'done', title: 'Two' },
            { date: '2026-12-14', item: 3, status: 'done', title: 'Next week' },
          ],
        },
        mistakes: [
          mistake({ bot: { id: '', name: 'sample alpha' } }),
          mistake({ bot: { id: '', name: 'Sample Gamma' } }),
          mistake({ bot: { id: '', name: '' } }),
          mistake({
            bot: { id: '', name: 'Sample Old' },
            at: new Date(dec(1)).toISOString(),
          }),
        ],
      }),
      W50,
    );
    const alpha = rows.find((r) => r.bot.id === ALPHA)!.metrics;
    // No proof was logged at all: proof is 0% and the row says 1 mistake logged.
    expect(alpha).toMatchObject({
      done: 2,
      rightFirstTime: 100,
      proofRate: 0,
      mistakesLogged: 1,
      journalDone: 2,
    });
    const beta = rows.find((r) => r.bot.id === BETA)!;
    expect(beta.metrics.mistakesLogged).toBe(0);
    expect(beta.metrics.journalDone).toBeNull();
    const gamma = rows.find((r) => r.bot.name === 'Sample Gamma')!;
    expect(gamma.inOrca).toBe(false);
    expect(gamma.metrics.mistakesLogged).toBe(1);
    expect(rows.some((r) => r.bot.name === 'Sample Old')).toBe(false);
    expect(unassigned).toBe(1);
  });

  it('says Ready for more only when every threshold holds over 2 weeks', () => {
    const good = {
      ...botWeek(
        [1, 2, 3, 4, 5].map((n) => item(n, { closedAt: dec(9) })),
        sources({ proofs: [1, 2, 3, 4, 5].map((n) => proof(`#${n}`)) }),
        [],
        [],
        null,
        W50,
      ),
    };
    expect(good).toMatchObject({
      done: 5,
      rightFirstTime: 100,
      proofRate: 100,
    });
    const two = (a: typeof good, b: typeof good) => [
      { id: '2026-W50', metrics: a },
      { id: '2026-W49', metrics: b },
    ];
    expect(readiness(two(good, good), DEFAULT_READINESS)).toEqual({
      state: 'ready',
      reasons: [],
      weeks: ['2026-W50', '2026-W49'],
    });
    const shaky = {
      ...good,
      rightFirstTimeCount: 3,
      proven: 4,
      highSeverity: 1,
    };
    // 8 of 10 right first time and 9 of 10 proven meet 80% and 90% exactly.
    expect(readiness(two(good, shaky), DEFAULT_READINESS).reasons).toEqual([
      '1 high-severity mistake in 2 weeks.',
    ]);
    const worse = { ...good, done: 4, rightFirstTimeCount: 2, proven: 2 };
    expect(readiness(two(good, worse), DEFAULT_READINESS).reasons).toEqual([
      'Done 4 tasks in 2026-W49; needs at least 5 a week.',
      'Right first time 78% is below 80%.',
      'Proof on 78% of done tasks is below 90%.',
    ]);
    // Rates are compared unrounded and shown with a decimal near the threshold.
    const near = { ...good, done: 49, rightFirstTimeCount: 39, proven: 49 };
    const almost = { ...good, done: 50, rightFirstTimeCount: 40, proven: 50 };
    expect(readiness(two(near, almost), DEFAULT_READINESS).reasons).toEqual([
      'Right first time 79.7% is below 80%.',
    ]);
    // Nothing done is never Ready, even with a threshold of 0.
    const none = { ...good, done: 0, rightFirstTimeCount: 0, proven: 0 };
    expect(
      readiness(two(none, none), { ...DEFAULT_READINESS, minDonePerWeek: 0 }),
    ).toMatchObject({
      state: 'stabilize',
      reasons: ['No tasks done in 2026-W50 and 2026-W49.'],
    });
    // The owner's own thresholds.
    expect(
      readiness(two(good, worse), {
        minDonePerWeek: 4,
        rightFirstTime: 70,
        proofRate: 70,
        maxHighSeverity: 0,
      }).state,
    ).toBe('ready');
  });
});

/** Temporary data, agent data and home folders, a cache and some logs. */
async function world() {
  const root = tempDir();
  const data = path.join(root, 'data');
  const agentData = path.join(root, 'agent-skills');
  const home = path.join(root, 'home');
  mkdirSync(data, { recursive: true });
  mkdirSync(agentData, { recursive: true });
  put(
    path.join(home, '.orca', 'bots', 'alpha-folder', 'bot.json'),
    JSON.stringify({ id: ALPHA, name: 'Sample Alpha', agent: 'claude' }),
  );
  put(
    path.join(
      home,
      '.orca',
      'bots',
      'alpha-folder',
      'memory',
      'journal',
      '2026-12.md',
    ),
    '# Journal\n- 2026-12-08 | item #1 | done | One\n- 2026-12-09 | item #2 | done | Two\n',
  );
  const done = [1, 2].map((n) =>
    item(n, {
      closedAt: dec(7 + n, 9),
      createdAt: dec(7, 9),
      updatedAt: dec(7 + n, 9),
    }),
  );
  const cache: OrcaCache = {
    ...emptyCache(),
    checkedAt: NOW.toISOString(),
    bots: [
      { id: ALPHA, name: 'Sample Alpha', agent: 'claude', paused: false },
      { id: BETA, name: 'Sample Beta', agent: 'codex', paused: false },
    ],
    items: { [ALPHA]: done, [BETA]: [] },
    history: history(
      done.map((i) => [i, [status(i.closedAt!, 'in_progress', 'done')]]),
    ),
  };
  await saveCache(data, cache);
  const paths = logPaths(data, agentData);
  const at = new Date(dec(9, 15));
  const { id } = await logMistake(
    paths,
    {
      bot: { id: ALPHA, name: 'Sample Alpha' },
      agent: 'Claude',
      severity: 'medium',
      cause: 'skipped-verification',
      what: 'Said done before the check ran',
      why: 'Skipped the check',
      rule: 'Run the check before saying done',
      ruleRef: '',
      item: '#2',
      afterDone: true,
      foundBy: 'owner',
      cwd: '',
    },
    at,
  );
  await logProof(
    paths,
    {
      kind: 'test',
      item: '#1',
      ref: 'C:/sample/out.txt',
      note: '',
      bot: { id: ALPHA, name: 'Sample Alpha' },
      cwd: '',
    },
    at,
  );
  const context = (now = NOW) => ({
    dataDir: data,
    agentDataDir: agentData,
    homeDir: home,
    thresholds: DEFAULT_READINESS,
    now,
  });
  return { root, data, agentData, home, paths, mistakeId: id, cache, context };
}

/** Every file under a folder with its bytes, to prove what changed. */
function tree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(p, readFileSync(p, 'base64'));
    }
  };
  walk(dir);
  return out;
}

describe('buildScorecard and frozen snapshots', () => {
  it('freezes a finished week once, after the grace period, and never rewrites it', async () => {
    const w = await world();
    await saveCache(w.data, { ...w.cache, checkedAt: LATE.toISOString() });
    const first = await buildScorecard(w.context(LATE), '2026-W50');
    expect(first.week).toMatchObject({
      id: '2026-W50',
      complete: true,
      frozen: true,
    });
    const alpha = first.rows.find((r) => r.bot.id === ALPHA)!;
    expect(alpha.week).toMatchObject({
      done: 2,
      doneItems: [1, 2],
      rightFirstTime: 50,
      proofRate: 50,
      redone: 1,
      mistakesLogged: 1,
      journalDone: 2,
    });
    expect(alpha.week.topCauses[0]).toMatchObject({
      cause: 'skipped-verification',
      count: 1,
    });
    const file = path.join(w.agentData, 'logs', 'scorecards', '2026-W50.json');
    const bytes = readFileSync(file, 'utf8');
    const time = statSync(file).mtimeMs;
    expect(
      (await readSnapshot(path.dirname(file), '2026-W50'))?.rows,
    ).toHaveLength(2);
    // The cache later drops the items: the frozen week keeps its numbers.
    await saveCache(w.data, { ...w.cache, items: {}, history: {} });
    const again = await buildScorecard(
      w.context(new Date(dec(30))),
      '2026-W50',
    );
    expect(again.rows.find((r) => r.bot.id === ALPHA)!.week.done).toBe(2);
    expect(readFileSync(file, 'utf8')).toBe(bytes);
    expect(statSync(file).mtimeMs).toBe(time);
    // This week is in progress and last week is in its grace period: neither is frozen.
    const now = await buildScorecard(w.context(LATE), 'this');
    expect(now.week).toMatchObject({
      id: '2026-W52',
      complete: false,
      frozen: false,
    });
    expect(now.previous).toMatchObject({ id: '2026-W51', frozen: false });
    expect(now.readinessWeeks).toEqual(['2026-W51', '2026-W50']);
    expect(readdirSync(path.dirname(file))).toEqual([
      '2026-W49.json',
      '2026-W50.json',
    ]);
  });

  it('keeps a finished week live for 7 days, so a late mistake still lowers right first time', async () => {
    const w = await world();
    const before = await buildScorecard(w.context(), '2026-W50');
    expect(before.week).toMatchObject({ complete: true, frozen: false });
    expect(before.problems.join(' ')).toContain('2026-W50 is not final');
    expect(
      before.rows.find((r) => r.bot.id === ALPHA)!.week.rightFirstTime,
    ).toBe(50);
    // Logged on Tuesday after the week ended, against item #1 closed in it.
    await logMistake(
      w.paths,
      {
        bot: { id: ALPHA, name: 'Sample Alpha' },
        agent: 'Claude',
        severity: 'low',
        cause: 'incomplete-change',
        what: 'Left a step of item 1 undone',
        why: '',
        rule: '',
        ruleRef: '',
        item: '#1',
        afterDone: true,
        foundBy: 'owner',
        cwd: '',
      },
      new Date(dec(15, 9)),
    );
    const late = await buildScorecard(w.context(), '2026-W50');
    expect(late.week.frozen).toBe(false);
    expect(late.rows.find((r) => r.bot.id === ALPHA)!.week.rightFirstTime).toBe(
      0,
    );
    // After the grace period, an Orca read and a full history read freeze it with that mistake.
    const stale = {
      ...w.cache,
      checkedAt: LATE.toISOString(),
      items: {
        [ALPHA]: w.cache.items[ALPHA]!.map((i) => ({
          ...i,
          lastEventId: 'e999',
        })),
      },
    };
    await saveCache(w.data, stale);
    const waiting = await buildScorecard(w.context(LATE), '2026-W50');
    expect(waiting.week.frozen).toBe(false);
    expect(waiting.problems.join(' ')).toContain(
      'item history is read in full',
    );
    await saveCache(w.data, { ...w.cache, checkedAt: LATE.toISOString() });
    const frozen = await buildScorecard(w.context(LATE), '2026-W50');
    expect(frozen.week.frozen).toBe(true);
    expect(
      frozen.rows.find((r) => r.bot.id === ALPHA)!.week.rightFirstTime,
    ).toBe(0);
  });

  it('never freezes a week while a log could not be read in full', async () => {
    const w = await world();
    await saveCache(w.data, { ...w.cache, checkedAt: LATE.toISOString() });
    // The proofs of the week's month cannot be read: it is a folder now.
    const month = path.join(w.paths.proofs, '2026-12.jsonl');
    const saved = readFileSync(month);
    rmSync(month);
    mkdirSync(month);
    const partial = await buildScorecard(w.context(LATE), '2026-W50');
    expect(partial.week.frozen).toBe(false);
    expect(partial.problems.join(' ')).toContain(
      '2026-W50 is not final: it is not frozen while a log or journal could not be read',
    );
    expect(await readSnapshot(w.paths.scorecards, '2026-W50')).toBeNull();
    rmdirSync(month);
    writeFileSync(month, saved);
    const whole = await buildScorecard(w.context(LATE), '2026-W50');
    expect(whole.week.frozen).toBe(true);
  });

  it('freezes a week past a bad log line from before it, but not past one it may depend on', async () => {
    const w = await world();
    await saveCache(w.data, { ...w.cache, checkedAt: LATE.toISOString() });
    const month = path.join(w.paths.mistakes, '2026-12.jsonl');
    const lines = readFileSync(month, 'utf8');
    // A cut line written on 2 Dec, before 2026-W50 and its items: shown, never blocking.
    const early = `{"v":1,"id":"m-cut","at":"${new Date(dec(2, 9)).toISOString()}","kind":"logg\n`;
    writeFileSync(month, early + lines);
    const s = await buildScorecard(w.context(LATE), '2026-W50');
    expect(s.problems).toContain(
      '1 line in 2026-12.jsonl could not be read and was left out.',
    );
    expect(s.week.frozen).toBe(true);
  });

  it('never freezes a week past a bad log line dated in it, after it, or not dated at all', async () => {
    for (const bad of [
      `{"v":1,"id":"m-cut","at":"${new Date(dec(10, 9)).toISOString()}","kind":"logg`,
      `{"v":1,"id":"p-cut","at":"${new Date(dec(15, 9)).toISOString()}","kind":"te`,
      '{"v":1,"id":"m-cu',
      'not json at all',
    ]) {
      const w = await world();
      await saveCache(w.data, { ...w.cache, checkedAt: LATE.toISOString() });
      const month = path.join(w.paths.mistakes, '2026-12.jsonl');
      writeFileSync(month, readFileSync(month, 'utf8') + bad + '\n');
      const s = await buildScorecard(w.context(LATE), '2026-W50');
      expect(s.week.frozen, bad).toBe(false);
      expect(s.problems.join(' ')).toContain(
        '2026-W50 is not final: it is not frozen while a log or journal could not be read',
      );
      expect(await readSnapshot(w.paths.scorecards, '2026-W50')).toBeNull();
    }
  });

  it('never freezes a week past a bad line whose time is outside its own month file', async () => {
    const w = await world();
    await saveCache(w.data, { ...w.cache, checkedAt: LATE.toISOString() });
    // A cut line in the December file that claims 2 November: its time cannot
    // be trusted, so it counts up to the end of December.
    const month = path.join(w.paths.mistakes, '2026-12.jsonl');
    const cut = `{"v":1,"id":"m-cut","at":"2026-11-02T02:00:00.000Z","kind":"logg\n`;
    writeFileSync(month, cut + readFileSync(month, 'utf8'));
    const s = await buildScorecard(w.context(LATE), '2026-W50');
    expect(s.week.frozen).toBe(false);
    expect(await readSnapshot(w.paths.scorecards, '2026-W50')).toBeNull();
  });

  it('never freezes a week while a log folder could not be read at all', async () => {
    const w = await world();
    await saveCache(w.data, { ...w.cache, checkedAt: LATE.toISOString() });
    // The proofs folder is a file now: none of its months can be read.
    rmSync(w.paths.proofs, { recursive: true, force: true });
    writeFileSync(w.paths.proofs, 'not a folder\n');
    const s = await buildScorecard(w.context(LATE), '2026-W50');
    expect(s.problems.join(' ')).toContain('could not be read');
    expect(s.week.frozen).toBe(false);
    expect(await readSnapshot(w.paths.scorecards, '2026-W50')).toBeNull();
  });

  it('never freezes a week past a bad line older than the week but newer than one of its items', async () => {
    const w = await world();
    // Item #1, done in 2026-W50, was opened on 1 Dec: a proof for it may date from then.
    const items = {
      ...w.cache.items,
      [ALPHA]: w.cache.items[ALPHA]!.map((i) =>
        i.number === 1 ? { ...i, createdAt: dec(1, 9) } : i,
      ),
    };
    await saveCache(w.data, {
      ...w.cache,
      items,
      checkedAt: LATE.toISOString(),
    });
    const month = path.join(w.paths.proofs, '2026-12.jsonl');
    const cut = `{"v":1,"id":"p-cut","at":"${new Date(dec(2, 9)).toISOString()}","kind":"te\n`;
    writeFileSync(month, cut + readFileSync(month, 'utf8'));
    const s = await buildScorecard(w.context(LATE), '2026-W50');
    expect(s.week.frozen).toBe(false);
    // The month before every item and week is read in part: that never blocks.
    const old = path.join(w.paths.proofs, '2026-11.jsonl');
    writeFileSync(month, readFileSync(month, 'utf8').replace(cut, ''));
    mkdirSync(old);
    const t = await buildScorecard(w.context(LATE), '2026-W50');
    expect(t.problems).toContain(
      '2026-11.jsonl is not a regular file and was skipped.',
    );
    expect(t.week.frozen).toBe(true);
  });

  it('keeps every row when one bot could not be read, says so, and freezes nothing newer than its last read', async () => {
    const w = await world();
    const far = 'dddddddd-3333-4333-8333-333333333333';
    const cache: OrcaCache = {
      ...w.cache,
      checkedAt: LATE.toISOString(),
      bots: [
        ...w.cache.bots,
        {
          id: far,
          name: 'Sample Coach',
          agent: 'claude',
          paused: false,
          server: 'sample-laptop',
        },
      ],
      unread: {
        [ALPHA]: {
          checkedAt: new Date(dec(10)).toISOString(),
          error: 'Orca did not answer.',
        },
      },
    };
    await saveCache(w.data, cache);
    const s = await buildScorecard(w.context(LATE), '2026-W50');
    const row = (id: string) => s.rows.find((r) => r.bot.id === id)!;
    expect(row(ALPHA).unread?.error).toBe('Orca did not answer.');
    expect(row(ALPHA).week.done).toBe(2);
    expect(row(BETA)).toMatchObject({ server: '', unread: null });
    expect(row(far)).toMatchObject({ server: 'sample-laptop', unread: null });
    expect(s.problems.join(' ')).toContain(
      'Sample Alpha is out of date: Orca could not read it (Orca did not answer.).',
    );
    // The bot that holds up the frozen weeks is named.
    expect(
      s.problems.find((p) => p.startsWith('Sample Alpha is out of date')),
    ).toContain('No later week becomes final until Orca can read it.');
    expect(s.week.frozen).toBe(false);
    expect(await readSnapshot(w.paths.scorecards, '2026-W50')).toBeNull();
    const text = await runScorecard(['--week', '2026-W50'], {
      ...w.context(LATE),
      now: () => LATE,
    });
    expect(text.stdout).toContain(
      'Sample Coach: On another Orca server (sample-laptop), so its tasks are not counted.',
    );
    // Read again: the week becomes final.
    await saveCache(w.data, { ...cache, unread: {} });
    const later = await buildScorecard(w.context(LATE), '2026-W50');
    expect(later.week.frozen).toBe(true);
  });

  it('never freezes a week while the bot journals could not be read', async () => {
    const w = await world();
    await saveCache(w.data, { ...w.cache, checkedAt: LATE.toISOString() });
    const files = {
      botFolders: () => Promise.reject(new Error('locked')),
    } as unknown as BotFiles;
    const s = await buildScorecard({ ...w.context(LATE), files }, '2026-W50');
    expect(s.week.frozen).toBe(false);
    expect(s.problems.join(' ')).toContain('bot journals could not be read');
    expect(await readSnapshot(w.paths.scorecards, '2026-W50')).toBeNull();
  });

  it('replaces a damaged snapshot but never a valid one', async () => {
    const w = await world();
    await saveCache(w.data, { ...w.cache, checkedAt: LATE.toISOString() });
    const dir = path.join(w.agentData, 'logs', 'scorecards');
    put(path.join(dir, '2026-W50.json'), '{"cut":');
    const s = await buildScorecard(w.context(LATE), '2026-W50');
    expect(s.week.frozen).toBe(true);
    expect(await readSnapshot(dir, '2026-W50')).not.toBeNull();
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('flags a week as partial when a bot hit the 100-item list limit', async () => {
    const w = await world();
    const many = Array.from({ length: 100 }, (_, n) =>
      item(1000 + n, {
        closedAt: dec(10),
        updatedAt: dec(10),
        createdAt: dec(9),
      }),
    );
    await saveCache(w.data, {
      ...w.cache,
      items: { ...w.cache.items, [BETA]: many },
    });
    const s = await buildScorecard(w.context(), '2026-W50');
    expect(s.week.partialBots).toEqual(['Sample Beta']);
    expect(s.previous.partialBots).toEqual(['Sample Beta']);
    expect(s.problems.join(' ')).toContain('at most 100 items per bot');
    const s2 = await buildScorecard(w.context(), 'this');
    expect(s2.week.partialBots).toEqual([]);
  });

  it('refuses a bot that has no row', async () => {
    const w = await world();
    await expect(
      buildScorecard(w.context(), 'last', 'Sample Nobody'),
    ).rejects.toThrow(/No bot named Sample Nobody/);
  });

  it('works with no Orca cache and no logs at all', async () => {
    const root = tempDir();
    const s = await buildScorecard(
      {
        dataDir: root,
        agentDataDir: '',
        thresholds: DEFAULT_READINESS,
        now: NOW,
      },
      'last',
    );
    expect(s.rows).toEqual([]);
    expect(s.problems.join(' ')).toContain('has not read Orca yet');
    expect(s.weeks[0]).toBe('2026-W51');
    expect(s.weeks).toHaveLength(12);
  });

  it('refuses a week that is not valid or has not started', async () => {
    const w = await world();
    await expect(buildScorecard(w.context(), '2026-W60')).rejects.toThrow(
      /ISO week/,
    );
    await expect(buildScorecard(w.context(), '2027-W10')).rejects.toThrow(
      /not started/,
    );
  });
});

describe('approve a fix', () => {
  it('writes a draft and a fix-approved record and changes nothing outside the data folder', async () => {
    const w = await world();
    const outside = path.join(w.root, 'outside.txt');
    writeFileSync(outside, 'untouched');
    const before = tree(w.root);
    const at = new Date(dec(16, 11));
    const { id, draft } = await approveFix(
      w.paths,
      {
        mistake: w.mistakeId,
        ruleRef: 'rules/verify-first.md',
        rule: 'Run the check before saying done.',
      },
      at,
    );
    const after = tree(w.root);
    const changed = [...after.keys()].filter(
      (f) => before.get(f) !== after.get(f),
    );
    const removed = [...before.keys()].filter((f) => !after.has(f));
    expect(removed).toEqual([]);
    for (const f of changed)
      expect(path.relative(w.agentData, f).startsWith('..')).toBe(false);
    expect(changed.sort()).toEqual(
      [
        draft,
        path.join(w.agentData, 'logs', 'mistakes', '2026-12.jsonl'),
      ].sort(),
    );
    expect(path.dirname(draft)).toBe(path.join(w.agentData, 'drafts'));
    // The record's draft name must not make the backup skip the month's log.
    expect(
      contentProblem(
        readFileSync(
          path.join(w.agentData, 'logs', 'mistakes', '2026-12.jsonl'),
        ),
      ),
    ).toBe('');
    expect(readFileSync(draft, 'utf8')).toContain(
      'Run the check before saying done.',
    );
    // Not applied until the rule shows in the catalog, changed after the approval.
    const s = await buildScorecard(w.context(at), 'this');
    expect(s.fixes).toHaveLength(1);
    expect(s.fixes[0]).toMatchObject({
      id,
      applied: false,
      ruleRef: 'rules/verify-first.md',
    });
    expect(s.fixes[0]!.message).toContain('agent-skills/rules/verify-first.md');
    expect(s.fixes[0]!.message).toContain(w.mistakeId);
    const applied = await buildScorecard(
      {
        ...w.context(at),
        catalog: async () => [
          match('verify-first', 'rule', new Date(dec(16, 12)).toISOString()),
        ],
      },
      'this',
    );
    expect(applied.fixes[0]).toMatchObject({ applied: true });
    const old = listFixes([], [], w.paths.drafts, [
      match('verify-first', 'rule', new Date(dec(1)).toISOString()),
    ]);
    expect(old).toEqual([]);
  });

  it('marks a fix applied only for a matching rule or skill changed after approval', async () => {
    const w = await world();
    const at = new Date(dec(16, 11));
    await approveFix(
      w.paths,
      {
        mistake: w.mistakeId,
        ruleRef: 'skill:sample-check',
        rule: 'Check first.',
      },
      at,
    );
    const { records } = await import('../mistakes/mistakes').then((m) =>
      m.readMistakeRecords(w.paths),
    );
    const { buildMistakes } = await import('../mistakes/mistakes');
    const { mistakes } = await buildMistakes(records, at);
    const fix = (catalog: CatalogMatch[]) =>
      listFixes(records, mistakes, w.paths.drafts, catalog)[0]!;
    const fixes = (catalog: CatalogMatch[]) => fix(catalog).applied;
    const later = new Date(dec(17)).toISOString();
    const earlier = new Date(dec(2)).toISOString();
    expect(fixes([])).toBe(false);
    expect(fixes([match('sample-check', 'rule', later)])).toBe(false);
    expect(fixes([match('sample-check', 'skill', earlier)])).toBe(false);
    // An unknown change time never counts as applied.
    expect(fixes([match('sample-check', 'skill', '')])).toBe(false);
    expect(fixes([match('Sample-Check', 'skill', later)])).toBe(true);
    // A match in agent-skills wins; one elsewhere names its place.
    const outside = match('sample-check', 'skill', later, false);
    expect(fix([outside])).toMatchObject({
      applied: true,
      appliedWhere: '~/.claude/skills',
    });
    expect(
      fix([
        outside,
        match('sample-check', 'skill', new Date(dec(18)).toISOString()),
      ]),
    ).toMatchObject({ applied: true, appliedWhere: '' });
    expect(refTarget('rules/a.b.md')).toEqual({ kind: 'rule', name: 'a.b' });
    expect(refTarget('skill:x')).toEqual({ kind: 'skill', name: 'x' });
  });

  it('refuses a bad reference, a secret, a second approval and a withdrawn mistake', async () => {
    const w = await world();
    const at = new Date(dec(16, 11));
    const fix = {
      mistake: w.mistakeId,
      ruleRef: 'rules/ok.md',
      rule: 'A rule.',
    };
    await expect(
      approveFix(w.paths, { ...fix, ruleRef: '../../x.md' }, at),
    ).rejects.toThrow(/rules\//);
    await expect(
      approveFix(w.paths, { ...fix, ruleRef: '' }, at),
    ).rejects.toThrow(/rules\//);
    await expect(
      approveFix(
        w.paths,
        { ...fix, rule: 'token sk-ant-api03-abcdefghijklmnopqrstuv' },
        at,
      ),
    ).rejects.toThrow(/password, key or token/);
    await expect(
      approveFix(
        w.paths,
        { ...fix, mistake: 'm-00000000-0000-4000-8000-000000000000' },
        at,
      ),
    ).rejects.toThrow(/No mistake/);
    await approveFix(w.paths, fix, at);
    await expect(approveFix(w.paths, fix, at)).rejects.toThrow(
      /already approved/,
    );
    const other = await logMistake(
      w.paths,
      {
        bot: { id: BETA, name: 'Sample Beta' },
        agent: '',
        severity: 'low',
        cause: 'other',
        what: 'Another sample',
        why: '',
        rule: '',
        ruleRef: '',
        item: '',
        afterDone: false,
        foundBy: 'owner',
        cwd: '',
      },
      at,
    );
    await correctMistake(
      w.paths,
      { kind: 'withdrawn', ref: other.id, byOwner: true },
      at,
    );
    await expect(
      approveFix(w.paths, { ...fix, mistake: other.id }, at),
    ).rejects.toThrow(/withdrawn/);
    expect(readdirSync(w.paths.drafts)).toHaveLength(1);
  });

  it('refuses to write when the Agent data folder is missing, and creates nothing', async () => {
    const w = await world();
    const missing = path.join(w.root, 'missing-agent-data');
    const paths = logPaths(w.data, missing);
    await expect(
      approveFix(
        paths,
        { mistake: w.mistakeId, ruleRef: 'rules/x.md', rule: 'X.' },
        NOW,
      ),
    ).rejects.toThrow();
    expect(readdirSync(w.root)).not.toContain('missing-agent-data');
  });

  it('removes the draft when the record cannot be written, and lets only one of two approvals through', async () => {
    const w = await world();
    const fix = {
      mistake: w.mistakeId,
      ruleRef: 'rules/ok.md',
      rule: 'A rule.',
    };
    // January's log file is a folder, so the record cannot be appended.
    const january = new Date(2027, 0, 5, 12);
    mkdirSync(path.join(w.paths.mistakes, '2027-01.jsonl'), {
      recursive: true,
    });
    await expect(approveFix(w.paths, fix, january)).rejects.toThrow();
    expect(readdirSync(w.paths.drafts)).toEqual([]);
    const at = new Date(dec(16, 11));
    const results = await Promise.allSettled([
      approveFix(w.paths, fix, at),
      approveFix(w.paths, { ...fix, ruleRef: 'rules/other.md' }, at),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(
      String(
        (results.find((r) => r.status === 'rejected') as PromiseRejectedResult)
          .reason,
      ),
    ).toContain('already approved');
    expect(readdirSync(w.paths.drafts)).toHaveLength(1);
  });

  it('copies the message for the bot to the clipboard only', async () => {
    const w = await world();
    const copied: string[] = [];
    const changed: string[] = [];
    const service = new ScorecardService({
      dataDir: w.data,
      agentDataDir: () => w.agentData,
      thresholds: () => DEFAULT_READINESS,
      clipboard: { writeText: (t) => copied.push(t) },
      changed: (e) => changed.push(e.at),
      now: () => new Date(dec(16, 11)),
    });
    const fix = await service.approveFix({
      mistake: w.mistakeId,
      ruleRef: 'rules/verify-first.md',
      rule: 'Run the check first.',
    });
    expect(changed).toHaveLength(1);
    await expect(service.copyMessage(fix.id)).resolves.toEqual({
      copied: true,
    });
    expect(copied).toEqual([fix.message]);
    await expect(
      service.copyMessage('m-00000000-0000-4000-8000-000000000000'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.approveFix({
        mistake: w.mistakeId,
        ruleRef: 'rules/x.md',
        rule: 'X',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
});

describe('--scorecard', () => {
  it('prints text and JSON for a week and a bot, and refuses bad options', async () => {
    const w = await world();
    const ctx = { ...w.context(), now: () => NOW };
    const text = await runScorecard(['--week', 'last'], ctx);
    expect(text.code).toBe(0);
    expect(text.stderr).toBe('');
    expect(text.stdout).toContain('Agent Ops scorecard 2026-W50');
    expect(text.stdout).toContain('Sample Alpha: Stabilize first.');
    expect(text.stdout).toContain('Done 2 (last week 0)');
    expect(text.stdout).toContain(
      'Right first time 50% (-) · mistakes logged 1 (0)',
    );
    const json = await runScorecard(
      ['--week=2026-W50', '--bot', 'sample alpha', '--format', 'json'],
      ctx,
    );
    expect(json.code).toBe(0);
    const parsed = JSON.parse(json.stdout) as {
      rows: { bot: { name: string }; week: { done: number } }[];
    };
    expect(parsed.rows.map((r) => [r.bot.name, r.week.done])).toEqual([
      ['Sample Alpha', 2],
    ]);
    expect(text.stdout).toContain('Not final yet.');
    expect(text.stdout).toContain('Readiness over 2026-W50 and 2026-W49');
    for (const args of [
      ['--bot', 'Sample Nobody'],
      ['--week', 'next'],
      ['--format', 'xml'],
      ['--days', '7'],
      ['--week'],
      ['stray'],
    ]) {
      const bad = await runScorecard(args, ctx);
      expect(bad.code).toBe(1);
      expect(bad.stdout).toBe('');
      expect(bad.stderr).toMatch(/^Agent Ops scorecard: /);
    }
  });
});

describe('--scorecard and approved fixes', () => {
  it('shows a fix as applied once the rule is in the catalog, read-only', async () => {
    const w = await world();
    await approveFix(
      w.paths,
      {
        mistake: w.mistakeId,
        ruleRef: 'rules/verify-first.md',
        rule: 'Check first.',
      },
      new Date(dec(10)),
    );
    const homes = {
      homeDir: w.home,
      roamingAppData: path.join(w.home, 'AppData', 'Roaming'),
      agentSkillsDir: w.agentData,
    };
    const ctx = {
      ...w.context(),
      now: () => NOW,
      catalog: { homes, git: null },
    };
    const waiting = await runScorecard(['--format', 'json'], ctx);
    expect(JSON.parse(waiting.stdout).fixes[0]).toMatchObject({
      applied: false,
    });
    expect((await runScorecard([], ctx)).stdout).toContain(
      'Approved fixes not applied yet:',
    );
    // The bot commits the rule into agent-skills.
    const rule = put(
      path.join(w.agentData, 'rules', 'verify-first.md'),
      '# Verify first\n',
    );
    utimesSync(rule, new Date(dec(12)), new Date(dec(12)));
    const before = tree(w.root);
    const json = await runScorecard(['--format', 'json'], ctx);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout).fixes[0]).toMatchObject({
      applied: true,
      appliedWhere: '',
    });
    const text = await runScorecard([], ctx);
    expect(text.stdout).toContain(
      'Approved fixes applied:\n  rules/verify-first.md',
    );
    // The scan wrote nothing but a snapshot.
    const after = tree(w.root);
    expect(
      [...after.keys()].filter(
        (k) => before.get(k) !== after.get(k) && !k.includes('scorecards'),
      ),
    ).toEqual([]);
  });
});

describe('readiness settings', () => {
  it('keeps valid thresholds, falls back for bad ones and saves only changes', () => {
    expect(parseReadiness(undefined)).toEqual(DEFAULT_READINESS);
    expect(
      parseReadiness({
        minDonePerWeek: 3,
        proofRate: 120,
        rightFirstTime: 'x',
        maxHighSeverity: 1.5,
      }),
    ).toEqual({ ...DEFAULT_READINESS, minDonePerWeek: 3 });
    expect(serializeConfig(defaultConfig())).not.toContain('readiness');
    const config = {
      ...defaultConfig(),
      readiness: { ...DEFAULT_READINESS, proofRate: 75 },
    };
    expect(parseConfig(serializeConfig(config)).readiness).toEqual(
      config.readiness,
    );
  });

  it('lets the owner change thresholds in Settings, whole numbers 0 to 100 only', async () => {
    const store = new SettingsStore({ dataDir: tempDir() });
    await store.load();
    const ok = await store.update({
      readiness: { minDonePerWeek: 3, proofRate: 70 },
    });
    expect(ok.ok).toBe(true);
    expect(store.get().readiness).toEqual({
      ...DEFAULT_READINESS,
      minDonePerWeek: 3,
      proofRate: 70,
    });
    for (const readiness of [
      { proofRate: 101 },
      { proofRate: -1 },
      { other: 1 },
      [1],
    ]) {
      const bad = await store.update({ readiness });
      expect(bad.ok).toBe(false);
    }
    expect(store.get().readiness.proofRate).toBe(70);
  });
});

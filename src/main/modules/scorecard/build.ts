// Builds the scorecard for one week from what Agent Ops already keeps: the
// Orca cache, the mistake and proof logs, the bot journals and the frozen
// snapshots. Used by the Scorecard view and by --scorecard alike.

import path from 'node:path';
import type {
  BotJournalEntry,
  BotWeekMetrics,
  ReadinessThresholds,
  ScorecardResponse,
  ScorecardRow,
  ScorecardWeek,
} from '../../../shared/contracts';
import {
  buildMistakes,
  LogInputError,
  readMistakeRecords,
} from '../mistakes/mistakes';
import { readProofs } from '../mistakes/proofs';
import { logPaths } from '../mistakes/store';
import { loadCache, type OrcaCache } from '../orca/cache';
import { BotFiles } from '../orca/files';
import { parseJournal } from '../orca/journal';
import { botsDir } from '../orca/paths';
import { isOpen, readState } from '../orca/read';
import { listFixes, type CatalogMatch } from './fixes';
import {
  botKey,
  emptyMetrics,
  readiness,
  statusTimes,
  weekRows,
  type ScoreSources,
  type WeekRow,
} from './metrics';
import {
  freezeSnapshot,
  readSnapshot,
  snapshotWeeks,
  SNAPSHOT_VERSION,
  type Snapshot,
} from './snapshot';
import { parseWeek, shiftWeek, weekOf, type WeekRange } from './week';

const DAY = 24 * 3_600_000;
/**
 * A finished week stays live ("not final") this long, so mistakes and proofs
 * logged after it ended still count, before it may be frozen.
 */
export const FREEZE_GRACE_MS = 7 * DAY;
/** Only weeks that ended at most this long before the Orca read are frozen. */
export const FREEZE_WINDOW_MS = 28 * DAY;
/** Orca lists at most this many items per bot (`bot item list --all --limit 100`). */
export const ITEM_LIST_LIMIT = 100;
/** Weeks offered in the week picker, besides frozen ones. */
export const RECENT_WEEKS = 12;
/** Journal month files read per bot. */
const JOURNAL_MONTHS = 4;

export interface ScorecardContext {
  dataDir: string;
  /** The owner's Agent data folder setting, or ''. */
  agentDataDir: string;
  /** The home folder holding .orca\bots, for journals; without it they are not read. */
  homeDir?: string;
  thresholds: ReadinessThresholds;
  now: Date;
  files?: BotFiles;
  /** Rules & skills catalog items, to show approved fixes as applied. */
  catalog?: () => Promise<CatalogMatch[]>;
}

interface WeekData {
  range: WeekRange;
  rows: WeekRow[];
  unassigned: number;
  frozen: boolean;
  frozenAt: string;
  partialBots: string[];
}

/** True once every cached item's event history has been read up to its newest event. */
export function historyComplete(cache: OrcaCache): boolean {
  return Object.values(cache.items)
    .flat()
    .every(
      (i) =>
        !i.lastEventId || cache.history[i.uid]?.lastEventId === i.lastEventId,
    );
}

/**
 * Bots whose item list hit Orca's 100-item limit and whose oldest cached
 * closed item changed after the week started: tasks of that week may be missing.
 */
export function partialBots(cache: OrcaCache, week: WeekRange): string[] {
  return cache.bots
    .filter((b) => {
      const list = cache.items[b.id] ?? [];
      if (list.length < ITEM_LIST_LIMIT) return false;
      const closed = list.filter((i) => !isOpen(i.status));
      const times = (closed.length ? closed : list).map(
        (i) => i.updatedAt || i.createdAt,
      );
      return Math.min(...times) > week.start.getTime();
    })
    .map((b) => b.name || b.id);
}

async function readJournals(
  homeDir: string | undefined,
  files: BotFiles,
): Promise<Record<string, BotJournalEntry[]>> {
  const out: Record<string, BotJournalEntry[]> = {};
  if (!homeDir) return out;
  const root = botsDir(homeDir);
  for (const folder of await files.botFolders(root)) {
    const dir = path.join(root, folder);
    const json = await files.botJson(dir);
    if (!json?.id) continue;
    const texts = (await files.journalFiles(dir, JOURNAL_MONTHS)).map(
      (f) => f.text,
    );
    out[json.id.toLowerCase()] = parseJournal(texts, 5000);
  }
  return out;
}

const fromSnapshot = (s: Snapshot, range: WeekRange): WeekData => ({
  range,
  rows: s.rows.map((r) => ({ key: botKey(r.bot), ...r })),
  unassigned: s.unassigned,
  frozen: true,
  frozenAt: s.frozenAt,
  partialBots: s.partialBots,
});

const weekInfo = (w: WeekData, now: Date): ScorecardWeek => ({
  id: w.range.id,
  start: w.range.start.toISOString(),
  end: w.range.end.toISOString(),
  complete: w.range.end.getTime() <= now.getTime(),
  frozen: w.frozen,
  frozenAt: w.frozenAt,
  partialBots: w.partialBots,
});

/**
 * weekLogsFrom is the earliest time a mistake or proof record could count in a
 * week: its start, or the creation of an item done in it, since a proof for
 * such an item or a mistake against it counts however early it was logged.
 * An item with no creation time could have records from any time.
 */
export function weekLogsFrom(cache: OrcaCache, range: WeekRange): number {
  const start = range.start.getTime();
  const end = range.end.getTime();
  let from = start;
  for (const list of Object.values(cache.items))
    for (const item of list) {
      const events = cache.history[item.uid]?.events ?? [];
      const done = statusTimes(item, events, ['done']);
      if (done.some((t) => t >= start && t < end))
        from = Math.min(from, item.createdAt || -Infinity);
    }
  return from;
}

/**
 * buildScorecard returns the week asked for ("this", "last" or "2026-W50")
 * next to the week before, with readiness over the last 2 finished weeks.
 * A finished week stays live and "not final" for 7 days, so mistakes and
 * proofs logged late still count. After that it is frozen into a snapshot the
 * first time it is read with an Orca read past the grace period and the item
 * history read in full; a frozen week is never computed again.
 */
export async function buildScorecard(
  ctx: ScorecardContext,
  weekArg = 'this',
  botFilter = '',
): Promise<ScorecardResponse> {
  const now = ctx.now;
  const shown = parseWeek(weekArg, now);
  if (!shown)
    throw new LogInputError(
      'The week must be this, last or an ISO week such as 2026-W50.',
    );
  if (shown.start.getTime() > now.getTime())
    throw new LogInputError('That week has not started yet.');
  const paths = logPaths(ctx.dataDir, ctx.agentDataDir);
  const problems: string[] = [];
  let journalProblem = '';
  const [cache, m, p, journals] = await Promise.all([
    loadCache(ctx.dataDir),
    readMistakeRecords(paths),
    readProofs(paths),
    readJournals(ctx.homeDir, ctx.files ?? new BotFiles()).catch(
      (): Record<string, BotJournalEntry[]> => {
        journalProblem =
          'The bot journals could not be read, so journal counts may be low.';
        return {};
      },
    ),
  ]);
  problems.push(...m.problems, ...p.problems);
  if (journalProblem) problems.push(journalProblem);
  // A week is never frozen while a log or journal it may depend on was read
  // only in part. Journals and unreadable log folders may hide anything; a bad
  // log line or file only hides records up to its own time or month.
  const damage = [
    ...m.damage,
    ...p.damage,
    ...(journalProblem ? [{ problem: journalProblem, latest: Infinity }] : []),
  ];
  const readIncomplete = (range: WeekRange) => {
    const from = weekLogsFrom(cache, range);
    return damage.some((d) => d.latest >= from);
  };
  const { mistakes } = await buildMistakes(m.records, now);
  const sources: ScoreSources = {
    bots: cache.bots.map((b) => ({ id: b.id, name: b.name })),
    items: cache.items,
    history: cache.history,
    mistakes,
    proofs: p.proofs,
    journals,
    now,
  };
  // A frozen week is never computed again, so it waits for every bot of this
  // PC: the oldest read counts. Bots on other servers have no items here.
  const checkedAt = Math.min(
    ...[
      cache.checkedAt,
      ...Object.values(cache.unread).map((u) => u.checkedAt),
    ].map((at) => (at ? Date.parse(at) : 0)),
  );
  const backfilled = historyComplete(cache);
  const freezeProblems: string[] = [];

  const load = async (range: WeekRange): Promise<WeekData> => {
    const saved = await readSnapshot(paths.scorecards, range.id);
    if (saved) return fromSnapshot(saved, range);
    const { rows, unassigned } = weekRows(sources, range);
    const data: WeekData = {
      range,
      rows,
      unassigned,
      frozen: false,
      frozenAt: '',
      partialBots: partialBots(cache, range),
    };
    const settled = range.end.getTime() + FREEZE_GRACE_MS;
    const ready =
      settled <= now.getTime() &&
      checkedAt >= settled &&
      checkedAt - range.end.getTime() <= FREEZE_WINDOW_MS &&
      backfilled;
    if (ready && readIncomplete(range))
      freezeProblems.push(
        `${range.id} is not final: it is not frozen while a log or journal could not be read in full.`,
      );
    else if (ready) {
      const snapshot: Snapshot = {
        v: SNAPSHOT_VERSION,
        week: range.id,
        start: range.start.toISOString(),
        end: range.end.toISOString(),
        frozenAt: now.toISOString(),
        orcaCheckedAt: cache.checkedAt,
        rows: rows.map(({ bot, inOrca, metrics }) => ({
          bot,
          inOrca,
          metrics,
        })),
        unassigned,
        partialBots: data.partialBots,
      };
      try {
        if (await freezeSnapshot(paths, snapshot)) {
          data.frozen = true;
          data.frozenAt = snapshot.frozenAt;
        } else {
          const other = await readSnapshot(paths.scorecards, range.id);
          if (other) return fromSnapshot(other, range);
        }
      } catch (err) {
        freezeProblems.push(
          `The snapshot of ${range.id} could not be saved: ${(err as Error)?.message ?? 'unknown error'}`,
        );
      }
    }
    return data;
  };

  const complete = shown.end.getTime() <= now.getTime();
  const week = await load(shown);
  const previous = await load(shiftWeek(shown, -1));
  const readinessWeeks = complete
    ? [week, previous]
    : [previous, await load(shiftWeek(shown, -2))];

  const keys: string[] = [];
  const rowOf = new Map<string, WeekRow>();
  for (const r of [...week.rows, ...previous.rows])
    if (!rowOf.has(r.key)) {
      rowOf.set(r.key, r);
      keys.push(r.key);
    }
  const metricsOf = (w: WeekData, key: string): BotWeekMetrics =>
    w.rows.find((r) => r.key === key)?.metrics ?? emptyMetrics();
  const filter = botFilter.trim().toLowerCase();
  const rows: ScorecardRow[] = keys
    .map((key) => {
      const base = rowOf.get(key)!;
      return {
        bot: base.bot,
        inOrca: base.inOrca,
        ...readState(cache, base.bot.id),
        week: metricsOf(week, key),
        previous: metricsOf(previous, key),
        readiness: readiness(
          readinessWeeks.map((w) => ({
            id: w.range.id,
            metrics: metricsOf(w, key),
          })),
          ctx.thresholds,
        ),
      };
    })
    .filter(
      (r) =>
        !filter ||
        r.bot.id.toLowerCase() === filter ||
        r.bot.name.trim().toLowerCase() === filter,
    );
  if (filter && !rows.length)
    throw new LogInputError(
      `No bot named ${botFilter.trim()} is in Orca or in the mistakes of ${previous.range.id} and ${week.range.id}.`,
    );

  let catalog: CatalogMatch[] = [];
  try {
    catalog = (await ctx.catalog?.()) ?? [];
  } catch {
    /* Without the catalog no fix shows as applied. */
  }
  const fixes = listFixes(m.records, mistakes, paths.drafts, catalog).filter(
    (f) =>
      !filter ||
      f.bot.id.toLowerCase() === filter ||
      f.bot.name.trim().toLowerCase() === filter,
  );

  const recent: string[] = [];
  for (let i = 0; i < RECENT_WEEKS; i++)
    recent.push(shiftWeek(weekOf(now), -i).id);
  const weeks = [
    ...new Set([...recent, ...(await snapshotWeeks(paths.scorecards))]),
  ]
    .filter((id) => id <= weekOf(now).id)
    .sort()
    .reverse();

  if (!cache.checkedAt)
    problems.push(
      'Agent Ops has not read Orca yet, so task numbers are empty. Mistakes still count.',
    );
  for (const b of cache.bots) {
    const { unread } = readState(cache, b.id);
    if (unread)
      problems.push(
        `${b.name || b.id} is out of date: Orca could not read it (${unread.error}). ${unread.checkedAt ? `Its task numbers are from ${new Date(unread.checkedAt).toLocaleString('en-GB')}.` : 'It has no task numbers yet.'} No later week becomes final until Orca can read it.`,
      );
  }
  if (week.unassigned)
    problems.push(
      `${week.unassigned} mistake${week.unassigned === 1 ? '' : 's'} in ${week.range.id} name no bot, so no row counts ${week.unassigned === 1 ? 'it' : 'them'}.`,
    );
  for (const w of [week, previous]) {
    const end = w.range.end.getTime();
    if (w.frozen || end > now.getTime()) continue;
    if (now.getTime() - end > FREEZE_WINDOW_MS)
      problems.push(
        `${w.range.id} has no frozen snapshot, so its task numbers come from what the Orca cache still holds and may be low.`,
      );
    else if (now.getTime() < end + FREEZE_GRACE_MS)
      problems.push(
        `${w.range.id} is not final: mistakes and proofs logged until ${new Date(end + FREEZE_GRACE_MS - 1).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} still count.`,
      );
    else if (!freezeProblems.some((p) => p.startsWith(`${w.range.id} `)))
      problems.push(
        `${w.range.id} is not final yet: it is frozen once Orca has been read again${backfilled ? '' : ' and its item history is read in full'}.`,
      );
  }
  for (const w of [week, previous])
    if (w.partialBots.length)
      problems.push(
        `${w.range.id} may be missing older tasks of ${w.partialBots.join(', ')}: Orca lists at most ${ITEM_LIST_LIMIT} items per bot.`,
      );
  problems.push(...freezeProblems);

  return {
    week: weekInfo(week, now),
    previous: weekInfo(previous, now),
    rows,
    thresholds: ctx.thresholds,
    readinessWeeks: readinessWeeks.map((w) => w.range.id),
    fixes,
    weeks,
    orcaCheckedAt: cache.checkedAt,
    folder: paths.scorecards,
    draftsFolder: paths.drafts,
    generatedAt: now.toISOString(),
    problems,
  };
}

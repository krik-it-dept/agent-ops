// Frozen weekly snapshots: <scorecards>\YYYY-Www.json. A snapshot is written
// once, 7 days after its week ended (so late mistakes and proofs count) and
// after Orca's item history was read in full; a valid one is never rewritten. Later reads of that week use the snapshot, so its numbers
// stay the same even when the Orca cache drops old items.

import path from 'node:path';
import type { BotWeekMetrics, LogBot } from '../../../shared/contracts';
import {
  listFolder,
  readSmallFile,
  writeFileOnce,
  type LogPaths,
} from '../mistakes/store';
import { WEEK_NAME } from './week';

export const SNAPSHOT_VERSION = 1;

export interface SnapshotRow {
  bot: LogBot;
  inOrca: boolean;
  metrics: BotWeekMetrics;
}
export interface Snapshot {
  v: typeof SNAPSHOT_VERSION;
  week: string;
  start: string;
  end: string;
  frozenAt: string;
  /** The Orca read the numbers come from. */
  orcaCheckedAt: string;
  rows: SnapshotRow[];
  /** Mistakes that week with no bot. */
  unassigned: number;
  /** Bots that hit Orca's 100-item list limit before the week started. */
  partialBots: string[];
}

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const rate = (v: unknown) =>
  v === null || (typeof v === 'number' && Number.isFinite(v));

export function isMetrics(v: unknown): v is BotWeekMetrics {
  return (
    record(v) &&
    [
      'done',
      'canceled',
      'opened',
      'needsYouTimes',
      'workerFailures',
      'rightFirstTimeCount',
      'proven',
      'redone',
      'mistakesLogged',
      'highSeverity',
    ].every((k) => count(v[k])) &&
    typeof v.needsYouHours === 'number' &&
    Number.isFinite(v.needsYouHours) &&
    rate(v.medianCycleHours) &&
    rate(v.rightFirstTime) &&
    rate(v.proofRate) &&
    rate(v.journalDone) &&
    Array.isArray(v.topCauses) &&
    v.topCauses.every(
      (c) =>
        record(c) &&
        typeof c.cause === 'string' &&
        count(c.count) &&
        Array.isArray(c.examples) &&
        c.examples.every(
          (e) =>
            record(e) &&
            typeof e.id === 'string' &&
            typeof e.what === 'string' &&
            typeof e.item === 'string' &&
            typeof e.severity === 'string' &&
            typeof e.rule === 'string' &&
            typeof e.ruleRef === 'string' &&
            typeof e.fixApproved === 'boolean',
        ),
    ) &&
    Array.isArray(v.doneItems) &&
    v.doneItems.every(count) &&
    Array.isArray(v.unproven) &&
    v.unproven.every(count)
  );
}

export function isSnapshot(v: unknown, week: string): v is Snapshot {
  return (
    record(v) &&
    v.v === SNAPSHOT_VERSION &&
    v.week === week &&
    ['start', 'end', 'frozenAt', 'orcaCheckedAt'].every(
      (k) => typeof v[k] === 'string',
    ) &&
    count(v.unassigned) &&
    Array.isArray(v.partialBots) &&
    v.partialBots.every((b) => typeof b === 'string') &&
    Array.isArray(v.rows) &&
    v.rows.every(
      (r) =>
        record(r) &&
        record(r.bot) &&
        typeof r.bot.id === 'string' &&
        typeof r.bot.name === 'string' &&
        typeof r.inOrca === 'boolean' &&
        isMetrics(r.metrics),
    )
  );
}

export const snapshotName = (week: string) => `${week}.json`;

/** The frozen snapshot of a week, or null when there is none or it is not valid. */
export async function readSnapshot(
  dir: string,
  week: string,
): Promise<Snapshot | null> {
  if (!WEEK_NAME.test(week)) return null;
  const text = await readSmallFile(path.join(dir, snapshotName(week)));
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isSnapshot(value, week) ? value : null;
  } catch {
    return null;
  }
}

/**
 * freezeSnapshot writes the snapshot atomically unless a valid one exists:
 * a valid snapshot is never replaced, a damaged one is. Returns true when it
 * was written.
 */
export function freezeSnapshot(
  paths: Pick<LogPaths, 'root' | 'createRoot' | 'scorecards'>,
  snapshot: Snapshot,
): Promise<boolean> {
  return writeFileOnce(
    paths,
    paths.scorecards,
    snapshotName(snapshot.week),
    JSON.stringify(snapshot, null, 2) + '\n',
    (text) => {
      try {
        return isSnapshot(JSON.parse(text), snapshot.week);
      } catch {
        return false;
      }
    },
  );
}

/** Week names that have a snapshot file. */
export async function snapshotWeeks(dir: string): Promise<string[]> {
  return (await listFolder(dir))
    .map((n) => /^(\d{4}-W\d{2})\.json$/.exec(n)?.[1])
    .filter((n): n is string => !!n);
}

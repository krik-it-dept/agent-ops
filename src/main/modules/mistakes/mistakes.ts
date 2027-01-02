// The mistake log: append, correct and read. Corrections are new records
// (triaged, fix-approved, withdrawn) that point at the logged mistake; the
// view folds them in when it is read.

import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  CauseGroup,
  MistakeNote,
  MistakeView,
  RecurringReason,
} from '../../../shared/contracts';
import { looksLikeSecret } from './secrets';
import {
  BLAMELESS_CAUSES,
  isMistakeRecord,
  MISTAKE_CAUSES,
  RECORD_VERSION,
  type MistakeCorrection,
  type MistakeLogged,
  type MistakeRecord,
} from './schema';
import {
  appendRecord,
  readRecords,
  type LogPaths,
  type ReadResult,
} from './store';

const DAY = 24 * 60 * 60 * 1000;
/** The same bot, item and cause within this time is one mistake. */
export const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

export class LogInputError extends Error {}

/** The refusal, naming the field, so the writer knows what to change. */
export const secretRefused = (field: string) =>
  new LogInputError(
    `Nothing was saved: "${field}" looks like it holds a password, key or token. ` +
      "Reword it: a word such as password, key, token or secret followed by ':' or '=' counts as a secret whatever comes after it (even 'secret: none'), " +
      'and so does a long run of mixed letters and digits. ' +
      "Write it as prose, such as 'no secret was involved', and name a key by where it is kept, never by its value.",
  );

/** refuseSecrets throws when one of the named texts looks like a secret. */
export function refuseSecrets(texts: Readonly<Record<string, string>>): void {
  for (const [field, text] of Object.entries(texts))
    if (looksLikeSecret(text)) throw secretRefused(field);
}

/**
 * refuseSecretRecord throws when the JSON line written for a record looks
 * like a secret. The backup scans the file, not the fields: JSON escapes
 * (a newline becomes \n) and the quote and comma after a field can complete
 * a match, as in a text that ends with "password:".
 */
export function refuseSecretRecord(record: object): void {
  if (!looksLikeSecret(JSON.stringify(record))) return;
  const field = Object.entries(record).find(([name, value]) =>
    looksLikeSecret(JSON.stringify({ [name]: value, next: '' })),
  );
  throw secretRefused(field?.[0] ?? 'the entry');
}

export async function readMistakeRecords(
  paths: LogPaths,
  months?: number,
): Promise<ReadResult<MistakeRecord>> {
  return readRecords(paths.mistakes, isMistakeRecord, months);
}

const sameBot = (a: MistakeLogged['bot'], b: MistakeLogged['bot']) =>
  a.id || b.id ? a.id === b.id : a.name.toLowerCase() === b.name.toLowerCase();

/** Text compared for duplicates: case, spacing and end punctuation ignored. */
const plain = (text: string) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.!]+$/, '')
    .trim();

/**
 * logMistake appends a logged mistake, or returns the ID of the same mistake
 * (bot, item, cause, what and why) logged in the last 10 minutes.
 */
export async function logMistake(
  paths: LogPaths,
  input: Omit<MistakeLogged, 'v' | 'id' | 'at' | 'kind'>,
  now: Date,
): Promise<{ id: string; duplicate: boolean }> {
  refuseSecrets({
    what: input.what,
    why: input.why,
    rule: input.rule,
    bot: input.bot.name,
  });
  const { records } = await readMistakeRecords(paths, 2);
  const withdrawn = new Set(
    records
      .filter((r): r is MistakeCorrection => r.kind === 'withdrawn')
      .map((r) => r.ref),
  );
  const dup = records.find(
    (r): r is MistakeLogged =>
      r.kind === 'logged' &&
      !withdrawn.has(r.id) &&
      sameBot(r.bot, input.bot) &&
      r.item === input.item &&
      r.cause === input.cause &&
      plain(r.what) === plain(input.what) &&
      plain(r.why) === plain(input.why) &&
      Math.abs(now.getTime() - Date.parse(r.at)) <= DUPLICATE_WINDOW_MS,
  );
  if (dup) return { id: dup.id, duplicate: true };
  const record: MistakeLogged = {
    v: RECORD_VERSION,
    id: `m-${randomUUID()}`,
    at: now.toISOString(),
    kind: 'logged',
    ...input,
  };
  if (!isMistakeRecord(record))
    throw new LogInputError('The mistake is not valid.');
  refuseSecretRecord(record);
  await appendRecord(paths, paths.mistakes, now, record);
  return { id: record.id, duplicate: false };
}

/** correctMistake appends a correction for a logged mistake that exists. */
export async function correctMistake(
  paths: LogPaths,
  input: Omit<MistakeCorrection, 'v' | 'id' | 'at'>,
  now: Date,
): Promise<string> {
  if (input.note) refuseSecrets({ note: input.note });
  const { records } = await readMistakeRecords(paths);
  const logged = records.find(
    (r): r is MistakeLogged => r.kind === 'logged' && r.id === input.ref,
  );
  if (!logged) throw new LogInputError(`No mistake ${input.ref} in the log.`);
  // An agent may only withdraw its own bot's mistakes; the owner may withdraw any.
  if (
    input.kind === 'withdrawn' &&
    !input.byOwner &&
    (!input.by ||
      (!input.by.id && !input.by.name) ||
      !sameBot(logged.bot, input.by))
  )
    throw new LogInputError(
      'Only the bot that logged this mistake can withdraw it. Ask the owner to withdraw it in Agent Ops.',
    );
  if (records.some((r) => r.kind === 'withdrawn' && r.ref === input.ref))
    throw new LogInputError(`Mistake ${input.ref} is already withdrawn.`);
  const record: MistakeCorrection = {
    v: RECORD_VERSION,
    id: `m-${randomUUID()}`,
    at: now.toISOString(),
    ...input,
  };
  if (!isMistakeRecord(record))
    throw new LogInputError('The correction is not valid.');
  refuseSecretRecord(record);
  await appendRecord(paths, paths.mistakes, now, record);
  return record.id;
}

/** Monday 00:00 local time of the week holding `at`. */
export function weekStart(at: Date): Date {
  const d = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

/** Says whether a rule reference names a rule or skill that already exists. */
export type RuleExists = (ruleRef: string) => Promise<boolean>;

/** ruleExistsIn looks for rules\<file>.md or skills\<name>\SKILL.md under the Agent data folder. */
export function ruleExistsIn(agentDataDir: string): RuleExists {
  return async (ref) => {
    if (!agentDataDir || !ref) return false;
    const file = ref.startsWith('skill:')
      ? path.join(agentDataDir, 'skills', ref.slice(6), 'SKILL.md')
      : path.join(agentDataDir, ...ref.split('/'));
    try {
      return (await fs.lstat(file)).isFile();
    } catch {
      return false;
    }
  };
}

/** buildMistakes folds corrections into views, newest first, and groups them by cause. */
export async function buildMistakes(
  records: readonly MistakeRecord[],
  now: Date,
  ruleExists: RuleExists = async () => false,
): Promise<{ mistakes: MistakeView[]; groups: CauseGroup[] }> {
  const views = new Map<string, MistakeView>();
  for (const r of records) {
    if (r.kind !== 'logged' || views.has(r.id)) continue;
    views.set(r.id, {
      id: r.id,
      at: r.at,
      bot: r.bot,
      agent: r.agent,
      cause: r.cause,
      severity: r.severity,
      loggedCause: r.cause,
      what: r.what,
      why: r.why,
      rule: r.rule,
      ruleRef: r.ruleRef,
      item: r.item,
      afterDone: r.afterDone,
      foundBy: r.foundBy,
      cwd: r.cwd,
      triaged: false,
      withdrawn: false,
      fixApproved: false,
      notes: [],
      recurring: [],
    });
  }
  const corrections = records
    .filter((r): r is MistakeCorrection => r.kind !== 'logged')
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const c of corrections) {
    const v = views.get(c.ref);
    if (!v) continue;
    if (c.kind === 'triaged') {
      v.triaged = true;
      if (c.cause) v.cause = c.cause;
      if (c.severity) v.severity = c.severity;
    }
    if (c.kind === 'withdrawn') v.withdrawn = true;
    if (c.kind === 'fix-approved') v.fixApproved = true;
    const note: MistakeNote = { at: c.at, kind: c.kind, text: c.note ?? '' };
    v.notes.push(note);
  }
  const list = [...views.values()].sort(
    (a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? -1 : 1),
  );
  const t = now.getTime();
  const counted = list.filter(
    (m) => !m.withdrawn && !BLAMELESS_CAUSES.includes(m.cause),
  );
  const within = (m: MistakeView, days: number) =>
    t - Date.parse(m.at) <= days * DAY && Date.parse(m.at) <= t + DAY;
  const flag = (m: MistakeView, reason: RecurringReason) => {
    if (!m.recurring.includes(reason)) m.recurring.push(reason);
  };
  // The same cause three or more times in 30 days.
  for (const cause of MISTAKE_CAUSES) {
    const hits = counted.filter((m) => m.cause === cause && within(m, 30));
    if (hits.length >= 3) for (const m of hits) flag(m, 'cause-30d');
  }
  // The same bot and cause twice in 14 days.
  const byBotCause = new Map<string, MistakeView[]>();
  for (const m of counted) {
    if (!within(m, 14) || (!m.bot.id && !m.bot.name)) continue;
    const key = `${m.bot.id || m.bot.name.toLowerCase()}\n${m.cause}`;
    byBotCause.set(key, [...(byBotCause.get(key) ?? []), m]);
  }
  for (const hits of byBotCause.values())
    if (hits.length >= 2) for (const m of hits) flag(m, 'bot-cause-14d');
  // A rule that already exists did not prevent it.
  for (const m of counted)
    if (m.ruleRef && (await ruleExists(m.ruleRef))) flag(m, 'rule-exists');

  const thisWeek = weekStart(now).getTime();
  const lastWeek = thisWeek - 7 * DAY;
  const groups: CauseGroup[] = MISTAKE_CAUSES.map((cause) => {
    const of = list.filter((m) => !m.withdrawn && m.cause === cause);
    const at = (m: MistakeView) => Date.parse(m.at);
    return {
      cause,
      thisWeek: of.filter((m) => at(m) >= thisWeek).length,
      lastWeek: of.filter((m) => at(m) >= lastWeek && at(m) < thisWeek).length,
      last30Days: of.filter((m) => within(m, 30)).length,
      recurring: of.some((m) => m.recurring.length > 0),
    };
  }).filter((g) => list.some((m) => m.cause === g.cause));
  return { mistakes: list, groups };
}

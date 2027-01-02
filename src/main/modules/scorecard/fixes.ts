// "Approve a fix": the owner approves the rule that
// would have prevented a logged mistake. Agent Ops writes a draft rule to the
// drafts folder and appends a fix-approved record to the mistake log, both
// inside the data folder; nothing else is written. It never sends the rule to
// a bot: "Copy message for bot" only puts a message on the clipboard, and the
// bot that owns the rule commits it to agent-skills. The fix shows as applied
// once a matching rule or skill shows in the Rules & skills catalog with a
// change after the approval.

import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type {
  CatalogItem,
  MistakeView,
  ScorecardFix,
} from '../../../shared/contracts';
import {
  LogInputError,
  readMistakeRecords,
  refuseSecretRecord,
  refuseSecrets,
} from '../mistakes/mistakes';
import {
  isMistakeRecord,
  MAX_RULE,
  RECORD_VERSION,
  RULE_REF,
  type MistakeCorrection,
  type MistakeLogged,
  type MistakeRecord,
} from '../mistakes/schema';
import { appendRecord, createFile, type LogPaths } from '../mistakes/store';
import { cleanText } from '../sessions/store';
import { localDate } from './week';

/** What a fix needs to know of a Rules & skills catalog item. */
export type CatalogMatch = Pick<
  CatalogItem,
  'name' | 'kind' | 'lastChanged' | 'inRepo' | 'locations'
>;

/** Approvals run one at a time, so two clicks cannot both pass the checks. */
let approving: Promise<unknown> = Promise.resolve();

export interface ApproveFixInput {
  mistake: string;
  ruleRef: string;
  rule: string;
}

/** The catalog name and kind a rule reference points at. */
export function refTarget(
  ruleRef: string,
): { kind: 'rule' | 'skill'; name: string } | null {
  if (ruleRef.startsWith('skill:'))
    return { kind: 'skill', name: ruleRef.slice(6) };
  const m = /^rules\/(.+)\.md$/.exec(ruleRef);
  return m ? { kind: 'rule', name: m[1]! } : null;
}

/** Where the rule or skill goes inside agent-skills. */
const targetFile = (ruleRef: string) =>
  ruleRef.startsWith('skill:')
    ? `skills/${ruleRef.slice(6)}/SKILL.md`
    : ruleRef;

const slug = (ruleRef: string) =>
  (ruleRef.startsWith('skill:')
    ? `skill-${ruleRef.slice(6)}`
    : `rule-${ruleRef.replace(/^rules\//, '').replace(/\.md$/, '')}`
  )
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

const label = (b: { id: string; name: string }) =>
  b.name || (b.id ? `Bot ${b.id.slice(0, 8)}` : 'no bot');

/** The draft rule file the owner approved. */
export function draftText(
  mistake: Pick<
    MistakeLogged,
    'id' | 'bot' | 'cause' | 'item' | 'what' | 'why'
  >,
  ruleRef: string,
  rule: string,
  at: Date,
): string {
  return [
    `<!-- agent-ops fix draft for ${mistake.id} -->`,
    `# Draft fix: ${ruleRef}`,
    '',
    `Approved by the owner on ${localDate(at)}. This is a draft: the bot that owns`,
    `the rule writes it into agent-skills/${targetFile(ruleRef)}, commits it with`,
    'a reason and adds a CHANGELOG line.',
    '',
    `- Mistake: ${mistake.id}`,
    `- Bot: ${label(mistake.bot)}`,
    `- Cause: ${mistake.cause}`,
    ...(mistake.item ? [`- Item: ${mistake.item}`] : []),
    '',
    '## Rule',
    '',
    rule,
    '',
    '## What went wrong',
    '',
    mistake.what,
    ...(mistake.why ? ['', `Why: ${mistake.why}`] : []),
    '',
  ].join('\n');
}

/** The message "Copy message for bot" puts on the clipboard. */
export function fixMessage(fix: Omit<ScorecardFix, 'message'>): string {
  return [
    `Agent Ops: the owner approved a fix for mistake ${fix.mistake} (${fix.cause}${fix.item ? `, item ${fix.item}` : ''}, ${label(fix.bot)}).`,
    '',
    `Rule (${fix.ruleRef}):`,
    fix.rule,
    '',
    `Please write it into agent-skills/${targetFile(fix.ruleRef)}, commit it with the reason "fix for ${fix.mistake}", and add a CHANGELOG line. The draft is at ${fix.draft}.`,
  ].join('\n');
}

/**
 * approveFix writes the draft rule and the fix-approved record. A mistake
 * that is withdrawn, unknown or already has an approved fix is refused.
 */
export function approveFix(
  paths: LogPaths,
  input: ApproveFixInput,
  now: Date,
): Promise<{ id: string; draft: string }> {
  const run = approving.then(() => approveNow(paths, input, now));
  approving = run.catch(() => undefined);
  return run;
}

async function approveNow(
  paths: LogPaths,
  input: ApproveFixInput,
  now: Date,
): Promise<{ id: string; draft: string }> {
  const ruleRef = input.ruleRef.trim().replace(/\\/g, '/');
  if (!ruleRef || !RULE_REF.test(ruleRef))
    throw new LogInputError(
      'Name the rule as rules/<file>.md or the skill as skill:<name>.',
    );
  const rule = cleanText(input.rule, MAX_RULE + 1).trim();
  if (!rule) throw new LogInputError('Write the rule the bot should follow.');
  if (Array.from(rule).length > MAX_RULE)
    throw new LogInputError(`The rule is longer than ${MAX_RULE} characters.`);
  refuseSecrets({ rule });
  const { records } = await readMistakeRecords(paths);
  const logged = records.find(
    (r): r is MistakeLogged => r.kind === 'logged' && r.id === input.mistake,
  );
  if (!logged)
    throw new LogInputError(`No mistake ${input.mistake} in the log.`);
  if (records.some((r) => r.kind === 'withdrawn' && r.ref === logged.id))
    throw new LogInputError('This mistake is withdrawn.');
  if (records.some((r) => r.kind === 'fix-approved' && r.ref === logged.id))
    throw new LogInputError('A fix for this mistake is already approved.');
  const id = `m-${randomUUID()}`;
  const draft = `fix-${localDate(now)}-${slug(ruleRef) || 'rule'}-${id.slice(2, 10)}.md`;
  const record: MistakeCorrection = {
    v: RECORD_VERSION,
    id,
    at: now.toISOString(),
    kind: 'fix-approved',
    ref: logged.id,
    byOwner: true,
    note: rule,
    ruleRef,
    draft,
  };
  if (!isMistakeRecord(record))
    throw new LogInputError('The fix is not valid.');
  refuseSecretRecord(record);
  if (
    !(await createFile(
      paths,
      paths.drafts,
      draft,
      draftText(logged, ruleRef, rule, now),
    ))
  )
    throw new LogInputError('A draft with this name exists already.');
  const file = path.join(paths.drafts, draft);
  try {
    await appendRecord(paths, paths.mistakes, now, record);
  } catch (err) {
    // No record, no draft: a draft is never left without its approval.
    await rm(file, { force: true }).catch(() => undefined);
    throw err;
  }
  return { id, draft: path.join(paths.drafts, draft) };
}

/**
 * listFixes turns fix-approved records that carry a draft into fixes, newest
 * first, and marks those whose rule or skill is in the catalog with a known
 * change at or after the approval as applied. A match in agent-skills wins;
 * a match elsewhere names its place.
 */
export function listFixes(
  records: readonly MistakeRecord[],
  mistakes: readonly MistakeView[],
  draftsDir: string,
  catalog: readonly CatalogMatch[],
): ScorecardFix[] {
  const byId = new Map(mistakes.map((m) => [m.id, m]));
  const fixes: ScorecardFix[] = [];
  for (const r of records) {
    if (r.kind !== 'fix-approved' || !r.ruleRef || !r.draft) continue;
    const m = byId.get(r.ref);
    if (!m) continue;
    const target = refTarget(r.ruleRef);
    const approved = Date.parse(r.at);
    const match = target
      ? catalog
          .filter(
            (c) =>
              c.kind === target.kind &&
              c.name.toLowerCase() === target.name.toLowerCase() &&
              !!c.lastChanged &&
              Date.parse(c.lastChanged) >= approved,
          )
          .sort(
            (a, b) =>
              Number(b.inRepo) - Number(a.inRepo) ||
              a.lastChanged.localeCompare(b.lastChanged),
          )[0]
      : undefined;
    const fix: Omit<ScorecardFix, 'message'> = {
      id: r.id,
      at: r.at,
      mistake: m.id,
      bot: m.bot,
      cause: m.cause,
      item: m.item,
      ruleRef: r.ruleRef,
      rule: r.note ?? '',
      draft: path.join(draftsDir, r.draft),
      applied: !!match,
      appliedAt: match?.lastChanged ?? '',
      appliedWhere:
        !match || match.inRepo
          ? ''
          : (match.locations[0]?.label ?? 'outside agent-skills'),
    };
    fixes.push({ ...fix, message: fixMessage(fix) });
  }
  return fixes.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

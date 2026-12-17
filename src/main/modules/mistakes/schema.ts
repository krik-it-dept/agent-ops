// Mistake and proof records: what agents and the owner log about work that
// went wrong and what stands behind "done". Both logs are append-only JSON
// Lines; a correction (triage, withdraw, fix approval) is a new record that
// points at the logged one, never an edit.

import {
  CAUSE_HELP,
  FOUND_BY,
  MISTAKE_CAUSES,
  PROOF_KINDS,
  SEVERITIES,
  type FoundBy,
  type MistakeCause,
  type ProofKind,
  type Severity,
} from '../../../shared/contracts';
import { canonicalAgent } from '../plans/agents';

export { CAUSE_HELP, FOUND_BY, MISTAKE_CAUSES, PROOF_KINDS, SEVERITIES };
export type { FoundBy, MistakeCause, ProofKind, Severity };

export const RECORD_VERSION = 1;

/** Causes that are not the agent's fault and never count as recurring. */
export const BLAMELESS_CAUSES: readonly MistakeCause[] = ['environment'];

export const CORRECTION_KINDS = [
  'triaged',
  'fix-approved',
  'withdrawn',
] as const;
export type CorrectionKind = (typeof CORRECTION_KINDS)[number];

export const MAX_WHAT = 1000;
export const MAX_WHY = 2000;
export const MAX_RULE = 1000;
export const MAX_NOTE = 1000;
export const MAX_REF = 1000;
export const MAX_NAME = 120;
export const MAX_PATH = 1000;

export interface BotRef {
  /** The Orca bot ID, or '' when only the name is known. */
  id: string;
  name: string;
}

export interface MistakeLogged {
  v: 1;
  id: string;
  at: string;
  kind: 'logged';
  bot: BotRef;
  agent: string;
  severity: Severity;
  cause: MistakeCause;
  what: string;
  why: string;
  rule: string;
  ruleRef: string;
  /** "#42" or ''. */
  item: string;
  afterDone: boolean;
  foundBy: FoundBy;
  cwd: string;
}
export interface MistakeCorrection {
  v: 1;
  id: string;
  at: string;
  kind: CorrectionKind;
  /** The ID of the logged mistake this record corrects. */
  ref: string;
  /** triaged: a new cause or severity, when the owner re-labels it. */
  cause?: MistakeCause;
  severity?: Severity;
  note?: string;
  /** Who wrote the correction: an agent's bot, or the owner in the app. */
  by?: BotRef;
  byOwner?: true;
  /** fix-approved: the rule or skill the fix adds, and its draft file name in drafts\. */
  ruleRef?: string;
  draft?: string;
}
export type MistakeRecord = MistakeLogged | MistakeCorrection;

export interface ProofRecord {
  v: 1;
  id: string;
  at: string;
  kind: ProofKind;
  item: string;
  /** A file path or URL; the file itself is never copied. */
  ref: string;
  note: string;
  bot: BotRef;
  cwd: string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const MISTAKE_ID = new RegExp(`^m-${UUID}$`);
export const PROOF_ID = new RegExp(`^p-${UUID}$`);
export const BOT_ID = new RegExp(`^(?:${UUID})?$`);
export const ITEM = /^(?:#[1-9]\d{0,8})?$/;
export const RULE_REF =
  /^(?:|rules\/(?!\.)[A-Za-z0-9._-]{0,96}[A-Za-z0-9_-]\.md|skill:(?![.]+$)(?!\.)[A-Za-z0-9._-]{1,100})$/;

/** A fix draft file name inside the drafts folder. */
export const DRAFT = /^fix-[a-z0-9][a-z0-9-]{0,150}\.md$/;

const isString = (v: unknown): v is string => typeof v === 'string';
/** Text of at most max characters with no control characters except tab and newlines. */
export const plain = (v: unknown, max: number): v is string =>
  isString(v) &&
  Array.from(v).length <= max &&
  !/\p{Cc}/u.test(v.replace(/[\t\r\n]/g, ''));
const oneLine = (v: unknown, max: number): v is string =>
  isString(v) && Array.from(v).length <= max && !/\p{Cc}/u.test(v);
const time = (v: unknown): v is string =>
  isString(v) && v.length <= 40 && Number.isFinite(Date.parse(v));
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  (list as readonly unknown[]).includes(v);

function isBot(v: unknown): v is BotRef {
  return (
    record(v) &&
    isString(v.id) &&
    BOT_ID.test(v.id) &&
    oneLine(v.name, MAX_NAME)
  );
}

export function isMistakeRecord(v: unknown): v is MistakeRecord {
  if (!record(v) || v.v !== RECORD_VERSION || !time(v.at)) return false;
  if (!isString(v.id) || !MISTAKE_ID.test(v.id)) return false;
  if (v.kind === 'logged')
    return (
      isBot(v.bot) &&
      isString(v.agent) &&
      (v.agent === '' || canonicalAgent(v.agent) === v.agent) &&
      oneOf(SEVERITIES, v.severity) &&
      oneOf(MISTAKE_CAUSES, v.cause) &&
      plain(v.what, MAX_WHAT) &&
      v.what.trim() !== '' &&
      plain(v.why, MAX_WHY) &&
      plain(v.rule, MAX_RULE) &&
      isString(v.ruleRef) &&
      RULE_REF.test(v.ruleRef) &&
      isString(v.item) &&
      ITEM.test(v.item) &&
      typeof v.afterDone === 'boolean' &&
      oneOf(FOUND_BY, v.foundBy) &&
      oneLine(v.cwd, MAX_PATH)
    );
  return (
    oneOf(CORRECTION_KINDS, v.kind) &&
    isString(v.ref) &&
    MISTAKE_ID.test(v.ref) &&
    (v.cause === undefined || oneOf(MISTAKE_CAUSES, v.cause)) &&
    (v.severity === undefined || oneOf(SEVERITIES, v.severity)) &&
    (v.note === undefined || plain(v.note, MAX_NOTE)) &&
    (v.by === undefined || isBot(v.by)) &&
    (v.byOwner === undefined || v.byOwner === true) &&
    (v.ruleRef === undefined ||
      (v.kind === 'fix-approved' &&
        isString(v.ruleRef) &&
        v.ruleRef !== '' &&
        RULE_REF.test(v.ruleRef))) &&
    (v.draft === undefined ||
      (v.kind === 'fix-approved' && isString(v.draft) && DRAFT.test(v.draft)))
  );
}

export function isProofRecord(v: unknown): v is ProofRecord {
  return (
    record(v) &&
    v.v === RECORD_VERSION &&
    time(v.at) &&
    isString(v.id) &&
    PROOF_ID.test(v.id) &&
    oneOf(PROOF_KINDS, v.kind) &&
    isString(v.item) &&
    ITEM.test(v.item) &&
    v.item !== '' &&
    oneLine(v.ref, MAX_REF) &&
    v.ref.trim() !== '' &&
    plain(v.note, MAX_NOTE) &&
    isBot(v.bot) &&
    oneLine(v.cwd, MAX_PATH)
  );
}

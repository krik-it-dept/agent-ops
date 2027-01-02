// The mistake and proof commands for agents:
//   agent-ops.exe --mistake --severity medium --cause skipped-verification
//     --what "..." --why "..." --rule "..." [--bot X] [--item 42]
//     [--after-done] [--found-by owner] [--rule-ref rules/x.md] [--agent Claude]
//   agent-ops.exe --mistake --show [--bot X] [--days 30] [--limit 30]
//   agent-ops.exe --mistake --causes
//   agent-ops.exe --mistake --withdraw m-<uuid> [--note "..."]
//   agent-ops.exe --proof --item 42 --kind test --ref "<path or URL>"
//     [--note "what it shows"] [--bot X]
//   agent-ops.exe --proof --show --item 42
// Every value is checked and capped, text that looks like a secret is
// refused, and nothing is written outside the log folders.

import path from 'node:path';
import { isAbsolutePath, isNetworkOrDevicePath } from '../../lib/safe-io/paths';
import { canonicalAgent } from '../plans/agents';
import { cleanText } from '../sessions/store';
import { findBot, validBotArg } from './bot';
import {
  buildMistakes,
  correctMistake,
  LogInputError,
  logMistake,
  readMistakeRecords,
  ruleExistsIn,
} from './mistakes';
import { logProof, readProofs } from './proofs';
import {
  CAUSE_HELP,
  FOUND_BY,
  MAX_NOTE,
  MAX_PATH,
  MAX_REF,
  MAX_RULE,
  MAX_WHAT,
  MAX_WHY,
  MISTAKE_CAUSES,
  MISTAKE_ID,
  PROOF_KINDS,
  RULE_REF,
  SEVERITIES,
  type FoundBy,
  type MistakeCause,
  type ProofKind,
  type Severity,
} from './schema';
import { logPaths } from './store';

export const MISTAKE_FLAG = '--mistake';
export const PROOF_FLAG = '--proof';
export const MISTAKE_USAGE =
  'Use: --mistake --severity low|medium|high --cause <cause> --what "<what went wrong>" --why "<root cause>" --rule "<the rule that would have prevented it>" [--bot <name or ID>] [--item 42] [--after-done] [--found-by self|owner|other-bot|test|user] [--rule-ref rules/<file>.md|skill:<name>]; or --mistake --show [--bot X] [--days 30] [--limit 30]; --mistake --causes; --mistake --withdraw m-<id> [--note "..."] [--bot X] (own mistakes only, run from the bot folder)';
export const PROOF_USAGE =
  'Use: --proof --item 42 --kind test|screenshot|live-url|review|check|other --ref "<file path or URL>" [--note "what it shows"] [--bot <name or ID>]; or --proof --show --item 42';
/** All arguments together may not be longer than this. */
export const MAX_ARGS_CHARS = 16 * 1024;
/** --show prints this many mistakes, the newest first, unless --limit says otherwise. */
export const SHOW_LIMIT = 30;

export interface LogCommandContext {
  /** The Agent Ops data folder (fallback for the logs and the Orca cache). */
  dataDir: string;
  /** The owner's Agent data folder setting, or ''. */
  agentDataDir: string;
  cwd: string;
  /** The home folder holding .orca\bots, to find the bot of a bot folder. */
  homeDir?: string;
  now?: () => Date;
}
export interface LogCommandOutcome {
  code: number;
  stdout: string;
  stderr: string;
}

const MISTAKE_OPTIONS = [
  'severity',
  'cause',
  'what',
  'why',
  'rule',
  'bot',
  'item',
  'after-done',
  'found-by',
  'rule-ref',
  'agent',
  'show',
  'days',
  'limit',
  'causes',
  'withdraw',
  'note',
] as const;
const PROOF_OPTIONS = ['item', 'kind', 'ref', 'note', 'bot', 'show'] as const;
const SWITCHES = new Set(['show', 'causes', 'after-done']);

function fail(message: string): never {
  throw new LogInputError(message);
}

function parse<O extends string>(
  args: readonly string[],
  options: readonly O[],
  usage: string,
): Partial<Record<O, string>> {
  if (args.reduce((n, a) => n + a.length, 0) > MAX_ARGS_CHARS)
    fail('The command is too long.');
  const out: Partial<Record<O, string>> = {};
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(args[i]!);
    if (!m) fail(`Unexpected value "${args[i]!.slice(0, 80)}". ${usage}`);
    const name = m[1] as O;
    if (!options.includes(name)) fail(`Unknown option --${m[1]}. ${usage}`);
    if (Object.hasOwn(out, name)) fail(`--${name} is given twice.`);
    if (SWITCHES.has(name)) {
      if (m[2] !== undefined) fail(`--${name} takes no value.`);
      out[name] = '1';
      continue;
    }
    let value = m[2];
    if (value === undefined) {
      value = args[i + 1];
      if (value === undefined || value.startsWith('--'))
        fail(
          `--${name} needs a value, written as --${name}=<value> when it starts with --.`,
        );
      i++;
    }
    out[name] = value;
  }
  return out;
}

function oneOf<T extends string>(
  list: readonly T[],
  value: string | undefined,
  name: string,
): T {
  if (value === undefined) fail(`Give --${name}: ${list.join(', ')}.`);
  const v = value.trim().toLowerCase();
  if (!(list as readonly string[]).includes(v))
    fail(`--${name} must be one of: ${list.join(', ')}.`);
  return v as T;
}

function text(
  value: string | undefined,
  name: string,
  max: number,
  required: boolean,
): string {
  const v = cleanText(value ?? '', max + 1);
  if (required && !v) fail(`Write --${name}.`);
  if (Array.from(v).length > max)
    fail(`--${name} is longer than ${max} characters.`);
  return v;
}

/** "42" or "#42" becomes "#42". */
function item(value: string | undefined, required: boolean): string {
  if (value === undefined) {
    if (required)
      fail('Give the item number with --item, for example --item 42.');
    return '';
  }
  const m = /^#?([1-9]\d{0,8})$/.exec(value.trim());
  if (!m) fail('--item must be an item number such as 42.');
  return `#${m[1]}`;
}

function cwdOf(raw: string): string {
  if (!isAbsolutePath(raw) || isNetworkOrDevicePath(raw) || /\p{Cc}/u.test(raw))
    return '';
  const cwd = path.resolve(raw);
  return Array.from(cwd).length <= MAX_PATH ? cwd : '';
}

function botArg(value: string | undefined): string | undefined {
  if (value !== undefined && !validBotArg(value))
    fail('--bot must be a bot name or Orca bot ID.');
  return value;
}

function outcomeOf(err: unknown, label: string): LogCommandOutcome {
  const message =
    err instanceof LogInputError
      ? err.message
      : `It could not be saved (${(err as NodeJS.ErrnoException)?.code ?? (err as Error)?.message ?? 'unknown error'}).`;
  return {
    code: 1,
    stdout: '',
    stderr: `Agent Ops ${label}: ${message.replace(/\p{Cc}/gu, ' ').slice(0, 1000)}\n`,
  };
}

const botLabel = (b: { id: string; name: string }) =>
  b.name || b.id || 'no bot';

/** runMistake logs, shows or withdraws mistakes and never throws. */
export async function runMistake(
  args: readonly string[],
  context: LogCommandContext,
): Promise<LogCommandOutcome> {
  try {
    const o = parse(args, MISTAKE_OPTIONS, MISTAKE_USAGE);
    const now = (context.now ?? (() => new Date()))();
    const paths = logPaths(context.dataDir, context.agentDataDir);
    const modes = [o.show, o.causes, o.withdraw].filter(
      (x) => x !== undefined,
    ).length;
    if (modes > 1) fail('Use only one of --show, --causes and --withdraw.');
    const only = (allowed: string[], mode: string) => {
      for (const key of Object.keys(o))
        if (!allowed.includes(key))
          fail(`--${key} does not go with --${mode}.`);
    };
    if (o.causes) {
      only(['causes'], 'causes');
      return {
        code: 0,
        stdout: MISTAKE_CAUSES.map(
          (c: MistakeCause) => `${c}: ${CAUSE_HELP[c]}`,
        )
          .join('\n')
          .concat('\n'),
        stderr: '',
      };
    }
    if (o.withdraw !== undefined) {
      only(['withdraw', 'note', 'bot'], 'withdraw');
      const ref = o.withdraw.trim();
      if (!MISTAKE_ID.test(ref))
        fail('--withdraw needs a mistake ID such as m-<id>.');
      const lookup = {
        dataDir: context.dataDir,
        cwd: context.cwd,
        ...(context.homeDir ? { homeDir: context.homeDir } : {}),
      };
      const by = (await findBot(botArg(o.bot), lookup)).bot;
      // Inside a bot folder, --bot may not name another bot.
      const folderBot = (await findBot(undefined, lookup)).bot;
      // Outside one, --bot cannot be checked, so any agent could name any bot.
      if (!folderBot.id && !folderBot.name)
        fail(
          'A mistake can only be withdrawn from the folder of the bot that logged it. Ask that bot, or ask the owner to withdraw it in Agent Ops.',
        );
      if (
        o.bot !== undefined &&
        (folderBot.id || folderBot.name) &&
        (folderBot.id && by.id
          ? folderBot.id !== by.id
          : folderBot.name.toLowerCase() !== by.name.toLowerCase())
      )
        fail(
          '--bot names another bot than the bot folder this runs in; a bot can only withdraw its own mistakes.',
        );
      await correctMistake(
        paths,
        {
          kind: 'withdrawn',
          ref,
          by,
          ...(o.note ? { note: text(o.note, 'note', MAX_NOTE, false) } : {}),
        },
        now,
      );
      return { code: 0, stdout: `withdrawn ${ref}\n`, stderr: '' };
    }
    if (o.show) {
      only(['show', 'bot', 'days', 'limit'], 'show');
      const days = o.days === undefined ? 30 : Number(o.days);
      if (!Number.isInteger(days) || days < 1 || days > 365)
        fail('--days must be a whole number from 1 to 365.');
      const limit = o.limit === undefined ? SHOW_LIMIT : Number(o.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 10_000)
        fail('--limit must be a whole number from 1 to 10000.');
      const filter = botArg(o.bot)?.trim().toLowerCase();
      const { records, problems } = await readMistakeRecords(
        paths,
        Math.ceil(days / 28) + 1,
      );
      const { mistakes } = await buildMistakes(
        records,
        now,
        ruleExistsIn(context.agentDataDir),
      );
      const shown = mistakes.filter(
        (m) =>
          !m.withdrawn &&
          now.getTime() - Date.parse(m.at) <= days * 86_400_000 &&
          (!filter ||
            m.bot.id === filter ||
            m.bot.name.toLowerCase() === filter),
      );
      const newest = [...shown]
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, limit);
      const lines = newest.map((m) =>
        [
          `${m.id} ${m.at.slice(0, 10)} [${m.severity}] ${m.cause}${m.recurring.length ? ' RECURRING' : ''} ${botLabel(m.bot)}${m.item ? ` ${m.item}` : ''}${m.afterDone ? ' after done' : ''}`,
          `  What: ${m.what}`,
          m.why && `  Why: ${m.why}`,
          m.rule && `  Rule: ${m.rule}`,
        ]
          .filter(Boolean)
          .join('\n'),
      );
      return {
        code: 0,
        stdout:
          (lines.length
            ? `${shown.length} mistake${shown.length === 1 ? '' : 's'} in the last ${days} days${lines.length < shown.length ? `; the newest ${lines.length} are shown, add --limit ${shown.length} for all` : ''}:\n${lines.join('\n')}`
            : `No mistakes in the last ${days} days.`) + '\n',
        stderr: problems.map((p) => `Agent Ops mistake: ${p}\n`).join(''),
      };
    }
    if (o.days !== undefined) fail('--days goes with --show.');
    if (o.limit !== undefined) fail('--limit goes with --show.');
    if (o.note !== undefined) fail('--note goes with --withdraw.');
    const severity: Severity = oneOf(SEVERITIES, o.severity, 'severity');
    const cause: MistakeCause = oneOf(MISTAKE_CAUSES, o.cause, 'cause');
    const what = text(o.what, 'what', MAX_WHAT, true);
    const why = text(o.why, 'why', MAX_WHY, true);
    const rule = text(o.rule, 'rule', MAX_RULE, true);
    const foundBy: FoundBy =
      o['found-by'] === undefined
        ? 'self'
        : oneOf(FOUND_BY, o['found-by'], 'found-by');
    const ruleRef = (o['rule-ref'] ?? '').trim().replace(/\\/g, '/');
    if (!RULE_REF.test(ruleRef))
      fail('--rule-ref must be rules/<file>.md or skill:<name>.');
    let agent = '';
    if (o.agent !== undefined) {
      const a = canonicalAgent(o.agent);
      if (!a) fail('--agent must be an agent name such as Claude.');
      agent = a;
    }
    const found = await findBot(botArg(o.bot), {
      dataDir: context.dataDir,
      cwd: context.cwd,
      ...(context.homeDir ? { homeDir: context.homeDir } : {}),
    });
    const result = await logMistake(
      paths,
      {
        bot: found.bot,
        agent: agent || found.agent,
        severity,
        cause,
        what,
        why,
        rule,
        ruleRef,
        item: item(o.item, false),
        afterDone: o['after-done'] !== undefined,
        foundBy,
        cwd: cwdOf(context.cwd),
      },
      now,
    );
    return {
      code: 0,
      stdout: result.duplicate
        ? `${result.id} (already logged in the last 10 minutes)\n`
        : `${result.id}\n`,
      stderr: '',
    };
  } catch (err) {
    return outcomeOf(err, 'mistake');
  }
}

/** runProof records or shows proofs and never throws. */
export async function runProof(
  args: readonly string[],
  context: LogCommandContext,
): Promise<LogCommandOutcome> {
  try {
    const o = parse(args, PROOF_OPTIONS, PROOF_USAGE);
    const now = (context.now ?? (() => new Date()))();
    const paths = logPaths(context.dataDir, context.agentDataDir);
    const number = item(o.item, true);
    if (o.show) {
      for (const key of Object.keys(o))
        if (key !== 'show' && key !== 'item')
          fail(`--${key} does not go with --show.`);
      const { proofs, problems } = await readProofs(paths);
      const shown = proofs.filter((p) => p.item === number);
      return {
        code: 0,
        stdout:
          (shown.length
            ? shown
                .map(
                  (p) =>
                    `${p.id} ${p.at.slice(0, 10)} ${p.kind} ${p.ref}${p.note ? ` (${p.note})` : ''} by ${botLabel(p.bot)}`,
                )
                .join('\n')
            : `No proof for item ${number}.`) + '\n',
        stderr: problems.map((p) => `Agent Ops proof: ${p}\n`).join(''),
      };
    }
    const kind: ProofKind = oneOf(PROOF_KINDS, o.kind, 'kind');
    const ref = text(o.ref, 'ref', MAX_REF, true);
    if (/[\r\n\t]/.test(ref)) fail('--ref must be one line.');
    const found = await findBot(botArg(o.bot), {
      dataDir: context.dataDir,
      cwd: context.cwd,
      ...(context.homeDir ? { homeDir: context.homeDir } : {}),
    });
    const id = await logProof(
      paths,
      {
        kind,
        item: number,
        ref,
        note: text(o.note, 'note', MAX_NOTE, false),
        bot: found.bot,
        cwd: cwdOf(context.cwd),
      },
      now,
    );
    return { code: 0, stdout: `${id}\n`, stderr: '' };
  } catch (err) {
    return outcomeOf(err, 'proof');
  }
}

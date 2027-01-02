// The scorecard command, for the Monday review automation:
//   agent-ops.exe --scorecard [--week this|last|2026-W50] [--bot X] [--format text|json]
// It reads what Agent Ops already keeps and prints. The only file it may
// write is the frozen snapshot of a finished week. The app schedules nothing.

import type {
  BotWeekMetrics,
  ReadinessThresholds,
  ScorecardResponse,
} from '../../../shared/contracts';
import { CatalogService, type CatalogHomes } from '../catalog';
import { LogInputError } from '../mistakes/mistakes';
import type { GitRunner } from '../plans/git';
import { buildScorecard } from './build';

export const SCORECARD_FLAG = '--scorecard';
export const SCORECARD_USAGE =
  'Use: --scorecard [--week this|last|2026-W50] [--bot <name or ID>] [--format text|json]';
const OPTIONS = ['week', 'bot', 'format'] as const;

export interface ScorecardCommandContext {
  dataDir: string;
  agentDataDir: string;
  thresholds: ReadinessThresholds;
  /** The home folder holding .orca\bots, for journals. */
  homeDir?: string;
  /**
   * Where the Rules & skills catalog reads, to show approved fixes as
   * applied. It is a read-only scan; without it no fix shows as applied.
   */
  catalog?: { homes: CatalogHomes; git: GitRunner | null };
  now?: () => Date;
}
export interface ScorecardOutcome {
  code: number;
  stdout: string;
  stderr: string;
}

function parse(
  args: readonly string[],
): Partial<Record<(typeof OPTIONS)[number], string>> {
  if (args.reduce((n, a) => n + a.length, 0) > 4096)
    throw new LogInputError('The command is too long.');
  const out: Partial<Record<(typeof OPTIONS)[number], string>> = {};
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(args[i]!);
    if (!m)
      throw new LogInputError(
        `Unexpected value "${args[i]!.slice(0, 80)}". ${SCORECARD_USAGE}`,
      );
    const name = m[1] as (typeof OPTIONS)[number];
    if (!OPTIONS.includes(name))
      throw new LogInputError(`Unknown option --${m[1]}. ${SCORECARD_USAGE}`);
    if (Object.hasOwn(out, name))
      throw new LogInputError(`--${name} is given twice.`);
    let value = m[2];
    if (value === undefined) {
      value = args[++i];
      if (value === undefined || value.startsWith('--'))
        throw new LogInputError(`--${name} needs a value. ${SCORECARD_USAGE}`);
    }
    out[name] = value;
  }
  return out;
}

const num = (n: number | null, unit = '') => (n === null ? '-' : `${n}${unit}`);
const pct = (n: number | null) => (n === null ? '-' : `${Math.round(n)}%`);

function botLines(w: BotWeekMetrics, p: BotWeekMetrics): string[] {
  const causes = w.topCauses
    .map(
      (c) =>
        `${c.cause} ${c.count}${c.examples[0] ? ` (e.g. "${c.examples[0].what.replace(/\s+/g, ' ').slice(0, 80)}")` : ''}`,
    )
    .join('; ');
  return [
    `  Done ${w.done} (last week ${p.done}) · canceled ${w.canceled} (${p.canceled}) · opened ${w.opened} (${p.opened})${w.journalDone !== null ? ` · journal done ${w.journalDone}` : ''}`,
    `  Median cycle ${num(w.medianCycleHours, ' h')} (${num(p.medianCycleHours, ' h')})`,
    `  Needed you ${w.needsYouTimes} time${w.needsYouTimes === 1 ? '' : 's'}, ${w.needsYouHours} h waiting (${p.needsYouTimes}, ${p.needsYouHours} h)`,
    `  Worker failures ${w.workerFailures} (${p.workerFailures})`,
    `  Right first time ${pct(w.rightFirstTime)} (${pct(p.rightFirstTime)}) · mistakes logged ${w.mistakesLogged} (${p.mistakesLogged})`,
    `  Proof ${pct(w.proofRate)} (${pct(p.proofRate)}) · mistakes logged ${w.mistakesLogged}${w.unproven.length ? ` · without proof: ${w.unproven.map((n) => `#${n}`).join(', ')}` : ''}`,
    `  Redone / bugs after done ${w.redone} (${p.redone}) · high severity ${w.highSeverity} (${p.highSeverity})`,
    `  Top causes: ${causes || 'none logged'}`,
  ];
}

/** The plain-text report the Monday review sends on. */
export function scorecardText(s: ScorecardResponse): string {
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
  const last = new Date(Date.parse(s.week.end) - 1).toISOString();
  const lines = [
    `Agent Ops scorecard ${s.week.id} (${day(s.week.start)} to ${day(last)}), compared with ${s.previous.id}.${s.week.frozen ? ' Frozen snapshot.' : s.week.complete ? ' Not final yet.' : ' Week in progress.'}`,
    `Readiness over ${s.readinessWeeks.join(' and ')}: at least ${s.thresholds.minDonePerWeek} done a week, right first time ${s.thresholds.rightFirstTime}%, proof ${s.thresholds.proofRate}%, at most ${s.thresholds.maxHighSeverity} high-severity mistakes.`,
    '',
  ];
  if (!s.rows.length) lines.push('No bots and no logged mistakes.', '');
  for (const r of s.rows) {
    const name = r.bot.name || r.bot.id || 'Unknown bot';
    lines.push(
      `${name}${r.inOrca ? '' : ' (not in Orca)'}: ${r.server ? `On another Orca server (${r.server}), so its tasks are not counted.` : r.readiness.state === 'ready' ? 'Ready for more' : `Stabilize first. ${r.readiness.reasons.join(' ')}`}`,
      ...botLines(r.week, r.previous),
      '',
    );
  }
  const applied = s.fixes.filter((f) => f.applied);
  if (applied.length)
    lines.push(
      'Approved fixes applied:',
      ...applied.map(
        (f) =>
          `  ${f.ruleRef} for ${f.mistake}${f.appliedWhere ? ` (found in ${f.appliedWhere}, not agent-skills)` : ''}`,
      ),
      '',
    );
  const waiting = s.fixes.filter((f) => !f.applied);
  if (waiting.length)
    lines.push(
      'Approved fixes not applied yet:',
      ...waiting.map(
        (f) =>
          `  ${f.ruleRef} for ${f.mistake} (${f.bot.name || f.bot.id || 'no bot'})`,
      ),
      '',
    );
  for (const p of s.problems) lines.push(`Note: ${p}`);
  return lines.join('\n').replace(/\n+$/, '') + '\n';
}

/** A read-only catalog scan of the given homes. */
function catalogReader(o: NonNullable<ScorecardCommandContext['catalog']>) {
  const service = new CatalogService({
    homes: async () => o.homes,
    git: o.git,
    shipped: {},
  });
  return async () => (await service.list()).items;
}

/** runScorecard prints the scorecard and never throws. */
export async function runScorecard(
  args: readonly string[],
  context: ScorecardCommandContext,
): Promise<ScorecardOutcome> {
  try {
    const o = parse(args);
    const format = (o.format ?? 'text').trim().toLowerCase();
    if (format !== 'text' && format !== 'json')
      throw new LogInputError('--format must be text or json.');
    const bot = o.bot?.trim() ?? '';
    if (
      o.bot !== undefined &&
      (!bot || bot.length > 120 || /\p{Cc}/u.test(bot))
    )
      throw new LogInputError('--bot must be a bot name or Orca bot ID.');
    const scorecard = await buildScorecard(
      {
        dataDir: context.dataDir,
        agentDataDir: context.agentDataDir,
        thresholds: context.thresholds,
        now: (context.now ?? (() => new Date()))(),
        ...(context.homeDir ? { homeDir: context.homeDir } : {}),
        ...(context.catalog ? { catalog: catalogReader(context.catalog) } : {}),
      },
      (o.week ?? 'this').trim().toLowerCase().replace(/w/, 'W'),
      bot,
    );
    // The clipboard message is for the app; the command output stays short.
    const { fixes, ...rest } = scorecard;
    return {
      code: 0,
      stdout:
        format === 'json'
          ? JSON.stringify(
              // JSON leaves out undefined: the message stays out of the output.
              {
                ...rest,
                fixes: fixes.map((f) => ({ ...f, message: undefined })),
              },
              null,
              2,
            ) + '\n'
          : scorecardText(scorecard),
      stderr: '',
    };
  } catch (err) {
    const message =
      err instanceof LogInputError
        ? err.message
        : `It could not be read (${(err as NodeJS.ErrnoException)?.code ?? (err as Error)?.message ?? 'unknown error'}).`;
    return {
      code: 1,
      stdout: '',
      stderr: `Agent Ops scorecard: ${message.replace(/\p{Cc}/gu, ' ').slice(0, 1000)}\n`,
    };
  }
}

// The suggestions listing for the Monday review automation:
//   agent-ops.exe --suggestions [--format text|json]
// It reads the same inputs as the Suggestions tab (the Orca cache and plan
// overview the app saved, the catalog's skills, the proof log and the
// dismissals) and writes nothing.

import { join } from 'node:path';
import type { SuggestionsResponse } from '../../../shared/contracts';
import { agentSkillsFolder, CatalogService } from '../catalog';
import { FileOverviewCache } from '../ledger/cache';
import { logPaths } from '../mistakes/store';
import { readProofs } from '../mistakes/proofs';
import { planInputs, SuggestionsService } from './service';

export const SUGGESTIONS_FLAG = '--suggestions';
export const SUGGESTIONS_USAGE = 'Use: --suggestions [--format text|json]';

export interface SuggestionsCommandContext {
  dataDir: string;
  /** The owner's Agent data folder setting, or '' (where proofs are read). */
  agentDataDir: string;
  /** The Tasks folder setting, to find agent-skills next to it, or ''. */
  tasksDir: string;
  /** The home folder whose rules and skills the catalog reads. */
  homeDir: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}
export interface SuggestionsCommandOutcome {
  code: number;
  stdout: string;
  stderr: string;
}

function parseFormat(args: readonly string[]): 'text' | 'json' {
  let format: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const m = /^--format(?:=(.*))?$/.exec(args[i]!);
    if (!m || format !== undefined) throw new Error(SUGGESTIONS_USAGE);
    format = m[1] ?? args[++i];
    if (format === undefined) throw new Error(SUGGESTIONS_USAGE);
  }
  if (format === undefined) return 'text';
  if (format !== 'text' && format !== 'json')
    throw new Error(`--format must be text or json. ${SUGGESTIONS_USAGE}`);
  return format;
}

/** The text listing. */
export function suggestionsText(r: SuggestionsResponse): string {
  const n = (count: number, word: string) =>
    `${count} ${word}${count === 1 ? '' : 's'}`;
  const looked = `Looked at ${n(r.looked.items, 'done item')} and ${n(r.looked.plans, 'plan')} from the last ${r.looked.days} days, against ${n(r.looked.skills, 'skill')}.`;
  const head = r.suggestions.length
    ? `${n(r.suggestions.length, 'skill suggestion')}. ${looked}`
    : `No skill suggestions. ${looked}`;
  const lines = [head];
  r.suggestions.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.text}`);
    for (const v of s.variants)
      lines.push(`   - Variant: ${v.topic} (${v.refs.join(', ')})`);
    if (s.draft) lines.push(`   Draft already written: ${s.draft}`);
  });
  if (r.dismissed.length)
    lines.push(
      `${r.dismissed.length} dismissed topic${r.dismissed.length === 1 ? '' : 's'} hidden.`,
    );
  if (!r.orcaCheckedAt)
    lines.push('Orca has not been read yet; open Agent Ops once to read it.');
  else lines.push(`Orca last read ${r.orcaCheckedAt}.`);
  return lines.join('\n') + '\n';
}

/** runSuggestions lists suggestions and never throws. */
export async function runSuggestions(
  args: readonly string[],
  context: SuggestionsCommandContext,
): Promise<SuggestionsCommandOutcome> {
  let format: 'text' | 'json';
  try {
    format = parseFormat(args);
  } catch (e) {
    return {
      code: 1,
      stdout: '',
      stderr: `Agent Ops suggestions: ${(e as Error).message}\n`,
    };
  }
  try {
    const catalog = new CatalogService({
      homes: async () => ({
        homeDir: context.homeDir,
        roamingAppData: join(context.homeDir, 'AppData', 'Roaming'),
        agentSkillsDir: agentSkillsFolder(
          context.tasksDir,
          context.env ?? process.env,
          context.homeDir,
        ),
      }),
      git: null,
      shipped: {},
    });
    const service = new SuggestionsService({
      dataDir: context.dataDir,
      plans: async () =>
        planInputs(
          (await new FileOverviewCache(context.dataDir).load())?.plans ?? [],
        ),
      skills: async () =>
        (await catalog.list()).items.filter((i) => i.kind === 'skill'),
      proofs: async () =>
        (await readProofs(logPaths(context.dataDir, context.agentDataDir)))
          .proofs,
      ...(context.now ? { now: context.now } : {}),
    });
    const result = await service.list();
    return {
      code: 0,
      stdout:
        format === 'json'
          ? JSON.stringify(result, null, 2) + '\n'
          : suggestionsText(result),
      stderr: result.problems
        .map((p) => `Agent Ops suggestions: ${p}\n`)
        .join(''),
    };
  } catch (e) {
    return {
      code: 1,
      stdout: '',
      stderr: `Agent Ops suggestions: the suggestions could not be read (${(e as NodeJS.ErrnoException)?.code ?? 'unknown error'}).\n`,
    };
  }
}

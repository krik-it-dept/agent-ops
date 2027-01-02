// Command mode for agents and AI client hooks: record one report, handoff or
// hook event, answer, and exit. It takes no single-instance lock, opens no
// window or error box and registers nothing. The start file agent-ops.exe runs
// it through cli.ts as plain Node, without Chromium and its profile folder. The
// program file itself (a development run) runs it in index.ts, with a reusable
// profile folder (command-profile.ts). This file must not import `electron`.

import { readFileSync, readSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isatty } from 'node:tty';
import { DEFAULT_READINESS } from '../shared/contracts';
import { resolveDataDir } from './data-dir';
import { agentSkillsFolder, catalogGit } from './modules/catalog';
import {
  MISTAKE_FLAG,
  PROOF_FLAG,
  runMistake,
  runProof,
} from './modules/mistakes';
import { REPORT_FLAG, runReport } from './modules/runs';
import { checkHealth } from './modules/runtime/health';
import { runScorecard, SCORECARD_FLAG } from './modules/scorecard';
import {
  HANDOFF_FLAG,
  HOOK_FLAG,
  runHandoff,
  runHook,
} from './modules/sessions';
import { parseConfig, validAgentDataDir } from './modules/settings/config';
import { runSuggestions, SUGGESTIONS_FLAG } from './modules/suggestions';

export const HEALTH_FLAG = '--health-check';
export const LABELS: Record<string, string> = {
  [REPORT_FLAG]: 'report',
  [HANDOFF_FLAG]: 'handoff',
  [HOOK_FLAG]: 'hook',
  [MISTAKE_FLAG]: 'mistake',
  [PROOF_FLAG]: 'proof',
  [SCORECARD_FLAG]: 'scorecard',
  [SUGGESTIONS_FLAG]: 'suggestions',
  [HEALTH_FLAG]: 'health check',
};

export interface Command {
  flag: string;
  label: string;
  args: string[];
}
export interface CommandOutcome {
  code: number;
  stdout: string;
  stderr: string;
}
export interface CommandEnvironment {
  packaged: boolean;
  /** The app folder of a development build; its .dev-data is the data folder. */
  repoDir: string;
  /** The folder with main, preload and renderer. */
  outDir: string;
  resourcesDir: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

/**
 * The first command flag with every other argument, also those before it, or
 * null when the window should open. Leading dashes (`-- --proof`) are the form
 * that earlier versions needed.
 */
export function commandOf(argv: readonly string[]): Command | null {
  const at = argv.findIndex((arg) => Object.hasOwn(LABELS, arg));
  if (at < 0) return null;
  const flag = argv[at]!;
  const before = argv.slice(0, at).filter((arg) => arg !== '--');
  return {
    flag,
    label: LABELS[flag]!,
    args: [...before, ...argv.slice(at + 1)],
  };
}

/** What a command answers when it cannot run at all. A hook never disturbs its session. */
export function couldNotStart(command: Command): CommandOutcome {
  if (command.flag === HEALTH_FLAG)
    return {
      code: 1,
      stdout:
        JSON.stringify({
          kind: 'agent-ops-health',
          ok: false,
          message: 'The app check could not start safely.',
        }) + '\n',
      stderr: '',
    };
  return {
    code: command.flag === HOOK_FLAG ? 0 : 1,
    stdout: '',
    stderr: `Agent Ops ${command.label}: The ${command.label} command could not start safely.\n`,
  };
}

/** Prints one text; resolves when it is out, or when nobody reads it any more. */
export function print(fd: 1 | 2, text: string): Promise<void> {
  return new Promise((done) => {
    if (!text) return done();
    // A console needs Node's own stream for accented letters.
    if (isatty(fd)) {
      (fd === 1 ? process.stdout : process.stderr).write(text, () => done());
      return;
    }
    const bytes = Buffer.from(text, 'utf8');
    for (let at = 0; at < bytes.length;) {
      try {
        at += writeSync(fd, bytes, at);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EAGAIN') continue;
        // A reader such as `head` may close early. The work is saved by then,
        // so the command ends quietly instead of failing on the closed output.
        break;
      }
    }
    done();
  });
}

/** Prints what a command answered. */
export async function answer(outcome: CommandOutcome): Promise<void> {
  await print(1, outcome.stdout);
  await print(2, outcome.stderr);
}

/** Reads the hook event from stdin, up to 1 MB. A console (no pipe) gives nothing. */
function readStdin(limit = 1 << 20): string {
  if (isatty(0)) return '';
  const chunks: Buffer[] = [];
  const buffer = Buffer.alloc(64 * 1024);
  let size = 0;
  for (;;) {
    let read: number;
    try {
      read = readSync(0, buffer, 0, buffer.length, null);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EAGAIN') continue;
      break;
    }
    if (read <= 0) break;
    size += read;
    if (size > limit) return '';
    chunks.push(Buffer.from(buffer.subarray(0, read)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The settings a command needs from config.json; defaults when it cannot be read. */
function settingsOf(dataDir: string) {
  try {
    const config = parseConfig(
      readFileSync(join(dataDir, 'config.json'), 'utf8'),
    );
    return {
      // '' means that the logs go to the data folder.
      agentDataDir: validAgentDataDir(config.agentDataDir)
        ? config.agentDataDir
        : '',
      tasksDir: config.tasksDir,
      readiness: config.readiness,
    };
  } catch {
    return {
      agentDataDir: '',
      tasksDir: '',
      readiness: { ...DEFAULT_READINESS },
    };
  }
}

async function health(o: CommandEnvironment): Promise<CommandOutcome> {
  const { version } = JSON.parse(
    readFileSync(join(o.outDir, '..', 'package.json'), 'utf8'),
  ) as { version: string };
  let receipt;
  try {
    receipt = await checkHealth({
      dataDir: resolveDataDir({
        env: o.env,
        development: !o.packaged,
        repoDir: o.repoDir,
      }),
      rendererDir: join(o.outDir, 'renderer'),
      mainDir: join(o.outDir, 'main'),
      preloadFile: join(o.outDir, 'preload', 'index.cjs'),
      resourcesDir: o.resourcesDir,
      version,
    });
  } catch {
    receipt = {
      kind: 'agent-ops-health',
      ok: false,
      version,
      message: 'The app data folder could not be opened safely.',
    };
  }
  return {
    code: receipt.ok ? 0 : 1,
    stdout: JSON.stringify(receipt) + '\n',
    stderr: '',
  };
}

/** Runs one command. It never throws. */
export async function runCommand(
  { flag, label, args }: Command,
  o: CommandEnvironment,
): Promise<CommandOutcome> {
  try {
    if (flag === HEALTH_FLAG) return await health(o);
    const dataDir = resolveDataDir({
      env: o.env,
      development: !o.packaged,
      repoDir: o.repoDir,
    });
    if (flag === REPORT_FLAG) return await runReport(args, { dataDir });
    if (flag === HANDOFF_FLAG)
      return await runHandoff(args, { dataDir, cwd: o.cwd });
    if (flag === HOOK_FLAG) return await runHook(readStdin(), { dataDir });
    // Bots are looked up in the real home folder only by the installed app.
    const homeDir = o.packaged ? homedir() : o.env.AGENT_OPS_ORCA_HOME;
    const { agentDataDir, tasksDir, readiness } = settingsOf(dataDir);
    if (flag === MISTAKE_FLAG || flag === PROOF_FLAG)
      return await (flag === MISTAKE_FLAG ? runMistake : runProof)(args, {
        dataDir,
        agentDataDir,
        cwd: o.cwd,
        ...(homeDir ? { homeDir } : {}),
      });
    if (flag === SCORECARD_FLAG)
      return await runScorecard(args, {
        dataDir,
        agentDataDir,
        thresholds: readiness,
        ...(homeDir
          ? {
              homeDir,
              // A read-only catalog scan, to show approved fixes as applied.
              catalog: {
                homes: {
                  homeDir,
                  roamingAppData: join(homeDir, 'AppData', 'Roaming'),
                  agentSkillsDir: agentSkillsFolder(tasksDir, o.env, homeDir),
                },
                git: catalogGit,
              },
            }
          : {}),
      });
    return await runSuggestions(args, {
      dataDir,
      agentDataDir,
      tasksDir,
      // The catalog reads the real home only in the installed app, like the
      // running app; otherwise the data folder's profile.
      homeDir: homeDir ?? join(dataDir, 'profile'),
    });
  } catch {
    return {
      code: flag === HOOK_FLAG ? 0 : 1,
      stdout: '',
      stderr: `Agent Ops ${label}: the Agent Ops data folder could not be found.\n`,
    };
  }
}

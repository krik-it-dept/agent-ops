// The opt-in Orca check: `orca bot tools --bot <uuid> --json`. Orca starts
// every MCP server the bot has to answer, which takes about 40 s, so it runs
// only when the owner presses the button for one bot. Orca's output is
// narrowed while it streams in (json.ts): only each server's name, own or
// inherited, plugin or not, its transport and a fixed problem category are
// kept. Commands, arguments, URLs, env, headers and Orca's problem text are
// skipped character by character and never held.

import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { childEnv, OrcaCliError, uuid } from '../orca/cli';
import { NarrowJson, type JsonPolicy, type Scanner } from './json';

/** Runs Orca with fixed arguments and hands its standard output over in chunks. */
export type ToolsRunner = (
  args: readonly string[],
  onText: (text: string) => void,
) => Promise<void>;

/** `orca bot tools` waits for Claude Code to start every server. */
export const TOOLS_TIMEOUT_MS = 120_000;
export const TOOLS_MAX_BYTES = 8 * 1024 * 1024;

export type ToolProblem = 'sign-in' | 'not-starting' | '';

export interface CliTool {
  name: string;
  source: 'own' | 'inherited';
  plugin: boolean;
  type: 'command' | 'url' | null;
  problem: ToolProblem;
}

/** Same characters the approved list accepts, so plugin:x:y names match. */
export const TOOL_NAME = /^[A-Za-z0-9][\w.@:/-]{0,79}$/;
const SIGN_IN = /sign.?in|log.?in|auth|credential/;

/** Reads a problem text one character at a time; keeps only its category. */
function problemScanner(): Scanner {
  let window = '';
  let signIn = false;
  return {
    push(text) {
      for (const c of text) {
        window = (window + c.toLowerCase()).slice(-12);
        if (!signIn && SIGN_IN.test(window)) signIn = true;
      }
    },
    result: () => (signIn ? 'sign-in' : 'not-starting'),
  };
}

const ENTRY_KEYS = new Set(['name', 'type', 'source', 'plugin']);

/** What is kept of `orca bot tools --json` while it streams. */
export const toolsPolicy: JsonPolicy = {
  wanted(p) {
    if (p.length === 0) return true;
    if (p.length === 1) return p[0] === 'ok' || p[0] === 'result';
    if (p[0] !== 'result') return false;
    const [, part] = p;
    if (part === 'own' || part === 'inherited') {
      if (p.length <= 3) return true;
      // Other fields are kept as presence only, so 'command' or 'url' shows the transport.
      return p.length === 4;
    }
    if (part === 'problems') return p.length <= 4;
    return false;
  },
  string(p) {
    if (p[1] === 'own' || p[1] === 'inherited')
      return p.length === 4 && ENTRY_KEYS.has(p[3]!) ? 'keep' : 'presence';
    if (p[1] === 'problems')
      return p.length === 4 && p[2] === '[]' && p[3] === 'name'
        ? 'keep'
        : problemScanner();
    return 'presence';
  },
};

function transport(raw: Record<string, unknown>): 'command' | 'url' | null {
  const t = typeof raw.type === 'string' ? raw.type.toLowerCase() : '';
  if (t === 'stdio' || t === 'command' || t === 'local') return 'command';
  if (t === 'http' || t === 'sse' || t === 'url' || t === 'remote')
    return 'url';
  // Only the presence of these fields is looked at, never their values.
  if ('command' in raw) return 'command';
  if ('url' in raw) return 'url';
  return null;
}

/** A problem as one of two fixed categories; Orca's text is not kept. */
export function problemCategory(value: unknown): ToolProblem {
  if (value === null || value === undefined || value === false) return '';
  const parts =
    typeof value === 'string'
      ? [value]
      : value && typeof value === 'object'
        ? Object.values(value as Record<string, unknown>).filter(
            (v): v is string => typeof v === 'string',
          )
        : [];
  return parts.some((p) => /sign.?in|log.?in|auth|credential/i.test(p))
    ? 'sign-in'
    : 'not-starting';
}

/** The narrowed `result` of `orca bot tools` as a list of named servers. */
export function narrowTools(result: unknown): CliTool[] {
  const r = (result ?? {}) as Record<string, unknown>;
  // Problems come keyed by server name, or as a list of { name, ... }.
  const problems: Record<string, unknown> = {};
  if (Array.isArray(r.problems)) {
    for (const p of r.problems)
      if (p && typeof p === 'object') {
        const n = (p as Record<string, unknown>).name;
        if (typeof n === 'string') {
          const rest = { ...(p as Record<string, unknown>) };
          delete rest.name;
          problems[n] = rest;
        }
      }
  } else if (r.problems && typeof r.problems === 'object')
    Object.assign(problems, r.problems);
  const out: CliTool[] = [];
  const seen = new Set<string>();
  for (const source of ['own', 'inherited'] as const) {
    const list = Array.isArray(r[source]) ? (r[source] as unknown[]) : [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const raw = entry as Record<string, unknown>;
      const name = typeof raw.name === 'string' ? raw.name : '';
      if (!TOOL_NAME.test(name) || seen.has(name)) continue;
      seen.add(name);
      out.push({
        name,
        source,
        plugin: raw.plugin === true,
        type: transport(raw),
        problem: Object.prototype.hasOwnProperty.call(problems, name)
          ? problemCategory(problems[name])
          : '',
      });
    }
  }
  return out;
}

/** Runs the check for one bot and returns its servers by name. */
export async function botTools(
  runner: ToolsRunner,
  botId: string,
): Promise<CliTool[]> {
  const parser = new NarrowJson(toolsPolicy);
  try {
    await runner(['bot', 'tools', '--bot', uuid(botId), '--json'], (text) =>
      parser.write(text),
    );
  } catch (e) {
    throw e instanceof OrcaCliError
      ? e
      : new OrcaCliError('Orca gave an answer Agent Ops cannot read.');
  }
  let value: unknown;
  try {
    value = parser.end();
  } catch {
    throw new OrcaCliError('Orca gave an answer Agent Ops cannot read.');
  }
  const envelope = value as { ok?: unknown; result?: unknown } | undefined;
  if (!envelope || envelope.ok !== true || typeof envelope.result !== 'object')
    throw new OrcaCliError('Orca refused the request.');
  return narrowTools(envelope.result);
}

/** spawn with no shell, a time limit and an output limit; stdout streams to onText. */
export function streamRunner(
  executable: string,
  timeout = TOOLS_TIMEOUT_MS,
): ToolsRunner {
  return (args, onText) =>
    new Promise((resolve, reject) => {
      const child = spawn(executable, [...args], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: childEnv(),
      });
      const decoder = new StringDecoder('utf8');
      let bytes = 0;
      let settled = false;
      const finish = (error: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          child.kill();
          reject(error);
        } else resolve();
      };
      const timer = setTimeout(
        () => finish(new OrcaCliError('Orca did not answer in time.')),
        timeout,
      );
      child.stdout.on('data', (chunk: Buffer) => {
        if (settled) return;
        bytes += chunk.length;
        if (bytes > TOOLS_MAX_BYTES)
          return finish(new OrcaCliError('Orca gave too long an answer.'));
        try {
          onText(decoder.write(chunk));
        } catch (e) {
          finish(e instanceof Error ? e : new OrcaCliError('Bad answer.'));
        }
      });
      child.on('error', () => finish(new OrcaCliError('Orca did not answer.')));
      // Orca prints a JSON error envelope and exits non-zero on refusals, so
      // the exit code is not checked: the envelope decides.
      child.on('close', () => {
        if (settled) return;
        try {
          const rest = decoder.end();
          if (rest) onText(rest);
          finish(null);
        } catch (e) {
          finish(e instanceof Error ? e : new OrcaCliError('Bad answer.'));
        }
      });
    });
}

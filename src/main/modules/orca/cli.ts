// Calls the Orca command line program with a fixed set of read verbs.
// There is no general command runner: each function below builds its own
// argument list, and the only variable parts are UUIDs and event IDs that
// were validated first (they come from this module's own cache).

import { execFile } from 'node:child_process';

/** Runs the Orca program with the given arguments and returns standard output. */
export type OrcaRunner = (args: readonly string[]) => Promise<string>;

export const CLI_TIMEOUT_MS = 10_000;
export const CLI_MAX_BUFFER = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVENT = /^e\d{1,12}$/;

export class OrcaCliError extends Error {}
/** Orca answered, but with a refusal; the message is Orca's own. */
export class OrcaRefusal extends OrcaCliError {}

/** execFile with no shell, a 10 s timeout and an 8 MiB output limit. */
export function processRunner(executable: string): OrcaRunner {
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(
        executable,
        [...args],
        {
          shell: false,
          windowsHide: true,
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: CLI_MAX_BUFFER,
          encoding: 'utf8',
          env: childEnv(),
        },
        (error, stdout) => {
          // Orca prints a JSON error envelope and exits non-zero on refusals.
          if (
            error &&
            !String(stdout ?? '')
              .trim()
              .startsWith('{')
          )
            reject(new OrcaCliError('Orca did not answer.'));
          else resolve(String(stdout));
        },
      );
    });
}

/** The parent environment without variables that point the Orca program at another Orca server. */
export function childEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env))
    if (!['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE'].includes(key.toUpperCase()))
      out[key] = value;
  return out;
}

/** Only the question text and time are kept; decisions and other fields are dropped. */
function narrowQuestion(value: unknown): CliWait | null {
  if (typeof value === 'string') return { text: value, at: 0 };
  if (!value || typeof value !== 'object') return null;
  const q = value as Record<string, unknown>;
  const text = [q.text, q.question, q.title].find(
    (v): v is string => typeof v === 'string',
  );
  return text ? { text, at: num(q.at) } : null;
}

export function uuid(value: string): string {
  if (!UUID.test(value)) throw new OrcaCliError('Not an Orca ID.');
  return value;
}

async function call(runner: OrcaRunner, args: string[]): Promise<unknown> {
  let output: string;
  try {
    output = await runner(args);
  } catch (e) {
    throw e instanceof OrcaCliError
      ? e
      : new OrcaCliError('Orca did not answer.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new OrcaCliError('Orca gave an answer Agent Ops cannot read.');
  }
  const envelope = parsed as {
    ok?: unknown;
    result?: unknown;
    error?: { message?: unknown } | null;
  } | null;
  if (
    !envelope ||
    envelope.ok !== true ||
    !envelope.result ||
    typeof envelope.result !== 'object'
  ) {
    const why = str(envelope?.error?.message)
      .replace(/\p{Cc}+/gu, ' ')
      .slice(0, 200);
    throw new OrcaRefusal(`Orca refused the request${why ? `: ${why}` : '.'}`);
  }
  return envelope.result;
}

export interface CliBot {
  id: string;
  name: string;
  agent: string;
  paused: boolean;
  /** The paired Orca server the bot lives on; absent for a bot of this PC. */
  server?: string;
}
export interface CliWait {
  text: string;
  at: number;
}
export interface CliLink {
  kind: string;
  ref: string;
  title?: string | null;
  name?: string | null;
  state?: string | null;
  agent?: string | null;
}
export interface CliItem {
  uid: string;
  number: number;
  title: string;
  status: string;
  doneMeans: string | null;
  question: CliWait | null;
  wait: CliWait | null;
  links: CliLink[];
  lastEventId: string | null;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
}
export interface CliEvent {
  id: string;
  kind: string;
  at: number;
  data?: Record<string, unknown>;
}
export interface CliChat {
  id: string;
  lastActivityAt: number;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : 0;
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.filter(
        (x): x is Record<string, unknown> => !!x && typeof x === 'object',
      )
    : [];

/** A server's name, from `{ name, on }` or plain text; '' for this PC. */
const serverName = (v: unknown): string =>
  v && typeof v === 'object'
    ? str((v as { name?: unknown }).name) || 'another Orca server'
    : str(v);

/**
 * `orca bot list --json`: this PC's bots and those of paired servers. A
 * paired server that did not answer is in `unreachable`, without its bots.
 */
export async function listBots(
  runner: OrcaRunner,
): Promise<{ bots: CliBot[]; unreachable: string[] }> {
  const result = (await call(runner, ['bot', 'list', '--json'])) as {
    bots?: unknown;
    unreachable?: unknown;
  };
  return {
    bots: list(result.bots)
      .filter((b) => UUID.test(str(b.id)))
      .map((b) => {
        const server = serverName(b.server);
        return {
          id: str(b.id),
          name: str(b.name),
          agent: str(b.agent),
          paused: b.paused === true,
          ...(server ? { server } : {}),
        };
      }),
    unreachable: list(result.unreachable).map(serverName),
  };
}

function item(raw: Record<string, unknown>): CliItem | null {
  if (!UUID.test(str(raw.uid))) return null;
  const wait = raw.wait as Record<string, unknown> | null;
  return {
    uid: str(raw.uid),
    number: num(raw.number),
    title: str(raw.title),
    status: str(raw.status),
    doneMeans: str(raw.doneMeans),
    question: narrowQuestion(raw.question),
    wait:
      wait && typeof wait === 'object'
        ? { text: str(wait.text), at: num(wait.at) }
        : null,
    links: list(raw.links).map((l) => ({
      kind: str(l.kind),
      ref: str(l.ref),
      title: str(l.title),
      name: str(l.name),
      state: str(l.state),
      agent: str(l.agent),
    })),
    lastEventId: EVENT.test(str(raw.lastEventId)) ? str(raw.lastEventId) : null,
    createdAt: num(raw.createdAt),
    updatedAt: num(raw.updatedAt),
    closedAt: raw.closedAt == null ? null : num(raw.closedAt),
  };
}

/**
 * `orca bot item list --bot <uuid> [--all] --limit 100 --json`. Orca needs
 * the bot named; without --all it lists open items only.
 */
export async function listItems(
  runner: OrcaRunner,
  botId: string,
  all: boolean,
): Promise<{ items: CliItem[]; counts: Record<string, number> }> {
  const result = (await call(runner, [
    'bot',
    'item',
    'list',
    '--bot',
    uuid(botId),
    ...(all ? ['--all'] : []),
    '--limit',
    '100',
    '--json',
  ])) as { items?: unknown; counts?: unknown };
  const counts: Record<string, number> = {};
  if (result.counts && typeof result.counts === 'object')
    for (const [k, v] of Object.entries(result.counts))
      if (/^[a-z_]{1,32}$/.test(k)) counts[k] = num(v);
  return {
    items: list(result.items)
      .map(item)
      .filter((i): i is CliItem => !!i),
    counts,
  };
}

/** `orca bot item show --id <uuid> [--after <eventId>] --json` */
export async function showItem(
  runner: OrcaRunner,
  uid: string,
  after: string | null,
): Promise<{ item: CliItem | null; events: CliEvent[] }> {
  if (after !== null && !EVENT.test(after))
    throw new OrcaCliError('Not an Orca event ID.');
  const result = (await call(runner, [
    'bot',
    'item',
    'show',
    '--id',
    uuid(uid),
    ...(after ? ['--after', after] : []),
    '--json',
  ])) as { item?: unknown; events?: unknown };
  return {
    item:
      result.item && typeof result.item === 'object'
        ? item(result.item as Record<string, unknown>)
        : null,
    events: list(result.events)
      .filter((e) => EVENT.test(str(e.id)))
      .map((e) => ({
        id: str(e.id),
        kind: str(e.kind),
        at: num(e.at),
        ...(e.data && typeof e.data === 'object'
          ? { data: pickEventData(e.data as Record<string, unknown>) }
          : {}),
      })),
  };
}

/** Only status changes are kept from an event's data; comments and reports are not cached. */
function pickEventData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ['from', 'to', 'status'])
    if (typeof data[key] === 'string') out[key] = data[key];
  return out;
}

/** `orca bot chats --bot <uuid> --json` */
export async function listChats(
  runner: OrcaRunner,
  botId: string,
): Promise<CliChat[]> {
  const result = (await call(runner, [
    'bot',
    'chats',
    '--bot',
    uuid(botId),
    '--json',
  ])) as { chats?: unknown };
  return list(result.chats).map((c) => ({
    id: str(c.id),
    lastActivityAt: num(c.lastActivityAt),
  }));
}

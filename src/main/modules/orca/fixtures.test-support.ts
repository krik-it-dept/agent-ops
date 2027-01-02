// Synthetic bot folders and Orca CLI answers. No real bot names, memory or
// item text: every name here is made up for tests.

import path from 'node:path';
import { put } from '../../lib/safe-io/test-helpers';
import type { OrcaRunner } from './cli';

export const CANARY = 'CANARY-SECRET-7f3e9d';
export const ALPHA = 'aaaaaaaa-1111-4111-8111-111111111111';
export const BETA = 'bbbbbbbb-2222-4222-8222-222222222222';
export const GHOST = 'cccccccc-3333-4333-8333-333333333333';
export const ITEM_WAIT = 'dddddddd-4444-4444-8444-444444444444';
export const ITEM_ASK = 'eeeeeeee-5555-4555-8555-555555555555';
export const ITEM_DONE = 'ffffffff-6666-4666-8666-666666666666';

/** Every file name that must never be opened. */
export const FORBIDDEN = [
  '.env',
  'credentials.json',
  'webhook-calls/call-1.json',
  'lark-inbox/msg-1.json',
  'tools/tool.md',
  'prompts/prompt.md',
  'memory/.env',
  'memory/secrets.md',
  'skills/demo/.env',
  'skills/demo/notes.md',
];

/** Builds <home>/.orca/bots with two live bot folders and one orphan. */
export function makeHome(home: string): string {
  const bots = path.join(home, '.orca', 'bots');
  const bot = (folder: string, id: string, name: string) => {
    const dir = path.join(bots, folder);
    put(
      path.join(dir, 'bot.json'),
      JSON.stringify({ id, name, agent: 'claude', avatar: 'x', members: [] }),
    );
    put(path.join(dir, 'SOUL.md'), `# ${name}\nA sample role.\n`);
    put(path.join(dir, 'MEMORY.md'), `# Memory of ${name}\n- fact one\n`);
    put(path.join(dir, 'memory', 'topic.md'), 'A remembered topic.\n');
    put(
      path.join(dir, 'memory', 'journal', '2026-11.md'),
      '# Journal 2026-11\n- 2026-11-30 | item #3 | done | Older sample work\n',
    );
    put(
      path.join(dir, 'memory', 'journal', '2026-12.md'),
      '# Journal 2026-12\n- 2026-12-01 | item #4 | done | First sample\n- 2026-12-02 | item #5 | canceled | Newest sample\n',
    );
    put(
      path.join(dir, 'skills', 'demo', 'SKILL.md'),
      '---\nname: demo\ndescription: A sample skill.\n---\nBody\n',
    );
    for (const file of FORBIDDEN) put(path.join(dir, file), `${CANARY}\n`);
    return dir;
  };
  bot('alpha-folder', ALPHA, 'Sample Alpha');
  bot('beta-folder', BETA, 'Sample Beta');
  bot('old-folder', GHOST, 'Sample Ghost');
  return bots;
}

function envelope(result: unknown): string {
  return JSON.stringify({ id: 'x', ok: true, result });
}

export function sampleItems(botId: string) {
  if (botId !== ALPHA) return [];
  return [
    {
      uid: ITEM_WAIT,
      number: 7,
      title: 'Sample waiting item',
      doneMeans: 'Sample done-means',
      status: 'waiting',
      question: null,
      wait: { text: 'Waits for a sample reply', at: Date.UTC(2026, 11, 10) },
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_sample',
          title: 'Sample worker',
          state: 'completed',
          agent: 'claude',
          report: { subject: 's', body: CANARY },
        },
      ],
      lastEventId: 'e12',
      createdAt: Date.UTC(2026, 11, 1),
      updatedAt: Date.UTC(2026, 11, 10),
      closedAt: null,
    },
    {
      uid: ITEM_ASK,
      number: 8,
      title: 'Sample question item',
      doneMeans: 'Answered',
      status: 'needs_you',
      question: {
        eventId: 'e19',
        text: 'Which sample option?',
        gist: 'gist',
        decisions: [CANARY],
        at: Date.UTC(2026, 11, 11),
      },
      wait: null,
      links: [],
      lastEventId: 'e20',
      createdAt: Date.UTC(2026, 11, 2),
      updatedAt: Date.UTC(2026, 11, 11),
      closedAt: null,
    },
    {
      uid: ITEM_DONE,
      number: 9,
      title: 'Sample closed item',
      doneMeans: '',
      status: 'done',
      question: null,
      wait: null,
      links: [],
      lastEventId: 'e30',
      createdAt: Date.UTC(2026, 11, 3),
      updatedAt: Date.UTC(2026, 11, 4),
      closedAt: Date.UTC(2026, 11, 4),
    },
  ];
}

/** A fake orca.exe that answers the fixed read verbs and records every call. */
export function fakeOrca(
  options: {
    down?: () => boolean;
    delay?: number;
    /** Extra entries of `orca bot list`, such as bots of a paired server. */
    bots?: () => Record<string, unknown>[];
    /** Paired servers that did not answer. */
    unreachable?: () => { name: string }[];
    /** How Orca fails for one bot's items: a refusal text or an exception. */
    failItems?: (bot: string) => string | Error | undefined;
  } = {},
) {
  const calls: string[][] = [];
  let running = 0;
  let maxRunning = 0;
  const runner: OrcaRunner = async (args) => {
    calls.push([...args]);
    if (options.down?.()) throw new Error('spawn ENOENT');
    running++;
    maxRunning = Math.max(maxRunning, running);
    const delay = options.delay ?? 2;
    if (delay) await new Promise((r) => setTimeout(r, delay));
    else await Promise.resolve();
    running--;
    const [a, b, c] = args;
    if (a === 'bot' && b === 'list')
      return envelope({
        bots: [
          { id: ALPHA, name: 'Sample Alpha', agent: 'claude', paused: false },
          { id: BETA, name: 'Sample Beta', agent: 'codex', paused: true },
          ...(options.bots?.() ?? []),
        ],
        unreachable: options.unreachable?.() ?? [],
      });
    if (a === 'bot' && b === 'item' && c === 'list') {
      const bot = args[args.indexOf('--bot') + 1]!;
      const fail = options.failItems?.(bot);
      if (fail instanceof Error) throw fail;
      if (fail)
        return JSON.stringify({
          ok: false,
          error: { code: 'x', message: fail },
        });
      const items = sampleItems(bot);
      return envelope({
        items: args.includes('--all')
          ? items
          : items.filter((i) => i.status !== 'done'),
        counts: Object.fromEntries(
          [...new Set(items.map((i) => i.status))].map((s) => [
            s,
            items.filter((i) => i.status === s).length,
          ]),
        ),
      });
    }
    if (a === 'bot' && b === 'item' && c === 'show')
      return envelope({
        item: null,
        events: [
          {
            id: 'e5',
            kind: 'status',
            data: { from: 'planned', to: 'waiting', note: CANARY },
            at: Date.UTC(2026, 11, 9),
          },
          {
            id: args.includes(ITEM_WAIT)
              ? 'e12'
              : args.includes(ITEM_ASK)
                ? 'e20'
                : 'e30',
            kind: 'commented',
            data: { text: CANARY },
            at: Date.UTC(2026, 11, 10),
          },
        ],
      });
    if (a === 'bot' && b === 'chats')
      return envelope({
        chats: [{ id: 'c1', lastActivityAt: Date.UTC(2026, 11, 12) }],
      });
    return JSON.stringify({ ok: false, error: { code: 'x', message: 'no' } });
  };
  return { runner, calls, maxRunning: () => maxRunning };
}

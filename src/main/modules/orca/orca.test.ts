import { readdirSync, readFileSync, appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { junction, put, tempDir } from '../../lib/safe-io/test-helpers';
import { cacheFile } from './paths';
import {
  listBots,
  listChats,
  listItems,
  showItem,
  processRunner,
  CLI_MAX_BUFFER,
  CLI_TIMEOUT_MS,
} from './cli';
import { BotFiles, MAX_FILE_BYTES, nodeBotFs, type BotFs } from './files';
import { parseJournal, parseJournalLine } from './journal';
import { allowedBotFile, botsDir, orcaExecutable } from './paths';
import {
  HIDDEN_REFRESH_MS,
  limitRunner,
  OrcaService,
  VISIBLE_REFRESH_MS,
} from './service';
import { BotsWatcher } from './watch';
import {
  ALPHA,
  BETA,
  CANARY,
  FORBIDDEN,
  GHOST,
  ITEM_ASK,
  ITEM_DONE,
  ITEM_WAIT,
  fakeOrca,
  makeHome,
  sampleItems,
} from './fixtures.test-support';

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: execFileMock,
}));

/** A file system port that records every path it is asked about. */
function recordingFs() {
  const opened: string[] = [];
  const touched: string[] = [];
  const fs: BotFs = {
    lstat: (p) => {
      touched.push(p);
      return nodeBotFs.lstat(p);
    },
    readdir: (p) => {
      touched.push(p);
      return nodeBotFs.readdir(p);
    },
    readHead: (p, limit) => {
      opened.push(p);
      return nodeBotFs.readHead(p, limit);
    },
  };
  return { fs, opened, touched };
}

function setup(down = false) {
  const root = tempDir();
  const home = path.join(root, 'home');
  const data = path.join(root, 'data');
  const dir = makeHome(home);
  let isDown = down;
  const orca = fakeOrca({ down: () => isDown });
  const rec = recordingFs();
  const events: string[] = [];
  const make = () =>
    new OrcaService({
      dataDir: data,
      homeDir: home,
      runner: orca.runner,
      files: new BotFiles(rec.fs),
      watch: false,
      changed: (e) => events.push(e.checkedAt),
      now: () => new Date('2026-12-15T08:00:00.000Z'),
    });
  return {
    root,
    home,
    data,
    dir,
    orca,
    rec,
    events,
    make,
    setDown: (v: boolean) => (isDown = v),
  };
}

describe('paths', () => {
  it('allows only the allowlisted bot files', () => {
    for (const ok of [
      'bot.json',
      'SOUL.md',
      'MEMORY.md',
      'memory/topic.md',
      'memory/journal/2026-12.md',
      'skills/demo/SKILL.md',
    ])
      expect(allowedBotFile(ok), ok).toBe(true);
    for (const bad of [
      ...FORBIDDEN,
      'AGENTS.md',
      'CLAUDE.md',
      'avatar.png',
      'memory/notes.txt',
      'memory/../.env',
      'memory/api-keys.md',
      'skills/demo/sub/SKILL.md',
      '.claude/settings.json',
      'webhook-calls/x.md',
      'memory/tools/x.md',
      'C:/x/SOUL.md',
    ])
      expect(allowedBotFile(bad), bad).toBe(false);
  });

  it('is the only module file that names Orca paths', () => {
    const dir = __dirname;
    for (const name of readdirSync(dir)) {
      if (name === 'paths.ts' || name.includes('.test')) continue;
      const text = readFileSync(path.join(dir, name), 'utf8');
      expect(text, name).not.toMatch(/\.orca|orca\.exe|cache\.json|Programs/);
    }
    expect(botsDir('H')).toBe(path.join('H', '.orca', 'bots'));
    expect(orcaExecutable('L')).toBe(
      path.join('L', 'Programs', 'orca', 'resources', 'bin', 'orca.exe'),
    );
  });
});

describe('cli', () => {
  it('uses only the fixed read verbs', async () => {
    const { runner, calls } = fakeOrca();
    await listBots(runner);
    await listItems(runner, ALPHA, true);
    await listItems(runner, ALPHA, false);
    await showItem(runner, ITEM_WAIT, 'e4');
    await showItem(runner, ITEM_WAIT, null);
    await listChats(runner, ALPHA);
    expect(calls).toEqual([
      ['bot', 'list', '--json'],
      [
        'bot',
        'item',
        'list',
        '--bot',
        ALPHA,
        '--all',
        '--limit',
        '100',
        '--json',
      ],
      ['bot', 'item', 'list', '--bot', ALPHA, '--limit', '100', '--json'],
      ['bot', 'item', 'show', '--id', ITEM_WAIT, '--after', 'e4', '--json'],
      ['bot', 'item', 'show', '--id', ITEM_WAIT, '--json'],
      ['bot', 'chats', '--bot', ALPHA, '--json'],
    ]);
  });

  it('refuses anything but UUIDs and event IDs', async () => {
    const { runner, calls } = fakeOrca();
    await expect(listItems(runner, 'Sample Alpha', true)).rejects.toThrow();
    await expect(listItems(runner, `${ALPHA} --x`, true)).rejects.toThrow();
    await expect(showItem(runner, ITEM_WAIT, 'e1; rm')).rejects.toThrow();
    await expect(listChats(runner, '--all')).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('refuses error envelopes and unreadable output', async () => {
    await expect(
      listBots(async () => '{"ok":false,"error":{"message":"x"}}'),
    ).rejects.toThrow('refused');
    await expect(listBots(async () => 'not json')).rejects.toThrow();
  });

  it('runs orca.exe with no shell, a timeout and an output limit', async () => {
    execFileMock.mockImplementation((_f, _a, _o, done) =>
      done(null, '{"ok":true,"result":{"bots":[]}}'),
    );
    await expect(listBots(processRunner('C:/x/orca.exe'))).resolves.toEqual({
      bots: [],
      unreachable: [],
    });
    const [file, args, options] = execFileMock.mock.calls[0]!;
    expect(file).toBe('C:/x/orca.exe');
    expect(args).toEqual(['bot', 'list', '--json']);
    expect(options).toMatchObject({
      shell: false,
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: CLI_MAX_BUFFER,
      windowsHide: true,
    });
    expect(CLI_TIMEOUT_MS).toBe(10_000);
    expect(CLI_MAX_BUFFER).toBe(8 * 1024 * 1024);
  });
});

describe('journal', () => {
  it('parses the journal line format', () => {
    expect(
      parseJournalLine('- 2026-12-14 | item #7 | done | Sample | with bar'),
    ).toEqual({
      date: '2026-12-14',
      item: 7,
      status: 'done',
      title: 'Sample | with bar',
    });
    expect(parseJournalLine('# Journal 2026-12')).toBeNull();
    expect(parseJournalLine('- 2026-12-14 | chat | note | Hi')).toMatchObject({
      item: null,
      status: 'note',
    });
  });
  it('orders newest first', () => {
    const entries = parseJournal([
      '- 2026-12-01 | item #1 | done | A\n- 2026-12-01 | item #2 | done | B',
      '- 2026-11-30 | item #0 | done | Z',
    ]);
    expect(entries.map((e) => e.item)).toEqual([2, 1, 0]);
  });
});

describe('service', () => {
  it('lists exactly the live bots and the orphan folders separately', async () => {
    const t = setup();
    const service = t.make();
    await service.refresh();
    const list = await service.list();
    expect(list.bots.map((b) => b.id)).toEqual([ALPHA, BETA]);
    expect(list.orphans).toEqual([
      { folder: 'old-folder', name: 'Sample Ghost', id: GHOST },
    ]);
    expect(list.orca).toEqual({
      reachable: true,
      checkedAt: '2026-12-15T08:00:00.000Z',
      error: '',
    });
    const alpha = list.bots[0]!;
    expect(alpha).toMatchObject({
      folder: 'alpha-folder',
      paused: false,
      openItems: { waiting: 1, needs_you: 1 },
      newestJournal: { date: '2026-12-02', item: 5, status: 'canceled' },
      lastActivityAt: '2026-12-12T00:00:00.000Z',
    });
    expect(list.bots[1]).toMatchObject({ paused: true, agent: 'codex' });
    await service.stop();
  });

  it('shows the wait or question of every open item, and its workers', async () => {
    const t = setup();
    const service = t.make();
    await service.refresh();
    await service.backfill();
    const detail = (await service.get(ALPHA))!;
    expect(detail.items.map((i) => i.uid)).toEqual([ITEM_ASK, ITEM_WAIT]);
    for (const item of detail.items)
      expect(item.question || item.waitingOn).not.toBe('');
    expect(detail.items[0]).toMatchObject({
      question: 'Which sample option?',
      since: '2026-12-11T00:00:00.000Z',
    });
    expect(detail.items[1]).toMatchObject({
      waitingOn: 'Waits for a sample reply',
      since: '2026-12-10T00:00:00.000Z',
      links: [
        {
          kind: 'dispatch',
          title: 'Sample worker',
          state: 'completed',
          agent: 'claude',
        },
      ],
    });
    expect(detail.role?.text).toContain('A sample role.');
    expect(detail.memory.map((m) => m.path)).toEqual([
      'MEMORY.md',
      'memory/topic.md',
    ]);
    expect(detail.journal.map((j) => j.item)).toEqual([5, 4, 3]);
    expect(detail.skills).toEqual([
      { name: 'demo', description: 'A sample skill.' },
    ]);
    const orphan = (await service.get(GHOST))!;
    expect(orphan.items).toEqual([]);
    expect(orphan.role?.text).toContain('Sample Ghost');
    expect(
      await service.get('99999999-9999-4999-8999-999999999999'),
    ).toBeNull();
    await service.stop();
  });

  it('never opens .env, credentials or webhook files (canary)', async () => {
    const t = setup();
    const service = t.make();
    await service.refresh();
    await service.backfill();
    const output = JSON.stringify([
      await service.list(),
      ...(await Promise.all([ALPHA, BETA, GHOST].map((id) => service.get(id)))),
    ]);
    const watcher = new BotsWatcher(t.dir, {
      files: new BotFiles(t.rec.fs),
      changed: () => {},
      native: false,
    });
    await watcher.start();
    await watcher.poll();
    await watcher.stop();
    expect(output).not.toContain(CANARY);
    expect(readFileSync(cacheFile(t.data), 'utf8')).not.toContain(CANARY);
    expect(t.rec.opened.length).toBeGreaterThan(0);
    const forbidden = (p: string) =>
      /[\\/](\.env|credentials\.json|webhook-calls|lark-inbox|tools|prompts|secrets\.md|notes\.md)([\\/]|$)/i.test(
        p,
      );
    expect(t.rec.opened.filter(forbidden)).toEqual([]);
    // Denied folders are not even listed or examined.
    expect(
      t.rec.touched.filter((p) =>
        /[\\/](webhook-calls|lark-inbox|tools|prompts)([\\/]|$)/.test(p),
      ),
    ).toEqual([]);
    for (const p of t.rec.opened) {
      const inner = path.relative(t.dir, p).split(path.sep).slice(1).join('/');
      expect(allowedBotFile(inner), p).toBe(true);
    }
    await service.stop();
  });

  it('keeps showing cached data with a stale status when Orca is closed', async () => {
    const t = setup();
    const first = t.make();
    await first.refresh();
    await first.stop();
    t.setDown(true);
    const second = t.make();
    await second.refresh();
    const list = await second.list();
    expect(list.orca).toEqual({
      reachable: false,
      checkedAt: '2026-12-15T08:00:00.000Z',
      error: 'Orca is not reachable. Is Orca running?',
    });
    expect(list.bots.map((b) => b.id)).toEqual([ALPHA, BETA]);
    expect((await second.get(ALPHA))!.items).toHaveLength(2);
    expect(t.events.at(-1)).toBe('2026-12-15T08:00:00.000Z');
    await second.stop();
  });

  it('skips one bot that cannot be read, refreshes the others and marks it out of date', async () => {
    const t = setup();
    let time = new Date('2026-12-15T08:00:00.000Z');
    let fail: string | Error | undefined = 'Bot not found';
    const logs: string[] = [];
    const orca = fakeOrca({
      failItems: (id) => (id === ALPHA ? fail : undefined),
    });
    const make = () =>
      new OrcaService({
        dataDir: t.data,
        homeDir: t.home,
        runner: orca.runner,
        changed: () => {},
        watch: false,
        now: () => time,
        log: (category) => logs.push(category),
      });
    const service = make();
    const bot = async (id: string, from = service) =>
      (await from.list()).bots.find((b) => b.id === id)!;
    // Never read before: no data, and the reason is Orca's own.
    await service.refresh();
    expect((await service.list()).orca).toMatchObject({
      reachable: true,
      error: '',
    });
    expect((await bot(ALPHA)).unread).toEqual({
      checkedAt: '',
      error: 'Orca refused the request: Bot not found',
    });
    expect(await bot(BETA)).toMatchObject({ server: '', unread: null });
    expect(orca.calls.some((c) => c[2] === 'list' && c.includes(BETA))).toBe(
      true,
    );

    fail = undefined;
    await service.refresh();
    expect((await bot(ALPHA)).unread).toBeNull();
    const items = (await service.get(ALPHA))!.items;
    expect(items).toHaveLength(2);

    // It stops answering: the last items stay, with the time they are from.
    fail = new Error('timed out');
    for (const minute of [2, 4]) {
      time = new Date(Date.UTC(2026, 11, 15, 8, minute));
      await service.refresh();
      expect((await bot(ALPHA)).unread).toEqual({
        checkedAt: '2026-12-15T08:00:00.000Z',
        error: 'Orca did not answer.',
      });
    }
    expect((await service.list()).orca.checkedAt).toBe(time.toISOString());
    expect((await service.get(ALPHA))!.items).toHaveLength(2);
    // Once for each new reason, not every 2 minutes.
    expect(logs).toEqual([
      `Orca could not read bot ${ALPHA}`,
      `Orca could not read bot ${ALPHA}`,
    ]);
    await service.stop();
    // The mark survives a restart.
    const again = make();
    expect((await bot(ALPHA, again)).unread?.checkedAt).toBe(
      '2026-12-15T08:00:00.000Z',
    );
    await again.stop();
  });

  it('never asks for the items of a bot on another Orca server, and keeps it while that server is off', async () => {
    const t = setup();
    const far = '99999999-9999-4999-8999-999999999999';
    let on = true;
    const orca = fakeOrca({
      bots: () =>
        on
          ? [
              {
                id: far,
                name: 'Sample Coach',
                agent: 'claude',
                paused: false,
                server: { name: 'sample-laptop', on: true },
              },
            ]
          : [],
      unreachable: () => (on ? [] : [{ name: 'sample-laptop' }]),
    });
    const service = new OrcaService({
      dataDir: t.data,
      homeDir: t.home,
      runner: orca.runner,
      changed: () => {},
      watch: false,
    });
    for (const state of [true, false]) {
      on = state;
      await service.refresh();
      const list = await service.list();
      expect(list.orca.reachable).toBe(true);
      expect(list.bots.map((b) => [b.id, b.server])).toEqual([
        [ALPHA, ''],
        [BETA, ''],
        [far, 'sample-laptop'],
      ]);
      expect(list.bots.every((b) => b.unread === null)).toBe(true);
    }
    expect(orca.calls.some((c) => c.includes(far))).toBe(false);
    await service.stop();
  });

  it('counts Orca as closed when no bot answers after the list', async () => {
    const t = setup();
    const orca = fakeOrca({ failItems: () => new Error('gone') });
    const service = new OrcaService({
      dataDir: t.data,
      homeDir: t.home,
      runner: orca.runner,
      changed: () => {},
      watch: false,
    });
    await service.refresh();
    expect((await service.list()).orca.reachable).toBe(false);
    expect(existsSync(cacheFile(t.data))).toBe(false);
    await service.stop();
  });

  it('before Orca ever answers, shows folders and no orphans', async () => {
    const t = setup(true);
    const service = t.make();
    await service.refresh();
    const list = await service.list();
    expect(list.orca.reachable).toBe(false);
    expect(list.orca.checkedAt).toBe('');
    expect(list.bots).toHaveLength(3);
    expect(list.orphans).toEqual([]);
    expect(existsSync(cacheFile(t.data))).toBe(false);
    await service.stop();
  });

  it('keeps a recently closed item that drops out of a full 100-item list, with its history', async () => {
    const t = setup();
    const base = sampleItems(ALPHA);
    const filler = (n: number) => {
      const at = Date.UTC(2026, 11, 5) + n * 60_000;
      return {
        ...base[2]!,
        uid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        number: 100 + n,
        lastEventId: null,
        createdAt: at,
        updatedAt: at,
        closedAt: at,
      };
    };
    // First read: the done item is the oldest of 100; then 1 newer item pushes it out.
    let round = 0;
    let short = false;
    const lists = () =>
      short
        ? base.slice(0, 2)
        : round === 0
          ? [...base, ...Array.from({ length: 97 }, (_, i) => filler(i))]
          : [
              ...base.slice(0, 2),
              ...Array.from({ length: 98 }, (_, i) => filler(i)),
            ];
    const runner = (args: readonly string[]) =>
      args[1] === 'item' && args[2] === 'list'
        ? Promise.resolve(
            JSON.stringify({
              id: 'x',
              ok: true,
              result: {
                items: args.includes(ALPHA) ? lists() : [],
                counts: {},
              },
            }),
          )
        : t.orca.runner(args);
    const service = new OrcaService({
      dataDir: t.data,
      homeDir: t.home,
      runner,
      watch: false,
      changed: () => {},
      now: () => new Date('2026-12-15T08:00:00.000Z'),
    });
    await service.refresh();
    await service.backfill();
    const read = () => JSON.parse(readFileSync(cacheFile(t.data), 'utf8'));
    expect(read().history[ITEM_DONE]).toBeDefined();
    round = 1;
    await service.refresh();
    const kept = read();
    expect(kept.items[ALPHA].map((i: { uid: string }) => i.uid)).toContain(
      ITEM_DONE,
    );
    expect(kept.history[ITEM_DONE]).toBeDefined();
    // A list under the cap is complete: a missing item is gone.
    short = true;
    await service.refresh();
    expect(
      read().items[ALPHA].map((i: { uid: string }) => i.uid),
    ).not.toContain(ITEM_DONE);
    await service.stop();
  });

  it('backfills history after the last known event, at most 2 calls at once', async () => {
    const t = setup();
    const service = t.make();
    await service.refresh();
    await service.backfill();
    expect(t.orca.maxRunning()).toBeLessThanOrEqual(2);
    const shows = t.orca.calls.filter((c) => c[2] === 'show');
    expect(shows).toHaveLength(3);
    expect(shows.every((c) => !c.includes('--after'))).toBe(true);
    const cache = JSON.parse(readFileSync(cacheFile(t.data), 'utf8'));
    expect(cache.history[ITEM_WAIT].lastEventId).toBe('e12');
    await service.refresh();
    await service.backfill();
    expect(t.orca.calls.filter((c) => c[2] === 'show')).toHaveLength(3);
    await service.stop();
  });

  it('turns Orca calls off without a runner', async () => {
    const t = setup();
    const service = new OrcaService({
      dataDir: t.data,
      homeDir: t.home,
      runner: null,
      watch: false,
      changed: () => {},
    });
    await service.refresh();
    const list = await service.list();
    expect(list.orca.reachable).toBe(false);
    expect(list.orca.error).toMatch(/does not read Orca/);
    await service.stop();
  });

  it('counts live sessions working inside a bot folder', async () => {
    const t = setup();
    const service = new OrcaService({
      dataDir: t.data,
      homeDir: t.home,
      runner: t.orca.runner,
      watch: false,
      changed: () => {},
      sessions: async () =>
        [
          { cwd: path.join(t.dir, 'alpha-folder'), state: 'active' },
          { cwd: path.join(t.dir, 'alpha-folder', 'x'), state: 'waiting' },
          { cwd: path.join(t.dir, 'alpha-folder'), state: 'ended' },
          { cwd: path.join(t.dir, 'alpha-folder-2'), state: 'active' },
        ] as never,
    });
    await service.refresh();
    const list = await service.list();
    expect(list.bots[0]!.liveSessions).toBe(2);
    expect(list.bots[1]!.liveSessions).toBe(0);
    await service.stop();
  });
});

describe('watch', () => {
  it('notices a journal line added', async () => {
    const t = setup();
    const changed = vi.fn();
    const watcher = new BotsWatcher(t.dir, {
      files: new BotFiles(),
      changed,
      native: false,
    });
    await watcher.start();
    expect(await watcher.poll()).toBe(false);
    appendFileSync(
      path.join(t.dir, 'alpha-folder', 'memory', 'journal', '2026-12.md'),
      '- 2026-12-03 | item #6 | done | Later\n',
    );
    expect(await watcher.poll()).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    await watcher.stop();
  });
});

describe('review fixes', () => {
  it('refuses junctions and links, and caps files at 256 KiB', async () => {
    const t = setup();
    const alpha = path.join(t.dir, 'alpha-folder');
    const outside = path.join(t.root, 'outside');
    put(path.join(outside, 'leak.md'), `${CANARY}\n`);
    put(path.join(outside, 'x', 'SKILL.md'), `${CANARY}\n`);
    const linked =
      junction(path.join(alpha, 'memory', 'linked'), outside) &&
      junction(path.join(alpha, 'skills', 'linked'), path.join(outside, 'x'));
    put(path.join(alpha, 'MEMORY.md'), 'a'.repeat(MAX_FILE_BYTES + 5000));
    const service = t.make();
    await service.refresh();
    const detail = (await service.get(ALPHA))!;
    expect(JSON.stringify(detail)).not.toContain(CANARY);
    if (linked) {
      expect(detail.memory.map((m) => m.path)).not.toContain(
        'memory/linked/leak.md',
      );
      expect(detail.skills.map((s) => s.name)).toEqual(['demo']);
    }
    const main = detail.memory.find((m) => m.path === 'MEMORY.md')!;
    expect(main.truncated).toBe(true);
    expect(main.text.length).toBe(MAX_FILE_BYTES);
    await service.stop();
  });

  it('keeps only question text and time in the cache', async () => {
    const t = setup();
    const service = t.make();
    await service.refresh();
    const cache = JSON.parse(readFileSync(cacheFile(t.data), 'utf8'));
    const ask = cache.items[ALPHA].find(
      (i: { uid: string }) => i.uid === ITEM_ASK,
    );
    expect(ask.question).toEqual({
      text: 'Which sample option?',
      at: Date.UTC(2026, 11, 11),
    });
    await service.stop();
  });

  it('shares one 2-call limit across refresh and backfill', async () => {
    const t = setup();
    const service = t.make();
    await Promise.all([
      service.refresh(),
      service.backfill(),
      service.refresh().then(() => service.backfill()),
    ]);
    await service.backfill();
    expect(t.orca.maxRunning()).toBeLessThanOrEqual(2);
    await service.stop();
  });

  it('sends bots:changed only when something changed', async () => {
    const t = setup();
    const service = t.make();
    await service.refresh();
    await service.backfill();
    const count = t.events.length;
    await service.refresh();
    await service.backfill();
    expect(t.events.length).toBe(count);
    t.setDown(true);
    await service.refresh();
    expect(t.events.length).toBe(count + 1);
    await service.refresh();
    expect(t.events.length).toBe(count + 1);
    await service.stop();
  });

  it('reads history pages with --after until a page is empty', async () => {
    const t = setup();
    const pages: Record<string, string[]> = {
      none: ['e1', 'e2'],
      e2: ['e3'],
      e3: [],
    };
    const seen: (string | null)[] = [];
    const runner = async (args: readonly string[]) => {
      if (args[2] !== 'show') return t.orca.runner(args);
      const after = args.includes('--after')
        ? args[args.indexOf('--after') + 1]!
        : null;
      seen.push(after);
      return JSON.stringify({
        ok: true,
        result: {
          item: null,
          events: (pages[after ?? 'none'] ?? []).map((id) => ({
            id,
            kind: 'status',
            at: 1,
          })),
        },
      });
    };
    const service = new OrcaService({
      dataDir: t.data,
      homeDir: t.home,
      runner,
      watch: false,
      changed: () => {},
    });
    await service.refresh();
    await service.backfill();
    const count = (v: string | null) => seen.filter((s) => s === v).length;
    expect([count(null), count('e2'), count('e3'), seen.length]).toEqual([
      3, 3, 3, 9,
    ]);
    await service.stop();
  });

  it('refreshes every 2 minutes while visible and every 10 while hidden', async () => {
    const t = setup();
    const orca = fakeOrca({ delay: 0 });
    const service = new OrcaService({
      dataDir: t.data,
      homeDir: t.home,
      runner: orca.runner,
      watch: false,
      schedule: true,
      changed: () => {},
    });
    const lists = () =>
      orca.calls.filter((c) => c[0] === 'bot' && c[1] === 'list').length;
    const settle = async () => {
      await (service as unknown as { refreshing?: Promise<void> }).refreshing;
    };
    await service.refresh();
    await service.backfill();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      service.setVisible(true);
      // The timer was set before fake timers; set it again under them.
      service.setVisible(false);
      service.setVisible(true);
      await settle();
      const base = lists();
      await vi.advanceTimersByTimeAsync(VISIBLE_REFRESH_MS - 10_000);
      expect(lists()).toBe(base);
      await vi.advanceTimersByTimeAsync(20_000);
      await settle();
      expect(lists()).toBe(base + 1);
      service.setVisible(false);
      await vi.advanceTimersByTimeAsync(HIDDEN_REFRESH_MS - 30_000);
      expect(lists()).toBe(base + 1);
      await vi.advanceTimersByTimeAsync(40_000);
      await settle();
      expect(lists()).toBe(base + 2);
      // Shown again right after a read: throttled, no extra call.
      service.setVisible(true);
      await settle();
      expect(lists()).toBe(base + 2);
    } finally {
      vi.useRealTimers();
      await service.stop();
    }
  });
  it('a stopped watcher reports nothing', async () => {
    const t = setup();
    const changed = vi.fn();
    const watcher = new BotsWatcher(t.dir, {
      files: new BotFiles(),
      changed,
      native: false,
    });
    await watcher.start();
    await watcher.stop();
    appendFileSync(
      path.join(t.dir, 'alpha-folder', 'memory', 'journal', '2026-12.md'),
      '- 2026-12-03 | item #6 | done | Later\n',
    );
    expect(await watcher.poll()).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe('limitRunner', () => {
  it('hands a freed slot to the waiter, so a newcomer never makes a third call', async () => {
    // Try every microtask offset for the newcomer around the moment a slot frees.
    for (let offset = 0; offset < 12; offset++) {
      let running = 0;
      let max = 0;
      const gates: (() => void)[] = [];
      const inner = () =>
        new Promise<string>((resolve) => {
          running++;
          max = Math.max(max, running);
          gates.push(() => {
            running--;
            resolve('');
          });
        });
      const limited = limitRunner(inner, 2);
      const calls = [limited([]), limited([]), limited([])];
      await Promise.resolve();
      gates.shift()!();
      for (let tick = 0; tick < offset; tick++) await Promise.resolve();
      calls.push(limited([]));
      for (let tick = 0; tick < 20; tick++) await Promise.resolve();
      while (gates.length) {
        gates.shift()!();
        for (let tick = 0; tick < 20; tick++) await Promise.resolve();
      }
      await Promise.all(calls);
      expect(max, `offset ${offset}`).toBe(2);
    }
  });
});

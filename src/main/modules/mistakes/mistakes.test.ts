import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { junction, put, tempDir } from '../../lib/safe-io/test-helpers';
import { ALPHA, BETA, makeHome } from '../orca/fixtures.test-support';
import {
  defaultConfig,
  parseConfig,
  serializeConfig,
  validateConfig,
} from '../settings/config';
import { runMistake, runProof, type LogCommandContext } from './command';
import { buildMistakes, weekStart } from './mistakes';
import { looksSecret } from './secrets';
import { MistakeLog } from './service';
import { logPaths } from './store';

const NOW = new Date('2026-12-16T10:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

function setup(withAgentData = true) {
  const root = tempDir();
  const data = path.join(root, 'data');
  const agentData = path.join(root, 'agent-skills');
  const home = path.join(root, 'home');
  mkdirSync(data, { recursive: true });
  if (withAgentData) mkdirSync(agentData, { recursive: true });
  const bots = makeHome(home);
  let now = NOW;
  const context = (
    over: Partial<LogCommandContext> = {},
  ): LogCommandContext => ({
    dataDir: data,
    agentDataDir: withAgentData ? agentData : '',
    cwd: path.join(bots, 'alpha-folder'),
    homeDir: home,
    now: () => now,
    ...over,
  });
  return {
    root,
    data,
    agentData,
    home,
    bots,
    context,
    setNow: (d: Date) => (now = d),
  };
}

const LOG = [
  '--severity',
  'medium',
  '--cause',
  'skipped-verification',
  '--what',
  'Said done without running the tests',
  '--why',
  'Assumed a one-line change could not break anything',
  '--rule',
  'Run the tests before saying done',
];

const withCause = (cause: string) =>
  LOG.map((v) => (v === 'skipped-verification' ? cause : v));

function lines(file: string): Record<string, unknown>[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe('mistake command', () => {
  it('logs from a bot folder with the bot from bot.json and prints an ID', async () => {
    const t = setup();
    const out = await runMistake(
      [...LOG, '--item', '42', '--after-done'],
      t.context(),
    );
    expect(out.stderr).toBe('');
    expect(out.code).toBe(0);
    const id = out.stdout.trim();
    expect(id).toMatch(/^m-[0-9a-f-]{36}$/);
    const file = path.join(t.agentData, 'logs', 'mistakes', '2026-12.jsonl');
    const [record] = lines(file);
    expect(record).toMatchObject({
      v: 1,
      id,
      kind: 'logged',
      bot: { id: ALPHA, name: 'Sample Alpha' },
      agent: 'Claude',
      severity: 'medium',
      cause: 'skipped-verification',
      item: '#42',
      afterDone: true,
      foundBy: 'self',
      ruleRef: '',
    });
    // Only the log folder was written inside the Agent data folder.
    expect(readdirSync(t.agentData)).toEqual(['logs']);
    expect(readdirSync(t.data)).toEqual([]);
  });

  it('treats the same bot, item and cause within 10 minutes as a duplicate', async () => {
    const t = setup();
    const first = (
      await runMistake([...LOG, '--item', '7'], t.context())
    ).stdout.trim();
    t.setNow(minutes(9));
    const again = await runMistake([...LOG, '--item', '#7'], t.context());
    expect(again.stdout).toContain(first);
    expect(again.stdout).toContain('already logged');
    t.setNow(minutes(21));
    const later = await runMistake([...LOG, '--item', '7'], t.context());
    expect(later.stdout.trim()).not.toBe(first);
    const other = await runMistake([...LOG, '--item', '8'], t.context());
    expect(other.stdout).not.toContain('already');
  });

  it('takes --bot by name or ID from the Orca cache', async () => {
    const t = setup();
    put(
      path.join(t.data, 'orca', 'cache.json'),
      JSON.stringify({
        v: 1,
        checkedAt: NOW.toISOString(),
        bots: [
          { id: BETA, name: 'Sample Beta', agent: 'codex', paused: false },
        ],
        items: {},
        chats: {},
        history: {},
      }),
    );
    const cwd = t.root;
    await runMistake([...LOG, '--bot', 'sample beta'], t.context({ cwd }));
    await runMistake(
      [...withCause('regression'), '--bot', 'Unknown Worker'],
      t.context({ cwd }),
    );
    await runMistake(
      [...withCause('other'), '--bot', ALPHA],
      t.context({ cwd }),
    );
    const records = lines(
      path.join(t.agentData, 'logs', 'mistakes', '2026-12.jsonl'),
    );
    expect(records[0]).toMatchObject({
      bot: { id: BETA, name: 'Sample Beta' },
      agent: 'Codex',
    });
    expect(records[1]).toMatchObject({
      bot: { id: '', name: 'Unknown Worker' },
      agent: '',
    });
    expect(records[2]).toMatchObject({ bot: { id: ALPHA, name: '' } });
    expect(records).toHaveLength(3);
  });

  it('refuses secrets, bad values and oversized input without writing', async () => {
    const t = setup();
    const secrets = [
      'the key sk-ant-api03-abcdefghijklmnopqrstuv',
      'token=hunter2hunter2',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'AKIA' + 'ABCDEFGHIJKLMNOP',
      'Bearer abcdefghijklmnopqrstuvwxyz',
      'eyJhbGciOiJIUzI1NiJ9.' +
        'eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N',
      '-----BEGIN RSA PRIVATE KEY-----',
      'postgres://admin:pa55word@db.example.test/x',
      'Xk9fQ2pL7vR3mN8sT1wY4zB6cD0eF5gH2jK',
    ];
    for (const secret of secrets) {
      const out = await runMistake(
        [...LOG.slice(0, 4), `--what=${secret}`, ...LOG.slice(6)],
        t.context(),
      );
      expect(out.code, secret).toBe(1);
      expect(out.stderr).toMatch(/password, key or token/);
    }
    const bad: string[][] = [
      ['--severity', 'critical', ...LOG.slice(2)],
      [...LOG.slice(0, 2), '--cause', 'bad-luck', ...LOG.slice(4)],
      [...LOG.slice(0, 4), '--what', 'x'.repeat(1001), ...LOG.slice(6)],
      [...LOG, '--item', '../1'],
      [...LOG, '--rule-ref', '../../secret.md'],
      [...LOG, '--found-by', 'nobody'],
      [...LOG, '--exec', 'calc'],
      [...LOG, '--after-done=yes'],
      [...LOG, '--what', 'twice'],
      [...LOG.slice(0, 8)],
      [...LOG, '--note', 'x'.repeat(17_000)],
    ];
    for (const args of bad) {
      const out = await runMistake(args, t.context());
      expect(out.code, args.join(' ')).toBe(1);
      expect(out.stdout).toBe('');
    }
    expect(existsSync(path.join(t.agentData, 'logs'))).toBe(false);
  });

  it('lets ordinary text, paths, UUIDs and hashes through the secret check', () => {
    for (const ok of [
      'Ran npm test in C:/work/project/src/main/modules/mistakes before closing',
      `Bot ${ALPHA} closed item #42`,
      'Commit f35693f0123456789abcdef0123456789abcdef0 broke the build',
      'The password field was left empty in the form',
      'https://example.test/report?page=2',
    ])
      expect(looksSecret(ok), ok).toBe(false);
  });

  it('writes to the data folder when no Agent data folder is set, and never creates a missing one', async () => {
    const fallback = setup(false);
    expect((await runMistake(LOG, fallback.context())).code).toBe(0);
    expect(readdirSync(path.join(fallback.data, 'mistakes'))).toEqual([
      '2026-12.jsonl',
    ]);
    const missing = setup(false);
    const out = await runMistake(
      LOG,
      missing.context({ agentDataDir: missing.agentData }),
    );
    expect(out.code).toBe(1);
    expect(out.stderr).toContain('does not exist');
    expect(existsSync(missing.agentData)).toBe(false);
  });

  it('refuses prefixed .env-style secrets and keeps ordinary key words', () => {
    for (const secret of [
      'DB_PASSWORD=Xyz12345q',
      'OPENAI_API_KEY=' + 'abc123def456',
      'CHAT_APP_SECRET=' + 'AbCdEf123456',
      'GITHUB_TOKEN=ghx12345678',
      'app_secret: AbCdEfGhIjKl',
      'STRIPE_KEY=rk_live_abcdef',
      'set password = hunter22',
      '{"apiKey": "' + 'abcd1234efgh5678"}',
      "{'client_secret': '" + "AbCdEf123456'}",
    ])
      expect(looksSecret(secret), secret).toBe(true);
    for (const ok of [
      'The key: remember to run the tests',
      'Rotated the API_KEY in the vault, value not shown',
      'monkey=banana is not a key',
      'tokenizer: words split badly',
      'The secret: nobody checked the output',
      'The "apiKey": field was empty in the sample',
    ])
      expect(looksSecret(ok), ok).toBe(false);
  });

  it("lets an agent withdraw only its own bot's mistakes", async () => {
    const t = setup();
    const id = (await runMistake(LOG, t.context())).stdout.trim();
    const other = await runMistake(
      ['--withdraw', id, '--bot', 'Someone Else'],
      t.context({ cwd: t.root }),
    );
    expect(other.code).toBe(1);
    expect(other.stderr).toContain('Only the bot that logged');
    const nobody = await runMistake(
      ['--withdraw', id],
      t.context({ cwd: t.root }),
    );
    expect(nobody.code).toBe(1);
    // Inside a bot folder, --bot may not name another bot.
    const spoof = await runMistake(
      ['--withdraw', id, '--bot', 'Sample Beta'],
      t.context(),
    );
    expect(spoof.code).toBe(1);
    expect(spoof.stderr).toContain('another bot');
    const own = await runMistake(['--withdraw', id], t.context());
    expect(own.code).toBe(0);
    const records = lines(
      path.join(t.agentData, 'logs', 'mistakes', '2026-12.jsonl'),
    );
    expect(records[1]).toMatchObject({ kind: 'withdrawn', by: { id: ALPHA } });
    const second = (
      await runMistake([...LOG, '--item', '2'], t.context())
    ).stdout.trim();
    const service = new MistakeLog({
      dataDir: t.data,
      agentDataDir: () => t.agentData,
      now: () => NOW,
    });
    await service.withdraw({ id: second });
    expect(
      lines(path.join(t.agentData, 'logs', 'mistakes', '2026-12.jsonl')).at(-1),
    ).toMatchObject({ byOwner: true });
  });

  it('refuses dots-only rule references', async () => {
    const t = setup();
    for (const ref of [
      'skill:..',
      'skill:.',
      'skill:...',
      'rules/..md',
      'rules/.md',
    ])
      expect(
        (await runMistake([...LOG, '--rule-ref', ref], t.context())).code,
        ref,
      ).toBe(1);
    expect(
      (await runMistake([...LOG, '--rule-ref', 'skill:task-plan'], t.context()))
        .code,
    ).toBe(0);
  });

  it('creates nothing through a linked logs folder', async () => {
    const t = setup();
    const outside = path.join(t.root, 'outside');
    mkdirSync(outside);
    if (!junction(path.join(t.agentData, 'logs'), outside)) return;
    const out = await runMistake(LOG, t.context());
    expect(out.code).toBe(1);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('refuses a log folder that is a link', async () => {
    const t = setup();
    const outside = path.join(t.root, 'outside');
    mkdirSync(outside);
    mkdirSync(path.join(t.agentData, 'logs'));
    if (!junction(path.join(t.agentData, 'logs', 'mistakes'), outside)) return;
    const out = await runMistake(LOG, t.context());
    expect(out.code).toBe(1);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('shows, lists causes and withdraws with a new record', async () => {
    const t = setup();
    const id = (
      await runMistake([...LOG, '--item', '3'], t.context())
    ).stdout.trim();
    const causes = await runMistake(['--causes'], t.context());
    expect(causes.stdout.trim().split('\n')).toHaveLength(11);
    expect(causes.stdout).toContain('environment: ');
    const shown = await runMistake(['--show', '--days', '7'], t.context());
    expect(shown.stdout).toContain(id);
    expect(shown.stdout).toContain('Rule: Run the tests before saying done');
    expect(
      (await runMistake(['--show', '--bot', 'Sample Beta'], t.context()))
        .stdout,
    ).toContain('No mistakes');
    expect(
      (await runMistake(['--show', '--days', '0'], t.context())).code,
    ).toBe(1);
    expect(
      (await runMistake(['--show', '--cause', 'other'], t.context())).code,
    ).toBe(1);
    const withdrawn = await runMistake(
      ['--withdraw', id, '--note', 'Owner changed their mind'],
      t.context(),
    );
    expect(withdrawn.stdout).toBe(`withdrawn ${id}\n`);
    expect((await runMistake(['--withdraw', id], t.context())).code).toBe(1);
    expect(
      (
        await runMistake(
          ['--withdraw', 'm-aaaaaaaa-1111-4111-8111-999999999999'],
          t.context(),
        )
      ).code,
    ).toBe(1);
    expect((await runMistake(['--show'], t.context())).stdout).toContain(
      'No mistakes',
    );
    const records = lines(
      path.join(t.agentData, 'logs', 'mistakes', '2026-12.jsonl'),
    );
    expect(records.map((r) => r.kind)).toEqual(['logged', 'withdrawn']);
    expect(records[0]!.id).toBe(id);
    expect(records[1]).toMatchObject({
      ref: id,
      note: 'Owner changed their mind',
    });
  });
});

describe('recurring mistakes and groups', () => {
  it('flags three of a cause in 30 days, a bot and cause twice in 14 days, and an existing rule', async () => {
    const t = setup();
    put(path.join(t.agentData, 'rules', 'verify.md'), '# Verify\n');
    const at = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
    const log = async (days: number, extra: string[], bot?: string) => {
      t.setNow(at(days));
      const out = await runMistake(
        [...LOG, ...extra, ...(bot ? ['--bot', bot] : [])],
        {
          ...t.context(),
          cwd: t.root,
        },
      );
      expect(out.stderr).toBe('');
      return out.stdout.trim();
    };
    const a = await log(25, ['--item', '1'], 'Worker A');
    const b = await log(20, ['--item', '2'], 'Worker B');
    const c = await log(1, ['--item', '3'], 'Worker C');
    const old = await log(40, ['--item', '4'], 'Worker D');
    const regression = async (
      days: number,
      item: string,
      bot: string,
      ruleRef = '',
    ) => {
      t.setNow(at(days));
      return (
        await runMistake(
          [
            ...withCause('regression'),
            '--item',
            item,
            '--bot',
            bot,
            ...(ruleRef ? ['--rule-ref', ruleRef] : []),
          ],
          { ...t.context(), cwd: t.root },
        )
      ).stdout.trim();
    };
    const r1 = await regression(10, '5', 'Worker A');
    const r2 = await regression(2, '6', 'Worker A');
    const r3 = await regression(3, '7', 'Worker B', 'rules/verify.md');
    const r4 = await regression(2, '8', 'Worker C', 'rules/missing.md');
    const env = await (async () => {
      t.setNow(at(1));
      return (
        await runMistake([...withCause('environment'), '--bot', 'Worker A'], {
          ...t.context(),
          cwd: t.root,
        })
      ).stdout.trim();
    })();
    t.setNow(NOW);
    const service = new MistakeLog({
      dataDir: t.data,
      agentDataDir: () => t.agentData,
      now: () => NOW,
    });
    const list = await service.list();
    const by = (id: string) => list.mistakes.find((m) => m.id === id)!;
    for (const id of [a, b, c]) expect(by(id).recurring).toEqual(['cause-30d']);
    expect(by(old).recurring).toEqual([]);
    expect(by(r1).recurring).toEqual(['cause-30d', 'bot-cause-14d']);
    expect(by(r2).recurring).toEqual(['cause-30d', 'bot-cause-14d']);
    expect(by(r3).recurring).toEqual(['cause-30d', 'rule-exists']);
    expect(by(r4).recurring).toEqual(['cause-30d']);
    expect(by(env).recurring).toEqual([]);
    const group = list.groups.find((g) => g.cause === 'skipped-verification')!;
    expect(group).toMatchObject({ last30Days: 3, recurring: true });
    expect(list.groups.find((g) => g.cause === 'environment')).toMatchObject({
      recurring: false,
      last30Days: 1,
    });
    expect(list.folder).toBe(t.agentData);
    expect(list.agentDataFolder).toBe(true);
  });

  it('counts this week and last week from Monday, and folds triage into the view', async () => {
    const t = setup();
    const service = new MistakeLog({
      dataDir: t.data,
      agentDataDir: () => t.agentData,
      now: () => NOW,
    });
    expect(weekStart(NOW).getDay()).toBe(1);
    const lastWeek = new Date(
      weekStart(NOW).getTime() - 2 * 86_400_000 + 12 * 3_600_000,
    );
    t.setNow(lastWeek);
    await runMistake([...LOG, '--item', '1'], t.context());
    t.setNow(NOW);
    const { id } = await service.log({
      severity: 'low',
      cause: 'skipped-verification',
      what: 'Logged by hand',
      why: '',
      rule: '',
      item: '9',
    });
    let list = await service.list();
    expect(list.groups[0]).toMatchObject({ thisWeek: 1, lastWeek: 1 });
    expect(list.mistakes[0]).toMatchObject({
      id,
      foundBy: 'owner',
      item: '#9',
      bot: { id: '', name: '' },
    });
    await service.triage({
      id,
      cause: 'misread-request',
      severity: 'high',
      note: 'Re-labelled',
    });
    list = await service.list();
    expect(list.mistakes[0]).toMatchObject({
      cause: 'misread-request',
      loggedCause: 'skipped-verification',
      severity: 'high',
      triaged: true,
      notes: [{ kind: 'triaged', text: 'Re-labelled' }],
    });
    await expect(service.triage({ id })).rejects.toThrow(/Choose a cause/);
    await expect(
      service.log({
        severity: 'low',
        cause: 'other',
        what: 'sk-proj-abcdefghijklmnopqrstuvwx',
        why: '',
        rule: '',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await service.withdraw({ id });
    list = await service.list();
    expect(list.mistakes[0]).toMatchObject({ withdrawn: true });
    expect(
      list.groups.find((g) => g.cause === 'misread-request'),
    ).toMatchObject({ thisWeek: 0 });
  });

  it('skips invalid and cut lines and ignores corrections for unknown mistakes', async () => {
    const records = [
      {
        v: 1 as const,
        id: 'm-aaaaaaaa-1111-4111-8111-111111111111',
        at: NOW.toISOString(),
        kind: 'withdrawn' as const,
        ref: 'm-aaaaaaaa-1111-4111-8111-222222222222',
      },
    ];
    expect((await buildMistakes(records, NOW)).mistakes).toEqual([]);
    const t = setup();
    await runMistake(LOG, t.context());
    const file = path.join(t.agentData, 'logs', 'mistakes', '2026-12.jsonl');
    put(file, readFileSync(file, 'utf8') + '{"v":1,"kind":"logged"}\n{"cut":');
    t.setNow(minutes(30));
    expect((await runMistake(LOG, t.context())).code).toBe(0);
    const list = await new MistakeLog({
      dataDir: t.data,
      agentDataDir: () => t.agentData,
      now: () => NOW,
    }).list();
    expect(list.mistakes).toHaveLength(2);
  });

  it('tells the window when a new record arrives', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const t = setup();
      const changed = vi.fn();
      const service = new MistakeLog({
        dataDir: t.data,
        agentDataDir: () => t.agentData,
        changed,
        pollMs: 500,
      });
      service.start();
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
      await new Promise((r) => setTimeout(r, 50));
      await runMistake(LOG, t.context());
      await vi.advanceTimersByTimeAsync(500);
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      service.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('proof command', () => {
  it('records a proof with only the reference and shows proofs of an item', async () => {
    const t = setup();
    const out = await runProof(
      [
        '--item',
        '42',
        '--kind',
        'test',
        '--ref',
        'C:/work/test-output.txt',
        '--note',
        'All 12 tests pass',
      ],
      t.context(),
    );
    expect(out.stderr).toBe('');
    const id = out.stdout.trim();
    expect(id).toMatch(/^p-[0-9a-f-]{36}$/);
    const [record] = lines(
      path.join(t.agentData, 'logs', 'proofs', '2026-12.jsonl'),
    );
    expect(record).toMatchObject({
      id,
      item: '#42',
      kind: 'test',
      ref: 'C:/work/test-output.txt',
      bot: { id: ALPHA },
    });
    const shown = await runProof(['--show', '--item', '#42'], t.context());
    expect(shown.stdout).toContain(id);
    expect(shown.stdout).toContain('All 12 tests pass');
    expect(
      (await runProof(['--show', '--item', '43'], t.context())).stdout,
    ).toContain('No proof');
    for (const bad of [
      ['--kind', 'test', '--ref', 'x'],
      ['--item', '1', '--kind', 'video', '--ref', 'x'],
      ['--item', '1', '--kind', 'test'],
      [
        '--item',
        '1',
        '--kind',
        'live-url',
        '--ref',
        'https://user:pa55word@example.test/',
      ],
      ['--show', '--item', '1', '--kind', 'test'],
    ])
      expect((await runProof(bad, t.context())).code, bad.join(' ')).toBe(1);
    const list = await new MistakeLog({
      dataDir: t.data,
      agentDataDir: () => t.agentData,
    }).list();
    expect(list.proofs).toMatchObject([
      { id, item: '#42', note: 'All 12 tests pass' },
    ]);
  });
});

describe('Agent data folder setting', () => {
  it('is kept, written only when set, and must be a local absolute path', () => {
    const config = defaultConfig();
    expect(serializeConfig(config)).not.toContain('agentDataDir');
    config.agentDataDir = 'C:\\Work\\agent-skills';
    const text = serializeConfig(config);
    expect(parseConfig(text).agentDataDir).toBe('C:\\Work\\agent-skills');
    expect(validateConfig(config)).toBe('');
    for (const bad of ['relative\\folder', '\\\\server\\share\\x'])
      expect(validateConfig({ ...config, agentDataDir: bad })).toMatch(
        /Agent data folder/,
      );
    expect(logPaths('D:\\data', '')).toMatchObject({
      root: 'D:\\data',
      createRoot: true,
      mistakes: path.join('D:\\data', 'mistakes'),
    });
    expect(logPaths('D:\\data', 'C:\\Work\\agent-skills')).toMatchObject({
      root: path.resolve('C:\\Work\\agent-skills'),
      createRoot: false,
      proofs: path.join(
        path.resolve('C:\\Work\\agent-skills'),
        'logs',
        'proofs',
      ),
    });
  });
});

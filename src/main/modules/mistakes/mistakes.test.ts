import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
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
import { contentProblem } from '../backup/rules';
import {
  buildMistakes,
  readMistakeRecords,
  refuseSecrets,
  weekStart,
} from './mistakes';
import { looksLikeSecret, looksSecret } from './secrets';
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

  it('reports damaged and invalid log lines instead of dropping them silently', async () => {
    const t = setup();
    expect((await runMistake(LOG, t.context())).code).toBe(0);
    const paths = logPaths(t.data, t.agentData);
    const file = path.join(paths.mistakes, '2026-12.jsonl');
    appendFileSync(file, '{"cut":\n\n{"v":1,"kind":"withdrawn"}\n');
    const read = await readMistakeRecords(paths);
    expect(read.records).toHaveLength(1);
    expect(read.problems).toEqual([
      '2 lines in 2026-12.jsonl could not be read and were left out.',
    ]);
  });

  it('keeps two different mistakes of the same bot and cause apart', async () => {
    const t = setup();
    const first = (await runMistake(LOG, t.context())).stdout.trim();
    t.setNow(minutes(3));
    const what = LOG.indexOf('--what') + 1;
    const different = [...LOG];
    different[what] = 'Closed the item before the review finished';
    const second = await runMistake(different, t.context());
    expect(second.code).toBe(0);
    expect(second.stdout).not.toContain('already');
    expect(second.stdout.trim()).not.toBe(first);
    const why = LOG.indexOf('--why') + 1;
    const otherWhy = [...LOG];
    otherWhy[why] = 'Trusted a stale test run';
    const third = await runMistake(otherWhy, t.context());
    expect(third.stdout).not.toContain('already');
    // The same text again, only spaced differently, is still one mistake.
    const repeat = [...LOG];
    repeat[what] = '  said done without  running the tests. ';
    expect((await runMistake(repeat, t.context())).stdout).toContain(first);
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
    // A label with a harmless value is refused like the backup skips it, and
    // the refusal says how to reword it.
    const label = await runMistake(
      [
        ...LOG.slice(0, 4),
        '--what=Checked the log, secret: none',
        ...LOG.slice(6),
      ],
      t.context(),
    );
    expect(label.code).toBe(1);
    expect(label.stderr).toContain("(even 'secret: none')");
    expect(label.stderr).toContain("such as 'no secret was involved'");
    // The suggested wording passes.
    expect(looksLikeSecret('Checked the log; no secret was involved')).toBe(
      false,
    );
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
      'Commit 0a1b2c30123456789abcdef0123456789abcdef0 broke the build',
      'The password field was left empty in the form',
      'https://example.test/report?page=2',
    ])
      expect(looksSecret(ok), ok).toBe(false);
  });

  it('lets file names and identifiers built from words through, but not random tokens', () => {
    // Synthetic lines with the shapes of bot memory notes the backup skipped.
    for (const ok of [
      'Saved to C:\\Reports\\Daily_SampleReport_17-12-2026_en_team_all.xlsx today',
      'Read the export.DATA_daily_sum_20261217_v1234_0930, then the totals',
      'See run.sample_usage_export_resource_a2_128GB4_4X4CPU_2V4L40`',
      'Moved to drafts/SAMPLE_REVIEWC_draft2_notes_for_week.md for review',
      'Opened sample-report-2026-12-17-region-north-v2-final.csv',
      'Test name refusesSecretsWhenWriting_whenTheBackupSkips_v2',
    ])
      expect(looksLikeSecret(ok), ok).toBe(false);
    // Random tokens still match, with or without '_' and '-' in them.
    for (const secret of [
      'key 9fK2xQ7mZ4pL8vR1tY6wB3nDsH5jC0aE',
      'value aZ3_kQ9mX2pL7vR1tY6wB3nD-sH5jC0aEf8G',
      'prod_api_key_9fK2xQ7mZ4pL8vR1tY6wB3nD here',
      'whsec_Q2x9LmZ4pK8vR1tY6wB3nDsH5jC0aEf7',
      'hex 3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c3e',
      'mixed a1B2c3D4-e5F6g7H8-i9J0k1L2-m3N4o5P6 here',
      'base64 dGhpc0lzQVNhbXBsZVRva2VuMTIzNDU2Nzg5MA==',
    ])
      expect(looksSecret(secret), secret).toBe(true);
    // Each provider family is still refused through its own pattern.
    for (const secret of [
      'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8',
      'github_pat_' +
        '11ABCDEFG0abcdefghij_KLMNOPqrstuvWXYZ0123456789abcdefghij',
      'AKIA' + 'Q7XZ4M2PLK9V3N8R',
      'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      'eyJhbGciOiJIUzI1NiJ9.' +
        'eyJzdWIiOiIxMjM0NTY3ODkwIn0.' +
        'SflKxwRJSMeKKF2QT4fwpM',
      'sb_secret_' + 'Q7xZ4m2PLk9V3n8RtY6wB3nD',
      'sbp_' + '0123456789abcdef0123456789abcdef01234567',
      'sk_live_' + '51H8xQ7mZ4pL8vR1tY6wB3nDsH5jC0aEf',
      'rk_live_' + '51H8xQ7mZ4pL8vR1tY6wB3nDsH5jC0aEf',
      'sk-ant-' + 'api03-Q7xZ4m2PLk9V3n8RtY6wB3nD',
      'AIza' + 'SyQ7xZ4m2PLk9V3n8RtY6wB3nDsH5jC0aE',
      'xoxb-' + '1234567890-0987654321-AbCdEfGhIjKl',
    ])
      expect(looksLikeSecret(secret), secret).toBe(true);
  });

  it('saves web addresses and files from an Orca chat folder, but no key', async () => {
    const id = '0f1e2d3c4b5a69788796a5b4c3d2e1f0';
    const chat = `C:\\Users\\Sample\\AppData\\Roaming\\orca\\chat-scratch\\${id}`;
    const t = setup();
    const proof = (ref: string, note = 'It opens') =>
      runProof(
        ['--item', '42', '--kind', 'other', '--ref', ref, '--note', note],
        { ...t.context(), cwd: chat },
      );
    for (const ref of [
      'https://github.com/sample1234/Sample-notes-webapp',
      'https://github.com/sample1234?tab=repositories',
      'https://sample-notes-webapp-git-main-sample1234.vercel.app',
      `${chat}\\out\\report.md`,
      `${chat.replaceAll('\\', '/')}/out/report.md`,
    ])
      expect((await proof(ref)).stderr, ref).toBe('');
    expect((await runMistake(LOG, { ...t.context(), cwd: chat })).code).toBe(0);
    // The backup must still take the logs that hold these names.
    for (const log of ['proofs', 'mistakes'])
      expect(
        contentProblem(
          readFileSync(path.join(t.agentData, 'logs', log, '2026-12.jsonl')),
        ),
      ).toBe('');

    const key = ['9fK2xQ7mZ4pL8vR1', 'tY6wB3nDsH5jC0aE'].join('');
    for (const ref of [
      id,
      `https://example.test/hook/${id}`,
      `https://example.test/?key=${id}`,
      `C:/Sample/${id}/file.md`,
      `C:/orca/chat-scratch/${key}/file.md`,
      `C:/orca/chat-scratch/${id}${id.slice(0, 4)}`,
      `C:/orca/my-chat-scratch/${id}/file.md`,
      `${chat}\\${key}`,
      `https://example.test/${key}`,
      'https://sample:Hidden2024@example.test/',
      'https://example.test/?access_token=Sample2024abc',
      `https://sample-app-${key}.vercel.app`,
    ])
      expect((await proof(ref)).code, ref).toBe(1);
    expect((await proof('https://example.test/', `Used ${key}`)).code).toBe(1);
  });

  it('saves from any folder and for any existing file, and names a refused field', async () => {
    const t = setup();
    // Long random folder names, as tools give them; not only Orca's.
    const odd = 'Xk9fQ2pL7vR3mN8sT1wY4zB6cD0eF5gH2jK';
    const folder = path.join(t.root, odd, '0f1e2d3c4b5a69788796a5b4c3d2e1f0');
    mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'shot.png');
    writeFileSync(file, 'x');
    const context = { ...t.context(), cwd: folder };
    const proof = (ref: string, note = 'It opens') =>
      runProof(
        ['--item', '42', '--kind', 'other', '--ref', ref, '--note', note],
        context,
      );
    expect((await runMistake(LOG, context)).stderr).toBe('');
    for (const ref of [
      file,
      file.replaceAll('\\', '/'),
      `${file}:157`,
      folder,
      'https://github.com/sample1234/Sample-notes-webapp',
    ])
      expect((await proof(ref)).stderr, ref).toBe('');
    for (const log of ['proofs', 'mistakes'])
      expect(
        contentProblem(
          readFileSync(path.join(t.agentData, 'logs', log, '2026-12.jsonl')),
        ),
      ).toBe('');

    // The texts keep the rule, also when they imitate the folder field.
    const refused = async (args: string[], field: string) => {
      const out = await runMistake(args, context);
      expect(out.code, args.join(' ')).toBe(1);
      expect(out.stderr).toContain(`Nothing was saved: "${field}" looks like`);
    };
    const withValue = (option: string, value: string) =>
      LOG.map((v, i) => (LOG[i - 1] === option ? value : v));
    await refused(withValue('--what', `It printed ${odd}`), 'what');
    await refused(withValue('--why', `"cwd":"C:/${odd}"`), 'why');
    await refused(withValue('--rule', `Never print ${odd}`), 'rule');
    // Only seen in the saved line, not in the field alone.
    await refused(withValue('--why', 'Asked for the password:'), 'why');
    expect((await proof(file, `Used ${odd}`)).stderr).toContain('"note"');
    // A path that does not exist, a bare key and a key pattern in a real path.
    expect((await proof(`C:/missing/${odd}/a.md`)).stderr).toContain('"ref"');
    expect((await proof(odd)).stderr).toContain('"ref"');
    const named = path.join(folder, 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4');
    writeFileSync(named, 'x');
    expect((await proof(named)).stderr).toContain('"ref"');
    expect(looksLikeSecret(JSON.stringify({ ref: odd, cwd: 'C:\\work' }))).toBe(
      true,
    );
  });

  it('refuses at write time everything the backup would skip as a possible secret', async () => {
    const refused = (text: string) => {
      try {
        refuseSecrets({ what: text });
        return false;
      } catch {
        return true;
      }
    };
    const secrets = [
      'm\u1EADt kh\u1EA9u: Sample@2024',
      'mk: Sample@2024',
      'password=correcthorsebattery',
      'password - Sampleshop',
      'Authorization: Basic c2FtcGxlOnNhbXBsZQ==',
      'Key id ASIA' + 'SAMPLE0123456789',
      'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    ];
    const ordinary = [
      'Ran the tests in src/main/modules/suggestions/service.ts first',
      'Read C:/Users/Sample/AppData/Local/2026 before the run',
      'Commit 0a1b2c30123456789abcdef0123456789abcdef0 broke the build',
      'The password field was left empty in the form',
      'Said done without running the tests',
    ];
    for (const text of [...secrets, ...ordinary])
      expect(refused(text), text).toBe(
        contentProblem(Buffer.from(text)) === 'possible secret',
      );
    for (const text of secrets) expect(refused(text), text).toBe(true);
    for (const text of ordinary) expect(refused(text), text).toBe(false);

    const t = setup();
    const out = await runMistake(
      [...LOG.slice(0, -1), 'Never write m\u1EADt kh\u1EA9u: Sample@2024'],
      t.context(),
    );
    expect(out.code).toBe(1);
    expect(out.stderr).toContain('looks like it holds a password');
  });

  it('refuses a text that the backup would flag only in its JSON line', async () => {
    const t = setup();
    const file = path.join(t.agentData, 'logs', 'mistakes', '2026-12.jsonl');
    // Each field alone passes; the escaped newline, or the quote and comma
    // that follow the field in the line, complete the backup's match.
    for (const why of [
      'Asked the owner for the password:',
      'The note said mk:',
      'It printed password:\nSampleshop',
    ]) {
      expect(() => refuseSecrets({ why }), why).not.toThrow();
      const out = await runMistake(
        [...LOG.slice(0, 7), why, ...LOG.slice(8)],
        t.context(),
      );
      expect(out.code, why).toBe(1);
      expect(out.stderr).toContain('looks like it holds a password');
    }
    expect(existsSync(file)).toBe(false);
    const proof = await runProof(
      [
        '--item',
        '42',
        '--kind',
        'other',
        '--ref',
        'x',
        '--note',
        'No password:',
      ],
      t.context(),
    );
    expect(proof.code).toBe(1);

    // What is written is never a file the backup skips.
    expect((await runMistake(LOG, t.context())).code).toBe(0);
    expect(contentProblem(readFileSync(file))).toBe('');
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
    expect(other.stderr).toContain('only be withdrawn from the folder');
    // Outside a bot folder even the right --bot is refused: it cannot be checked.
    const named = await runMistake(
      ['--withdraw', id, '--bot', 'Sample Alpha'],
      t.context({ cwd: t.root }),
    );
    expect(named.code).toBe(1);
    expect(named.stderr).toContain('ask the owner');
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

  it('shows the newest mistakes first and says how many are left out', async () => {
    const t = setup();
    const log = async (what: string, minute: number) =>
      runMistake(
        LOG.map((v, i) => (LOG[i - 1] === '--what' ? what : v)),
        {
          ...t.context(),
          now: () => new Date(Date.UTC(2026, 11, 10, 9, minute)),
        },
      );
    for (let i = 0; i < 32; i++)
      expect((await log(`Sample fault ${i}.`, i)).code).toBe(0);
    const show = async (...args: string[]) =>
      runMistake(['--show', ...args], {
        ...t.context(),
        now: () => new Date(Date.UTC(2026, 11, 10, 12)),
      });
    const short = (await show()).stdout;
    expect(short.split('\n')[0]).toBe(
      '32 mistakes in the last 30 days; the newest 30 are shown, add --limit 32 for all:',
    );
    expect(short).toContain('Sample fault 31.');
    expect(short).not.toContain('Sample fault 1.');
    expect(short.indexOf('fault 31.')).toBeLessThan(short.indexOf('fault 30.'));
    const all = (await show('--limit', '32')).stdout;
    expect(all.split('\n')[0]).toBe('32 mistakes in the last 30 days:');
    expect(all).toContain('Sample fault 0.');
    expect((await show('--limit', '0')).code).toBe(1);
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

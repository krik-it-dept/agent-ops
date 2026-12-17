// Backup: every test builds its own repository, bare remote and bot
// folders in a temp folder and answers `gh` with a fake. Nothing here reads
// real bot folders, the real private repo or GitHub.

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitRunner } from '../plans/git';
import { backupGit, githubSlug, parseStatus, type GhRunner } from './git';
import {
  contentProblem,
  decodeText,
  excludedName,
  MIRROR_PATH,
  pathProblem,
} from './rules';
import { BackupService, DAY_MS, RETRY_MS } from './service';

// A fake key with the shape of a real one; never a real secret.
const CANARY = 'sk-ant-api03-CANARYcanary0123456789abcdefGHIJ';

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
})();

// These integration cases launch many real Git processes, including local pushes.
const gitTestTimeout = 60_000;
const temps: string[] = [];
const backups: BackupService[] = [];
afterEach(async () => {
  // Vitest can enter teardown before a timed-out test's backup has finished.
  await Promise.all(backups.splice(0).map((backup) => backup.stop()));
  for (const dir of temps.splice(0))
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}, gitTestTimeout);

function trackedBackup(
  options: ConstructorParameters<typeof BackupService>[0],
) {
  const backup = new BackupService(options);
  backups.push(backup);
  return backup;
}

function put(file: string, text: string | Buffer) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function git(dir: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-C',
      dir,
      '-c',
      'core.autocrlf=false',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { windowsHide: true, encoding: 'utf8' },
  );
}

interface World {
  top: string;
  skills: string;
  bots: string;
  data: string;
  remote: string;
  head(): string;
  remoteHead(): string;
}

/**
 * The private repo: app/ and agent-skills/ under one root with a bare
 * remote, plus a home folder with two bots and every file the backup must
 * leave alone.
 */
function world(): World {
  const base = realpathSync.native(
    mkdtempSync(path.join(os.tmpdir(), 'agent-ops-backup-')),
  );
  temps.push(base);
  const top = path.join(base, 'repo');
  const skills = path.join(top, 'agent-skills');
  const bots = path.join(base, 'home', '.orca', 'bots');
  const data = path.join(base, 'data');
  const remote = path.join(base, 'remote.git');
  put(path.join(top, 'app', 'README.md'), '# app\n');
  put(path.join(skills, 'README.md'), '# agent-skills\n');
  put(path.join(skills, 'rules', 'review.md'), '# Review\n');
  git(base, 'init', '-q', '--bare', remote);
  git(top, 'init', '-q');
  git(top, 'config', 'user.name', 'Backup Test');
  git(top, 'config', 'user.email', 'backup@example.invalid');
  git(top, 'add', '.');
  git(top, 'commit', '-q', '-m', 'Start');
  git(top, 'remote', 'add', 'origin', remote);
  git(top, 'push', '-q', '-u', 'origin', 'HEAD');

  const alpha = path.join(bots, 'alpha');
  put(path.join(alpha, 'SOUL.md'), '# Alpha\nCareful and kind.\n');
  put(path.join(alpha, 'MEMORY.md'), '- Owner likes short reports.\n');
  put(path.join(alpha, 'memory', 'notes.md'), 'Notes about item #12.\n');
  put(path.join(alpha, 'memory', 'sub', 'deep.md'), 'Deep note.\n');
  put(path.join(alpha, 'memory', 'creds.md'), `api key: ${CANARY}\n`);
  put(path.join(alpha, 'memory', '.env.md'), 'not a secret, but excluded\n');
  put(path.join(alpha, 'memory', 'transcript-1.md'), 'excluded\n');
  put(path.join(alpha, 'memory', 'tools', 'tool.md'), 'excluded folder\n');
  put(path.join(alpha, 'memory', 'picture.png'), Buffer.from([137, 80, 78]));
  put(path.join(alpha, '.env'), `ANTHROPIC_API_KEY=${CANARY}\n`);
  put(path.join(alpha, 'settings.json'), `{"token":"${CANARY}"}\n`);
  put(path.join(alpha, '.claude.json'), `{"token":"${CANARY}"}\n`);
  put(path.join(alpha, 'credentials.md'), `${CANARY}\n`);
  put(path.join(alpha, 'webhook-calls', 'call.md'), `${CANARY}\n`);
  put(path.join(alpha, 'lark-inbox', 'message.md'), `${CANARY}\n`);
  put(path.join(alpha, 'tools', 'tool.md'), `${CANARY}\n`);
  put(path.join(alpha, 'transcripts', 'session.md'), `${CANARY}\n`);
  put(path.join(alpha, 'prompts', 'prompt.md'), 'not on the allowlist\n');
  put(path.join(bots, 'beta', 'SOUL.md'), '# Beta\n');

  // Changes in agent-skills that are not bot memory, and app work in progress.
  put(
    path.join(skills, 'logs', 'mistakes', '2026-12.jsonl'),
    '{"v":1,"id":"m-1","what":"Skipped a test"}\n',
  );
  put(path.join(skills, 'rules', 'leak.md'), `Use password: ${CANARY}\n`);
  put(path.join(skills, 'settings.json'), '{}\n');
  put(path.join(skills, 'mcp', '.env'), 'X=1\n');
  put(path.join(skills, 'skills', 'x', 'credentials.json'), '{}\n');
  put(
    path.join(skills, 'skills', 'token-usage', 'SKILL.md'),
    '# Token usage\nCount tokens per session.\n',
  );
  put(path.join(alpha, 'memory', 'api-token-notes.md'), 'Notes, no value.\n');
  put(path.join(top, 'app', 'wip.ts'), 'export const wip = 1;\n');
  git(top, 'add', 'app/wip.ts');
  return {
    top,
    skills,
    bots,
    data,
    remote,
    head: () => git(top, 'rev-parse', 'HEAD').trim(),
    remoteHead: () => git(remote, 'rev-parse', 'HEAD').trim(),
  };
}

/**
 * The real git runner, except that origin looks like a GitHub repo. Like git,
 * `get-url` prints only the first URL unless `--all` is given.
 */
const githubOrigin = (
  ...urls: string[]
): GitRunner & { calls: (readonly string[])[] } => {
  const list = urls.length
    ? urls
    : ['https://github.com/sample-owner/agent-ops.git'];
  const calls: (readonly string[])[] = [];
  const runner: GitRunner = (dir, args, signal) => {
    calls.push(args);
    return args.includes('get-url')
      ? Promise.resolve(
          (args.includes('--all') ? list : list.slice(0, 1)).join('\n') + '\n',
        )
      : backupGit(dir, args, signal);
  };
  return Object.assign(runner, { calls });
};

function fakeGh(answer: unknown): GhRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const gh: GhRunner = (args) => {
    calls.push([...args]);
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(JSON.stringify(answer));
  };
  return Object.assign(gh, { calls });
}
const PRIVATE = { isPrivate: true, visibility: 'PRIVATE' };
const PUBLIC = { isPrivate: false, visibility: 'PUBLIC' };

function service(
  w: World,
  gh: GhRunner,
  runner: GitRunner = githubOrigin(),
  now?: () => Date,
) {
  return trackedBackup({
    dataDir: w.data,
    agentSkillsDir: () => w.skills,
    botsDir: () => w.bots,
    git: runner,
    gh,
    daily: true,
    ...(now ? { now } : {}),
  });
}

const committed = (w: World) =>
  git(w.top, 'show', '--name-only', '--format=', 'HEAD')
    .split('\n')
    .filter(Boolean)
    .sort();

function allFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? allFiles(path.join(dir, e.name))
      : [path.join(dir, e.name)],
  );
}

describe('backup rules', () => {
  it('excludes the never-copied names', () => {
    for (const name of [
      '.env',
      '.env.local',
      '.env.md',
      'credentials.md',
      'secret-notes.md',
      'token.md',
      'keys.json',
      'id_rsa',
      'server.pem',
      'settings.json',
      'settings.local.json',
      '.claude.json',
      'webhook-calls',
      'lark-inbox',
      'tools',
      'transcripts',
      'chat-transcript.md',
      'my-credentials.md',
      'api-keys.md',
      'db-password.md',
      'auth.json',
      '.npmrc',
      '.netrc',
      '.mcp.json',
    ])
      expect(excludedName(name), name).toBe(true);
    for (const name of [
      'notes.md',
      'SOUL.md',
      'keyboard.md',
      'settings.md',
      'monkey.md',
    ])
      expect(excludedName(name), name).toBe(false);
  });

  it.each([
    'skills/token-usage/SKILL.md',
    'rules/no-secrets-in-commits.md',
    'skills/tokenizer/SKILL.md',
    'skills/secretary/SKILL.md',
    'skills/password-reset/SKILL.md',
    'skills/hot-keys/SKILL.md',
    'mcp/servers.json',
  ])('commits a skill or rule about secrets by name: %s', (file) => {
    expect(pathProblem(file)).toBe('');
  });

  it.each([
    'bots/alpha/memory-copy/memory/token-usage.md',
    'bots/alpha/memory-copy/memory/no-secrets-in-commits.md',
    'bots/alpha/memory-copy/memory/tokenizer.md',
    'bots/alpha/memory-copy/memory/secretary.md',
    'bots/alpha/memory-copy/memory/api-token-notes.md',
    'bots/alpha/memory-copy/memory/secrets/notes.md',
  ])('skips the same names inside bot memory: %s', (file) => {
    expect(pathProblem(file)).toBe('excluded name');
  });

  it.each([
    '.env',
    'mcp/.env',
    'skills/x/.env.local',
    'skills/x/credentials.json',
    'credentials.json',
    'rules/tokens.md',
    'skills/x/server.pem',
    'skills/x/id_ed25519',
    'skills/x/settings.local.json',
    'skills/x/.claude.json',
    'skills/x/auth.json',
    'skills/x/.mcp.json',
    'skills/x/.npmrc',
    'logs/chat-transcript.md',
    'bots/alpha/memory-copy/memory/.env.md',
    'bots/alpha/memory-copy/memory/credentials.json.md',
  ])('skips a never-included file everywhere: %s', (file) => {
    expect(pathProblem(file)).toBe('excluded name');
  });

  it.each(['token-usage.md', 'secretary.md', 'tokenizer.md'])(
    'never copies a bot memory file named %s',
    (name) => {
      expect(excludedName(name)).toBe(true);
    },
  );

  it('allows only bot memory inside memory-copy and keeps bot-only names to bots/', () => {
    expect(MIRROR_PATH.test('bots/alpha/memory-copy/SOUL.md')).toBe(true);
    expect(MIRROR_PATH.test('bots/alpha/memory-copy/memory/a/b.md')).toBe(true);
    expect(pathProblem('bots/alpha/memory-copy/notes.txt')).toBe(
      'not on the memory-copy allowlist',
    );
    expect(pathProblem('bots/alpha/memory-copy/prompts/x.md')).toBe(
      'not on the memory-copy allowlist',
    );
    expect(pathProblem('bots/alpha/tools/x.md')).toBe('excluded name');
    expect(pathProblem('skills/build/tools/run.ps1')).toBe('');
    expect(pathProblem('mcp/.env')).toBe('excluded name');
    expect(pathProblem('logs/mistakes/2026-12.jsonl')).toBe('');
  });

  it('decodes text strictly and refuses secrets with the mistakes check', () => {
    expect(decodeText(Buffer.from('café', 'utf8'))).toBe('café');
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('note', 'utf16le'),
    ]);
    expect(decodeText(utf16)).toBe('note');
    expect(decodeText(Buffer.from([0xc3, 0x28]))).toBeNull();
    expect(decodeText(Buffer.from('a\0b'))).toBeNull();
    expect(decodeText(Buffer.from([0xff, 0xfe, 0, 0]))).toBeNull();
    expect(contentProblem(Buffer.from(`key ${CANARY}`))).toBe(
      'possible secret',
    );
    expect(contentProblem(Buffer.alloc(1024 * 1024 + 1, 97))).toBe(
      'over 1 MiB',
    );
    expect(contentProblem(Buffer.from('plain notes'))).toBe('');
  });

  // Each alternative of the backup secret pattern, plus the mistakes check.
  it.each([
    ['Vietnamese password label', 'm\u1EADt kh\u1EA9u: abcxyz'],
    ['Vietnamese password label, capital', 'M\u1EACt kh\u1EA8u: abcxyz'],
    ['plain Vietnamese password label', 'mat khau = abcxyz'],
    ['mk label', 'mk: Example@2024'],
    ['password label with a word', 'password: correcthorse'],
    ['password is', 'Password is hunter'],
    ['password dash', 'password - hunter2'],
    ['NAME_KEY assignment', 'OPENAI_API_KEY=abc'],
    ['api key label', 'api key: abc'],
    ['bot token label', 'bot token = 123abc'],
    ['private key block', '-----BEGIN OPENSSH PRIVATE KEY-----'],
    ['AWS access key', 'AKIA' + 'ABCDEFGHIJKLMNOP'],
    ['AWS session key', 'ASIA' + 'ABCDEFGHIJKLMNOP'],
    ['bare AWS secret', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
    ['GitHub token', 'ghp_abcdefghijklmnop'],
    ['GitHub fine-grained token', 'github_pat_abcdefghijkl'],
    ['Slack token', 'xoxb-abcdefghijkl'],
    ['OpenAI key', 'sk-proj-abcdefghijkl'],
    ['Anthropic key', 'sk-ant-abcdefghijkl'],
    ['Google key', 'AIzaabcdefghijklmnop'],
    ['Hugging Face token', 'hf_' + 'abcdefghijklmnop1'],
    ['npm token', 'npm_abcdefghijklmnop'],
    ['Supabase secret', 'sb_secret_abcdefghijkl'],
    ['Supabase access token', 'sbp_abcdefghijklmnop'],
    ['Stripe live key', 'sk_live_' + 'abc123def456ghi'],
    ['Stripe restricted key', 'rk_live_' + 'abc123def456ghi'],
    ['GitLab token', 'glpat-' + 'abcdefghij12345'],
    ['Telegram bot token', '123456789:AAabcdefghijklmnopqrstuvwxyz0123456'],
    ['JWT', 'eyJhbGciOiJI.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4'],
    ['Bearer token', 'Bearer abcdefghijklmnop1234'],
    ['Basic auth header', 'Authorization: Basic dXNlcjpwYXNz'],
    ['token label alone on a line', 'token: abc'],
    [
      'token label with a long mixed value',
      'token: ' + 'abc123def456ghi789 for the API',
    ],
    ['URL credentials', 'https://user:pass@example.test/x'],
    [
      'mistakes check: long random key',
      'aB3dE5gH7jK9mN1pQ3sT5' + 'vW7yZ9bC1dE3fG5',
    ],
  ])('refuses a possible secret: %s', (_name, text) => {
    expect(contentProblem(Buffer.from(text + '\n'))).toBe('possible secret');
  });

  it.each([
    'Plain notes about item #12.',
    'The token: see tokens.md for details',
    'Commit 3f9c2a71d0b84e6a9c55e1f0a7b2c4d8e6f10293 fixed it.',
    'Keep the password policy short.',
    '- Owner likes short reports.',
  ])('keeps ordinary notes: %s', (text) => {
    expect(contentProblem(Buffer.from(text + '\n'))).toBe('');
  });

  it('reads owner/name only from GitHub remotes', () => {
    expect(githubSlug('https://github.com/owner/repo.git')).toBe('owner/repo');
    expect(githubSlug('git@github.com:owner/repo.git')).toBe('owner/repo');
    expect(githubSlug('https://token@github.com/owner/repo')).toBe(
      'owner/repo',
    );
    expect(githubSlug('https://gitlab.com/owner/repo.git')).toBeNull();
    expect(githubSlug('https://github.com.evil.test/owner/repo')).toBeNull();
    expect(githubSlug('C:/remote.git')).toBeNull();
    expect(
      githubSlug('https://github.com/owner/repo --upload-pack=x'),
    ).toBeNull();
  });

  it('parses status entries with their state', () => {
    expect(parseStatus('?? a/b.md\0 M c.md\0D  d.md\0')).toEqual([
      { xy: '??', path: 'a/b.md' },
      { xy: ' M', path: 'c.md' },
      { xy: 'D ', path: 'd.md' },
    ]);
  });
});

describe('backup run', { timeout: gitTestTimeout }, () => {
  it.skipIf(!hasGit)(
    'copies only the allowlist, commits only agent-skills and pushes to a private repo',
    async () => {
      const w = world();
      const before = w.head();
      const gh = fakeGh(PRIVATE);
      const run = await service(w, gh).run('manual');

      expect(run.error).toBe('');
      expect(run.bots).toBe(2);
      expect(run.copied).toBe(5);
      const reasons = Object.fromEntries(
        run.skipped.map((s) => [s.path, s.reason]),
      );
      expect(reasons).toMatchObject({
        'bots/alpha/memory/creds.md': 'possible secret',
        'bots/alpha/memory/.env.md': 'excluded name',
        'bots/alpha/memory/transcript-1.md': 'excluded name',
        'rules/leak.md': 'possible secret',
        'settings.json': 'excluded name',
        'mcp/.env': 'excluded name',
        'skills/x/credentials.json': 'excluded name',
        'bots/alpha/memory/api-token-notes.md': 'excluded name',
      });
      expect(run.skippedTotal).toBe(run.skipped.length);

      // The commit holds exactly the allowlisted copies and other agent-skills changes.
      const files = committed(w);
      expect(files).toEqual([
        'agent-skills/bots/alpha/memory-copy/MEMORY.md',
        'agent-skills/bots/alpha/memory-copy/SOUL.md',
        'agent-skills/bots/alpha/memory-copy/memory/notes.md',
        'agent-skills/bots/alpha/memory-copy/memory/sub/deep.md',
        'agent-skills/bots/beta/memory-copy/SOUL.md',
        'agent-skills/logs/mistakes/2026-12.jsonl',
        'agent-skills/skills/token-usage/SKILL.md',
      ]);
      for (const file of files.filter((f) => f.includes('/bots/')))
        expect(MIRROR_PATH.test(file.slice('agent-skills/'.length))).toBe(true);
      expect(run.commit).toBe(w.head());
      expect(run.commit).not.toBe(before);
      expect(run.committedFiles).toBe(7);
      expect(git(w.top, 'log', '-1', '--format=%P').trim()).toBe(before);

      // App work in progress stays staged and out of the commit.
      expect(git(w.top, 'diff', '--cached', '--name-only').trim()).toBe(
        'app/wip.ts',
      );

      // The canary never reaches a copy or the commit.
      for (const file of allFiles(path.join(w.skills, 'bots')))
        expect(readFileSync(file, 'utf8')).not.toContain('CANARY');
      expect(
        git(w.top, 'show', ...files.map((file) => `HEAD:${file}`)),
      ).not.toContain('CANARY');
      expect(
        existsSync(
          path.join(
            w.skills,
            'bots',
            'alpha',
            'memory-copy',
            'memory',
            'creds.md',
          ),
        ),
      ).toBe(false);

      expect(gh.calls).toEqual([
        [
          'repo',
          'view',
          'github.com/sample-owner/agent-ops',
          '--json',
          'isPrivate,visibility',
        ],
      ]);
      expect(run.push).toBe('pushed');
      expect(w.remoteHead()).toBe(run.commit);

      // The report survives a restart.
      const again = await service(w, gh).status();
      expect(again.lastRun?.commit).toBe(run.commit);
      expect(again.running).toBe(false);
    },
  );

  it.skipIf(!hasGit)(
    'makes no commit and no push when nothing changed',
    async () => {
      const w = world();
      const gh = fakeGh(PRIVATE);
      const backup = service(w, gh);
      const first = await backup.run('manual');
      expect(first.commit).not.toBe('');
      const second = await backup.run('manual');
      expect(second.error).toBe('');
      expect(second.commit).toBe('');
      expect(second.committedFiles).toBe(0);
      expect(second.copied).toBe(0);
      expect(second.unchanged).toBe(5);
      expect(second.push).toBe('nothing');
      expect(w.head()).toBe(first.commit);
      expect(gh.calls).toHaveLength(1);
    },
  );

  it.skipIf(!hasGit)('refuses to push to a public repository', async () => {
    const w = world();
    const start = w.remoteHead();
    const gh = fakeGh(PUBLIC);
    const run = await service(w, gh).run('manual');
    expect(run.commit).not.toBe('');
    expect(run.push).toBe('refused');
    expect(run.pushMessage).toContain('PUBLIC');
    expect(w.remoteHead()).toBe(start);

    // The unpushed commit is offered again on the next run, and refused again.
    const next = await service(w, gh).run('manual');
    expect(next.commit).toBe('');
    expect(next.push).toBe('refused');
    expect(gh.calls).toHaveLength(2);
    expect(w.remoteHead()).toBe(start);
  });

  it.skipIf(!hasGit)(
    'does not push when gh cannot confirm or origin is not on GitHub',
    async () => {
      const w = world();
      const start = w.remoteHead();
      const failing = fakeGh(new Error('gh: not logged in'));
      const run = await service(w, failing).run('manual');
      expect(run.push).toBe('failed');
      expect(w.remoteHead()).toBe(start);

      put(path.join(w.bots, 'beta', 'MEMORY.md'), 'More.\n');
      const gh = fakeGh(PRIVATE);
      // The real runner: origin is a local folder, not GitHub.
      const local = await service(w, gh, backupGit).run('manual');
      expect(local.push).toBe('refused');
      expect(local.pushMessage).toContain('not a GitHub repository');
      expect(gh.calls).toHaveLength(0);
      expect(w.remoteHead()).toBe(start);

      // A look-alike host is not GitHub either.
      const lookalike = await service(
        w,
        gh,
        githubOrigin('https://github.com.example.test/owner/repo.git'),
      ).run('manual');
      expect(lookalike.push).toBe('refused');
      expect(gh.calls).toHaveLength(0);
    },
  );

  it.skipIf(!hasGit)(
    'removes copies whose source is gone and commits the removal',
    async () => {
      const w = world();
      const backup = service(w, fakeGh(PRIVATE));
      await backup.run('manual');
      unlinkSync(path.join(w.bots, 'alpha', 'memory', 'notes.md'));
      rmSync(path.join(w.bots, 'beta'), { recursive: true });
      const run = await backup.run('manual');
      expect(run.removed).toBe(2);
      expect(committed(w)).toEqual([
        'agent-skills/bots/alpha/memory-copy/memory/notes.md',
        'agent-skills/bots/beta/memory-copy/SOUL.md',
      ]);
      expect(git(w.top, 'show', '--name-status', '--format=', 'HEAD')).toMatch(
        /^D\s/m,
      );
    },
  );

  it.skipIf(!hasGit)('reports links instead of following them', async () => {
    const w = world();
    const outside = path.join(path.dirname(w.top), 'outside');
    put(path.join(outside, 'SOUL.md'), `${CANARY}\n`);
    symlinkSync(outside, path.join(w.bots, 'linked'), 'junction');
    symlinkSync(
      outside,
      path.join(w.bots, 'alpha', 'memory', 'linked'),
      'junction',
    );
    const run = await service(w, fakeGh(PRIVATE)).run('manual');
    expect(run.skipped).toEqual(
      expect.arrayContaining([
        { path: 'bots/linked', reason: 'link' },
        { path: 'bots/alpha/memory/linked', reason: 'link' },
      ]),
    );
    expect(existsSync(path.join(w.skills, 'bots', 'linked'))).toBe(false);
  });

  it.skipIf(!hasGit)(
    'refuses when any push URL is not the private repo gh confirmed',
    async () => {
      const w = world();
      const start = w.remoteHead();
      const gh = fakeGh(PRIVATE);
      const runner = githubOrigin(
        'https://github.com/sample-owner/agent-ops.git',
        'https://github.com/other-owner/public.git',
      );
      const run = await service(w, gh, runner).run('manual');
      expect(run.commit).not.toBe('');
      expect(run.push).toBe('refused');
      expect(run.pushMessage).toContain('other-owner/public');
      expect(gh.calls).toHaveLength(0);
      expect(w.remoteHead()).toBe(start);
      expect(
        runner.calls.some((a) => a.includes('get-url') && a.includes('--all')),
      ).toBe(true);
    },
  );

  it.skipIf(!hasGit)(
    'refuses during a conflicted rebase and on a detached HEAD',
    async () => {
      const w = world();
      git(w.top, 'reset', '-q');
      const base = git(w.top, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
      git(w.top, 'checkout', '-q', '-b', 'side');
      put(path.join(w.top, 'app', 'README.md'), '# side\n');
      git(w.top, 'commit', '-qam', 'Side');
      git(w.top, 'checkout', '-q', base);
      put(path.join(w.top, 'app', 'README.md'), '# main\n');
      git(w.top, 'commit', '-qam', 'Main');
      expect(() => git(w.top, 'rebase', 'side')).toThrow();
      const during = w.head();
      const gh = fakeGh(PRIVATE);
      const run = await service(w, gh).run('manual');
      expect(run.error).toMatch(/in the middle of a rebase/);
      expect(run.commit).toBe('');
      expect(w.head()).toBe(during);
      expect(existsSync(path.join(w.skills, 'bots'))).toBe(false);
      expect(gh.calls).toHaveLength(0);

      git(w.top, 'rebase', '--abort');
      git(w.top, 'checkout', '-q', '--detach');
      const detached = await service(w, gh).run('manual');
      expect(detached.error).toMatch(/detached HEAD/);
      expect(detached.commit).toBe('');
      expect(existsSync(path.join(w.skills, 'bots'))).toBe(false);

      git(w.top, 'checkout', '-q', base);
      const after = await service(w, gh).run('manual');
      expect(after.error).toBe('');
      expect(after.commit).not.toBe('');
    },
  );

  it.skipIf(!hasGit)("never runs the repository's own hooks", async () => {
    const w = world();
    const marker = path.join(path.dirname(w.top), 'hook-ran');
    const hook = `#!/bin/sh\necho ran > "${marker.replace(/\\/g, '/')}"\nexit 1\n`;
    for (const name of ['pre-commit', 'commit-msg', 'post-commit', 'pre-push'])
      put(path.join(w.top, '.git', 'hooks', name), hook);
    // The hooks do run for an ordinary commit.
    expect(() =>
      git(w.top, 'commit', '-q', '--allow-empty', '-m', 'Hooked'),
    ).toThrow();
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    const run = await service(w, fakeGh(PRIVATE)).run('manual');
    expect(run.error).toBe('');
    expect(run.commit).not.toBe('');
    expect(run.push).toBe('pushed');
    expect(existsSync(marker)).toBe(false);
    expect(readdirSync(path.join(w.data, 'backup', 'no-hooks'))).toEqual([]);
  });

  it.skipIf(!hasGit)(
    'refuses an Agent data folder that is a link or missing',
    async () => {
      const w = world();
      const link = path.join(path.dirname(w.top), 'skills-link');
      symlinkSync(w.skills, link, 'junction');
      for (const folder of [link, path.join(w.top, 'missing')]) {
        const run = await trackedBackup({
          dataDir: w.data,
          agentSkillsDir: () => folder,
          botsDir: () => w.bots,
          git: githubOrigin(),
          gh: fakeGh(PRIVATE),
          daily: false,
        }).run('manual');
        expect(run.error).toMatch(/does not exist or is a link/);
        expect(run.commit).toBe('');
      }
      expect(existsSync(path.join(w.skills, 'bots'))).toBe(false);
      expect(existsSync(path.join(w.top, 'missing'))).toBe(false);
    },
  );

  it.skipIf(!hasGit)(
    'refuses an agent-skills folder inside another repository',
    async () => {
      const w = world();
      const deep = path.join(w.top, 'nested', 'agent-skills');
      mkdirSync(deep, { recursive: true });
      const backup = trackedBackup({
        dataDir: w.data,
        agentSkillsDir: () => deep,
        botsDir: () => w.bots,
        git: githubOrigin(),
        gh: fakeGh(PRIVATE),
        daily: false,
      });
      const run = await backup.run('manual');
      expect(run.error).toContain('inside another git repository');
      expect(readdirSync(deep)).toEqual([]);
      expect(run.push).toBe('skipped');
    },
  );
});

describe('backup service', () => {
  it('is off without git or an Agent data folder', async () => {
    const data = mkdtempSync(path.join(os.tmpdir(), 'agent-ops-backup-'));
    temps.push(data);
    const off = new BackupService({
      dataDir: data,
      agentSkillsDir: () => 'C:\\agent-skills',
      botsDir: () => 'C:\\bots',
      git: null,
      gh: null,
      daily: true,
    });
    expect(await off.status()).toMatchObject({
      available: false,
      lastRun: null,
      nextRunAt: '',
    });
    await expect(off.run('manual')).rejects.toThrow(/installed app/);
    const unset = new BackupService({
      dataDir: data,
      agentSkillsDir: () => '',
      botsDir: () => 'C:\\bots',
      git: backupGit,
      gh: null,
      daily: true,
    });
    expect((await unset.status()).reason).toMatch(/Agent data folder/);
    expect(await unset.due()).toBe(false);
  });

  it.skipIf(!hasGit)(
    'runs daily only when the last run is a day old',
    { timeout: gitTestTimeout },
    async () => {
      const w = world();
      let now = new Date('2026-12-16T09:00:00Z');
      const backup = service(w, fakeGh(PRIVATE), githubOrigin(), () => now);
      expect(await backup.due()).toBe(true);
      await backup.tick();
      const status = await backup.status();
      expect(status.lastRun?.trigger).toBe('daily');
      expect(status.nextRunAt).toBe(
        new Date(now.getTime() + DAY_MS).toISOString(),
      );
      now = new Date(now.getTime() + DAY_MS - 60_000);
      expect(await backup.due()).toBe(false);
      now = new Date(now.getTime() + 60_000);
      expect(await backup.due()).toBe(true);

      // A failed run is tried again at the next check, not a day later.
      const retrying = service(
        w,
        fakeGh(new Error('offline')),
        githubOrigin(),
        () => now,
      );
      put(path.join(w.bots, 'beta', 'MEMORY.md'), 'Changed.\n');
      await retrying.tick();
      expect((await retrying.status()).lastRun?.push).toBe('failed');
      expect(await retrying.due()).toBe(false);
      now = new Date(now.getTime() + RETRY_MS);
      expect(await retrying.due()).toBe(true);

      // While an update installs, no run starts.
      await retrying.pause();
      await expect(retrying.run('manual')).rejects.toThrow(
        /installing an update/,
      );
      retrying.resume();
      await backup.stop();
      expect(
        statSync(path.join(w.data, 'backup', 'last-run.json')).isFile(),
      ).toBe(true);
    },
  );
});

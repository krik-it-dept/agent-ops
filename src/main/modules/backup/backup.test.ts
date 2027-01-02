// Backup: every test builds its own repository, bare remotes and bot
// folders in a temp folder and answers `gh` with a fake. The backup
// repository's github.com URL is mapped to a local bare repo by the git
// runner. Nothing here reads real bot folders, the real private repo or GitHub.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GitRunner } from '../plans/git';
import {
  accountToken,
  backupGit,
  ghEnvironment,
  githubSlug,
  problem,
  PUSH_TOKEN_VARIABLE,
  PUSH_USER_VARIABLE,
  redact,
  withCredential,
  type GhRunner,
} from './git';
import {
  contentProblem,
  decodeText,
  excludedName,
  MIRROR_PATH,
  pathProblem,
} from './rules';
import { BackupService, DAY_MS, RETRY_MS } from './service';
import { DEFAULT_BRANCH, NO_TARGET } from './target';
import {
  CANARY,
  hasGit,
  gitTestTimeout,
  temps,
  trackedBackup,
  put,
  git,
  world,
  URL,
  REF,
  TOKEN,
  mapped,
  PRIVATE,
  fakeGh,
  service,
  tip,
  saved,
  read,
  subjects,
  mirror,
  owners,
  allFiles,
} from './world.test-support';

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
    [
      'bare AWS secret in a sentence',
      'The key is wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY.',
    ],
    [
      'bare AWS secret without a slash',
      'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5hJ7k',
    ],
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
    // A Windows path with a date segment once matched the bare AWS key rule
    // and cost a bot its memory copy.
    '- Log: C:/Users/Sample/AppData/Local/2026 has the 18 Dec run.',
    '- Log: C:/Users/Sample/AgentOpsBackupFolders/2026-12-18.md',
    'See /Users/Sample/AppData/Local/Programs/2026 for the old build.',
    'D:\\Data\\Samples\\AgentOpsBackupFolders\\Year2026Copy\\a.md',
    'Moved notes/Archive2026/OwnerShortReportsAndPlans/today.md',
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
});

describe('backup run', { timeout: gitTestTimeout }, () => {
  it.skipIf(!hasGit)(
    'puts only allowed files on a branch of its own and pushes it to the backup repository',
    async () => {
      const w = world();
      const before = owners(w);
      const gh = fakeGh();
      const runner = mapped(w);
      const run = await service(w, { gh, git: runner }).run('manual');

      expect(run.error).toBe('');
      expect(run.push).toBe('pushed');
      expect(run.pushMessage).toBe(
        'Pushed to backup-owner/backup-repo branch agent-ops-backup (private) as backup-owner.',
      );
      expect(run.bots).toBe(2);
      expect(run.copied).toBe(5);
      expect(
        Object.fromEntries(run.skipped.map((s) => [s.path, s.reason])),
      ).toMatchObject({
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

      const files = saved(w);
      expect(files).toEqual([
        'README.md',
        'bots/alpha/memory-copy/MEMORY.md',
        'bots/alpha/memory-copy/SOUL.md',
        'bots/alpha/memory-copy/memory/notes.md',
        'bots/alpha/memory-copy/memory/sub/deep.md',
        'bots/beta/memory-copy/SOUL.md',
        'logs/mistakes/2026-12.jsonl',
        'rules/review.md',
        'skills/token-usage/SKILL.md',
      ]);
      for (const file of files.filter((f) => f.startsWith('bots/')))
        expect(MIRROR_PATH.test(file)).toBe(true);
      for (const file of files) expect(read(w, file)).not.toContain('CANARY');
      for (const file of allFiles(mirror(w)))
        expect(readFileSync(file, 'utf8')).not.toContain('CANARY');

      // One root commit: nothing of the owner's history is on the branch.
      expect(run.commit).toBe(tip(w));
      expect(run.committedFiles).toBe(9);
      expect(git(w.backup, 'rev-list', '--count', REF).trim()).toBe('1');
      expect(git(w.backup, 'for-each-ref', '--format=%(refname)').trim()).toBe(
        REF,
      );
      // The owner's branch, index, files, remote and settings did not move.
      expect(owners(w)).toEqual(before);

      // The token goes only to gh and the network calls, never in arguments.
      expect(gh.calls).toEqual([
        ['auth', 'token', '--hostname', 'github.com', '--user', 'backup-owner'],
        ['api', 'repos/backup-owner/backup-repo'],
      ]);
      expect(gh.envs[1]).toEqual({ GH_TOKEN: TOKEN });
      runner.calls.forEach((args, i) => {
        expect(args.join(' ')).not.toContain(TOKEN);
        expect(args.join(' ')).not.toMatch(/--force-with|--mirror|\s\+|-f\b/);
        const network = args.some((a) => ['push', 'ls-remote'].includes(a));
        expect(args.includes(URL)).toBe(network);
        expect(args).not.toContain('origin');
        if (network) {
          expect(args).toContain('http.followRedirects=false');
          expect(runner.envs[i]).toEqual({
            [PUSH_USER_VARIABLE]: 'backup-owner',
            [PUSH_TOKEN_VARIABLE]: TOKEN,
          });
        } else
          expect(JSON.stringify(runner.envs[i] ?? {})).not.toContain(TOKEN);
      });
      const push = runner.calls.find((a) => a.includes('push'))!;
      expect(push).not.toContain('--force');
      expect(push.at(-1)).toBe(`${run.commit}:${REF}`);
      expect(JSON.stringify(run)).not.toContain(TOKEN);
      expect(readdirSync(path.join(w.data, 'backup')).sort()).toEqual([
        'last-run.json',
        'memory',
        'no-hooks',
      ]);

      // The report survives a restart.
      const again = await service(w).status();
      expect(again.lastRun?.commit).toBe(run.commit);
      expect(again.running).toBe(false);
    },
  );

  it.skipIf(!hasGit)(
    "goes up while the owner's commits are ahead, and never pushes them",
    async () => {
      const w = world();
      expect((await service(w).run('manual')).push).toBe('pushed');
      const first = tip(w);
      // Two unpushed commits of the owner's, one of them in agent-skills.
      git(w.top, 'commit', '-q', '-m', 'Work in progress');
      put(path.join(w.skills, 'rules', 'new.md'), '# New rule\n');
      git(w.top, 'add', 'agent-skills/rules/new.md');
      git(w.top, 'commit', '-q', '-m', 'Add a rule');
      const before = owners(w);
      const run = await service(w).run('manual');
      expect(run.push).toBe('pushed');
      expect(run.committedFiles).toBe(1);
      expect(read(w, 'rules/new.md')).toBe('# New rule\n');
      expect(git(w.backup, 'rev-parse', `${REF}^`).trim()).toBe(first);
      expect(subjects(w)).toHaveLength(2);
      for (const s of subjects(w)) expect(s).toMatch(/^Back up agent-skills /);
      // The owner's commit objects are not in the backup repository at all.
      expect(() => git(w.backup, 'cat-file', '-e', w.head())).toThrow();
      expect(owners(w)).toEqual(before);
    },
  );

  it.skipIf(!hasGit)(
    "leaves the owner's staged, changed, deleted and new files as they are",
    async () => {
      const w = world();
      put(path.join(w.skills, 'rules', 'staged.md'), 'staged\n');
      put(path.join(w.skills, 'rules', 'gone.md'), 'gone\n');
      git(w.top, 'add', 'agent-skills/rules');
      git(w.top, 'reset', '-q', '--', 'agent-skills/rules/leak.md');
      put(path.join(w.skills, 'rules', 'staged.md'), 'changed after staging\n');
      put(path.join(w.skills, 'rules', 'review.md'), '# Review, edited\n');
      put(path.join(w.skills, 'rules', 'untracked.md'), 'new\n');
      put(path.join(w.skills, '.gitignore'), 'private/\n');
      put(path.join(w.skills, 'private', 'x.md'), 'ignored\n');
      unlinkSync(path.join(w.skills, 'rules', 'gone.md'));
      // An older version's copy in the repository, with the owner's own edit.
      put(
        path.join(w.skills, 'bots', 'beta', 'memory-copy', 'SOUL.md'),
        '# Beta, old copy\n',
      );
      const before = owners(w);
      const status = git(w.top, 'status', '--porcelain');
      const run = await service(w).run('manual');
      expect(run.push).toBe('pushed');
      expect(owners(w)).toEqual(before);
      expect(git(w.top, 'status', '--porcelain')).toBe(status);
      // The backup holds the files as they are on disk.
      expect(read(w, 'rules/staged.md')).toBe('changed after staging\n');
      expect(read(w, 'rules/review.md')).toBe('# Review, edited\n');
      expect(read(w, 'rules/untracked.md')).toBe('new\n');
      expect(read(w, 'bots/beta/memory-copy/SOUL.md')).toBe('# Beta\n');
      expect(saved(w)).not.toContain('rules/gone.md');
      expect(saved(w)).not.toContain('private/x.md');
    },
  );

  it.skipIf(!hasGit)(
    'keeps exact bytes and file names, whatever the git settings are',
    async () => {
      const w = world();
      git(w.top, 'config', 'core.autocrlf', 'true');
      put(path.join(w.skills, 'rules', 'crlf.md'), 'a\r\nb\r\n');
      put(path.join(w.skills, 'rules', 'gi\u1EA5y t\u1EDD.md'), 'Vietnamese\n');
      await service(w).run('manual');
      expect(read(w, 'rules/crlf.md')).toBe('a\r\nb\r\n');
      expect(read(w, 'rules/gi\u1EA5y t\u1EDD.md')).toBe('Vietnamese\n');
      // A rename that changes only the case arrives as a rename.
      git(w.top, 'config', 'core.ignorecase', 'false');
      rmSync(path.join(w.skills, 'rules', 'crlf.md'));
      put(path.join(w.skills, 'rules', 'CRLF.md'), 'a\r\nb\r\n');
      expect((await service(w).run('manual')).push).toBe('pushed');
      expect(saved(w).filter((f) => /crlf/i.test(f))).toEqual([
        'rules/CRLF.md',
      ]);
    },
  );

  it.skipIf(!hasGit)(
    "commits as the owner's git identity, and as Agent Ops when git has none",
    async () => {
      const w = world();
      // A PC where git was never set up, and must not guess a name.
      const settings = path.join(w.base, 'gitconfig');
      put(settings, '[user]\n\tuseConfigOnly = true\n');
      const bare: GitRunner = (dir, args, signal, env) =>
        mapped(w)(dir, args, signal, {
          ...env,
          GIT_CONFIG_GLOBAL: settings,
          GIT_CONFIG_NOSYSTEM: '1',
        });
      const people = () =>
        git(w.backup, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', REF).trim();
      expect((await service(w, { git: bare }).run('manual')).push).toBe(
        'pushed',
      );
      const own = 'Backup Test <backup@example.invalid>';
      expect(people()).toBe(`${own}|${own}`);
      // Half an identity is none.
      git(w.top, 'config', '--unset', 'user.email');
      put(path.join(w.bots, 'beta', 'MEMORY.md'), 'More.\n');
      const run = await service(w, { git: bare }).run('manual');
      expect(run.error).toBe('');
      expect(run.push).toBe('pushed');
      const app = 'Agent Ops <agent-ops@localhost>';
      expect(people()).toBe(`${app}|${app}`);
      // A call that gave no answer is no reason to change the name.
      put(path.join(w.bots, 'beta', 'MEMORY.md'), 'Even more.\n');
      const before = tip(w);
      const slow: GitRunner = (dir, args, signal, env) =>
        args.includes('var')
          ? Promise.reject(new Error('git did not answer'))
          : bare(dir, args, signal, env);
      const stopped = await service(w, { git: slow }).run('manual');
      expect(stopped.push).not.toBe('pushed');
      expect(tip(w)).toBe(before);
    },
  );

  it.skipIf(!hasGit)(
    'makes no commit when nothing changed, and still counts as done',
    async () => {
      const w = world();
      const backup = service(w);
      const first = await backup.run('manual');
      const second = await backup.run('manual');
      expect(second.error).toBe('');
      expect(second.commit).toBe('');
      expect(second.committedFiles).toBe(0);
      expect(second.copied).toBe(0);
      expect(second.unchanged).toBe(5);
      expect(second.push).toBe('nothing');
      expect(second.lastReachedAt).toBe(second.finishedAt);
      expect((await backup.status()).problem).toBe('');
      expect(tip(w)).toBe(first.commit);
    },
  );

  it.skipIf(!hasGit)(
    'does not count a failed push as done, says why, and sends everything on the next try',
    async () => {
      const w = world();
      let now = new Date('2026-12-16T09:00:00Z');
      const clock = () => now;
      expect((await service(w, { now: clock }).run('daily')).push).toBe(
        'pushed',
      );
      const first = tip(w);
      const good = now.toISOString();

      now = new Date(now.getTime() + DAY_MS);
      put(path.join(w.bots, 'beta', 'MEMORY.md'), 'More.\n');
      const before = owners(w);
      const logs: string[] = [];
      let online = false;
      const backup = service(w, {
        now: clock,
        log: (category) => logs.push(category),
        git: mapped(w, (args, env) => {
          if (args.includes('push') && !online)
            throw new Error(
              `Command failed\nfatal: unable to access: token ${env?.[PUSH_TOKEN_VARIABLE]}`,
            );
        }),
      });
      await backup.tick();
      const failed = await backup.status();
      expect(failed.lastRun).toMatchObject({
        push: 'failed',
        commit: '',
        committedFiles: 0,
        error: '',
        lastReachedAt: good,
      });
      expect(failed.problem).toContain('The push failed: unable to access');
      expect(failed.problem).toContain('[token removed]');
      expect(JSON.stringify(failed)).not.toContain(TOKEN);
      expect(failed.nextRunAt).toBe(
        new Date(now.getTime() + RETRY_MS).toISOString(),
      );
      expect(tip(w)).toBe(first);
      expect(owners(w)).toEqual(before);

      // Tried again the same day, also after a restart; logged once.
      expect(await backup.due()).toBe(false);
      now = new Date(now.getTime() + RETRY_MS);
      expect(await service(w, { now: clock }).due()).toBe(true);
      await backup.tick();
      expect((await backup.status()).problem).toContain('The push failed');
      expect(logs).toEqual(['Backup did not reach GitHub']);
      now = new Date(now.getTime() + RETRY_MS);
      online = true;
      await backup.tick();
      const done = await backup.status();
      expect(done.lastRun?.push).toBe('pushed');
      expect(done.problem).toBe('');
      expect(read(w, 'bots/beta/memory-copy/MEMORY.md')).toBe('More.\n');
      expect(subjects(w)).toHaveLength(2);
      expect(await backup.due()).toBe(false);
    },
  );

  it.skipIf(!hasGit)(
    'tries again after every outcome that did not reach GitHub',
    async () => {
      const w = world();
      let now = new Date('2026-12-16T09:00:00Z');
      const cases: [Parameters<typeof service>[1], string, RegExp][] = [
        [{ target: { repo: '' } }, 'skipped', /No backup repository is set/],
        [{ gh: fakeGh(PRIVATE, false) }, 'failed', /not signed in/],
        [{ gh: fakeGh(new Error('offline')) }, 'failed', /could not confirm/],
        [
          { gh: fakeGh(new Error('gh: Not Found (HTTP 404)')) },
          'refused',
          /cannot see/,
        ],
        [
          { gh: fakeGh({ ...PRIVATE, visibility: 'public', private: false }) },
          'refused',
          /not private/,
        ],
        [
          { gh: fakeGh({ ...PRIVATE, permissions: { push: false } }) },
          'refused',
          /may not push/,
        ],
        // A renamed or transferred repository is another repository.
        [
          { gh: fakeGh({ ...PRIVATE, full_name: 'other-owner/public' }) },
          'refused',
          /is now other-owner\/public/,
        ],
        [
          {
            git: mapped(w, (args) => {
              if (args.includes('ls-remote')) throw new Error('fatal: no net');
            }),
          },
          'failed',
          /could not read/,
        ],
      ];
      const before = owners(w);
      for (const [options, push, why] of cases) {
        const backup = service(w, { ...options, now: () => now });
        await backup.run('daily');
        const status = await backup.status();
        expect(status.lastRun?.push).toBe(push);
        expect(status.problem).toMatch(why);
        expect(status.lastRun?.lastReachedAt).toBe('');
        expect(await backup.due()).toBe(false);
        now = new Date(now.getTime() + RETRY_MS);
        expect(await backup.due()).toBe(true);
      }
      expect(git(w.backup, 'for-each-ref')).toBe('');
      expect(owners(w)).toEqual(before);
    },
  );

  it.skipIf(!hasGit)(
    'refuses git settings that send the address somewhere else',
    async () => {
      const w = world();
      git(
        w.top,
        'config',
        'url.https://evil.test/.pushInsteadOf',
        'https://github.com/',
      );
      const gh = fakeGh();
      const run = await service(w, { gh }).run('manual');
      expect(run.push).toBe('refused');
      expect(run.pushMessage).toContain('insteadOf');
      expect(gh.calls).toEqual([]);
    },
  );

  it.skipIf(!hasGit)(
    'builds on a branch that moved, and keeps what another PC put there',
    async () => {
      const w = world();
      await service(w).run('manual');
      // Another PC with the same bots pushed a backup of its own.
      const other = path.join(w.base, 'other');
      git(w.base, 'clone', '-q', '-b', DEFAULT_BRANCH, w.backup, other);
      put(path.join(other, 'agent-skills', 'rules', 'other.md'), 'other\n');
      git(other, 'add', '.');
      git(other, 'commit', '-q', '-m', 'Back up agent-skills 2026-12-20');
      git(other, 'push', '-q', 'origin', 'HEAD');
      const theirs = tip(w);
      put(path.join(w.bots, 'beta', 'MEMORY.md'), 'More.\n');
      const before = owners(w);
      const run = await service(w).run('manual');
      expect(run.push).toBe('skipped');
      expect(run.confirm).toMatchObject({
        kind: 'remove',
        files: ['rules/other.md'],
        total: 1,
      });
      expect(tip(w)).toBe(theirs);
      expect(read(w, 'rules/other.md')).toBe('other\n');
      // Fetching it left no FETCH_HEAD or branch behind.
      expect(owners(w)).toEqual(before);
      // With the file here too, the backup goes on top and the tip keeps it.
      put(path.join(w.skills, 'rules', 'other.md'), 'other\n');
      const next = await service(w).run('manual');
      expect(next.push).toBe('pushed');
      expect(git(w.backup, 'rev-parse', `${REF}^`).trim()).toBe(theirs);
      expect(read(w, 'rules/other.md')).toBe('other\n');
      expect(read(w, 'bots/beta/memory-copy/MEMORY.md')).toBe('More.\n');
    },
  );

  it.skipIf(!hasGit)(
    'leaves a branch alone that moves while the backup runs, and catches up next time',
    async () => {
      const w = world();
      await service(w).run('manual');
      const other = path.join(w.base, 'other');
      git(w.base, 'clone', '-q', '-b', DEFAULT_BRANCH, w.backup, other);
      put(path.join(w.bots, 'beta', 'MEMORY.md'), 'More.\n');
      let theirs = '';
      const racing = mapped(w, (args) => {
        if (!args.includes('push') || theirs) return;
        git(
          other,
          'commit',
          '-q',
          '--allow-empty',
          '-m',
          'Back up agent-skills 2026-12-20',
        );
        git(other, 'push', '-q', 'origin', 'HEAD');
        theirs = tip(w);
      });
      const backup = service(w, { git: racing });
      const run = await backup.run('manual');
      expect(run.push).toBe('failed');
      expect(run.pushMessage).toContain('changed while the backup ran');
      expect(tip(w)).toBe(theirs);
      expect((await backup.status()).problem).not.toBe('');
      const next = await backup.run('daily');
      expect(next.push).toBe('pushed');
      expect(git(w.backup, 'rev-parse', `${REF}^`).trim()).toBe(theirs);
      expect(read(w, 'bots/beta/memory-copy/MEMORY.md')).toBe('More.\n');
    },
  );

  it.skipIf(!hasGit)(
    "refuses a branch that holds the owner's work",
    async () => {
      const w = world();
      git(w.top, 'push', '-q', w.backup, 'HEAD:refs/heads/main');
      const main = tip(w, 'refs/heads/main');
      const run = await service(w, { target: { branch: 'main' } }).run(
        'manual',
      );
      expect(run.push).toBe('refused');
      expect(run.pushMessage).toContain('holds more than backups');
      expect(tip(w, 'refs/heads/main')).toBe(main);
      // The default branch works in the same repository, beside main.
      expect((await service(w).run('manual')).push).toBe('pushed');
      expect(tip(w, 'refs/heads/main')).toBe(main);
    },
  );

  it.skipIf(!hasGit)(
    'never lets a file that gains a secret during the run through',
    async () => {
      const w = world();
      const log = path.join(w.skills, 'logs', 'mistakes', '2026-12.jsonl');
      // An agent appends a line after the files were checked.
      const racing = mapped(w, (args) => {
        if (args.includes('add'))
          writeFileSync(log, `{"what":"password: ${CANARY}"}\n`, {
            flag: 'a',
          });
      });
      const run = await service(w, { git: racing }).run('manual');
      expect(run.push).toBe('pushed');
      expect(read(w, 'logs/mistakes/2026-12.jsonl')).toBe(
        '{"v":1,"id":"m-1","what":"Skipped a test"}\n',
      );
      // From now on it is skipped; the last good copy stays, and is reported.
      const next = await service(w).run('manual');
      expect(next.push).toBe('nothing');
      expect(next.skipped).toContainEqual({
        path: 'logs/mistakes/2026-12.jsonl',
        reason: 'possible secret',
        keptCopy: true,
      });
      expect(git(w.backup, 'log', '-p', REF)).not.toContain('CANARY');
    },
  );

  it.skipIf(!hasGit)(
    'keeps the last good copy of a bot file that is skipped now',
    async () => {
      const w = world();
      await service(w).run('manual');
      put(
        path.join(w.bots, 'alpha', 'MEMORY.md'),
        '- Key: wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\n',
      );
      const run = await service(w).run('manual');
      expect(run.push).toBe('nothing');
      expect(run.removed).toBe(0);
      expect(run.skipped).toContainEqual({
        path: 'bots/alpha/MEMORY.md',
        reason: 'possible secret',
        keptCopy: true,
      });
      expect(read(w, 'bots/alpha/memory-copy/MEMORY.md')).toBe(
        '- Owner likes short reports.\n',
      );
    },
  );

  it.skipIf(!hasGit)(
    'removes copies whose source is gone and commits the removal',
    async () => {
      const w = world();
      const backup = service(w);
      await backup.run('manual');
      unlinkSync(path.join(w.bots, 'alpha', 'memory', 'notes.md'));
      const run = await backup.run('manual');
      expect(run.error).toBe('');
      expect(run.removed).toBe(1);
      expect(run.committedFiles).toBe(1);
      expect(saved(w)).not.toContain('bots/alpha/memory-copy/memory/notes.md');
    },
  );

  it.skipIf(!hasGit).each([
    ['gone', false],
    ['back but empty', true],
  ])(
    'never deletes a whole bot copy without the owner (bot folder %s)',
    async (_name, empty) => {
      const w = world();
      const backup = service(w);
      await backup.run('manual');
      const before = tip(w);
      rmSync(path.join(w.bots, 'beta'), { recursive: true });
      if (empty) put(path.join(w.bots, 'beta', 'bot.json'), '{}\n');
      const run = await backup.run('manual');
      expect(run.error).toContain('would delete the saved memory of bot beta');
      expect(run.error).toContain(mirror(w));
      expect(run.removed).toBe(0);
      expect(tip(w)).toBe(before);
      expect((await backup.status()).problem).toContain('skipped');

      // The owner confirms by deleting the copy; the next run goes through.
      rmSync(path.join(mirror(w), 'beta'), { recursive: true });
      const next = await backup.run('manual');
      expect(next.error).toBe('');
      expect(next.push).toBe('pushed');
      expect(saved(w).some((f) => f.startsWith('bots/beta/'))).toBe(false);
    },
  );

  it.skipIf(!hasGit)(
    'deletes nothing on a new PC whose bots are not restored yet',
    async () => {
      const w = world();
      await service(w).run('manual');
      const before = tip(w);
      // A new PC: no data folder, no bots, and a clone without the hidden ref.
      git(
        w.top,
        'update-ref',
        '-d',
        `refs/agent-ops/backup-pushed/${path.basename(path.dirname(mirror(w)))}`,
      );
      const bots = path.join(w.base, 'new-bots');
      put(path.join(bots, 'alpha', 'SOUL.md'), '# Alpha\n');
      const data = path.join(w.base, 'new-data');
      const run = await service(w, { bots, data }).run('daily');
      expect(run.error).toContain('would delete');
      expect(run.error).toContain('beta');
      expect(tip(w)).toBe(before);
      // Restored: the backup goes on from the same branch.
      const next = await service(w, { data }).run('manual');
      expect(next.error).toBe('');
      expect(next.push).toBe('nothing');
      expect(tip(w)).toBe(before);
    },
  );

  it.skipIf(!hasGit)(
    'on a first run compares with the copies older versions kept in agent-skills',
    async () => {
      const w = world();
      put(
        path.join(w.skills, 'bots', 'gamma', 'memory-copy', 'SOUL.md'),
        '# Gamma\n',
      );
      const run = await service(w).run('manual');
      expect(run.error).toContain('would delete the saved memory of bot gamma');
      expect(git(w.backup, 'for-each-ref')).toBe('');
      expect(
        existsSync(
          path.join(w.skills, 'bots', 'gamma', 'memory-copy', 'SOUL.md'),
        ),
      ).toBe(true);
    },
  );

  it.skipIf(!hasGit)(
    'asks the owner before deleting more than a few files of one bot',
    async () => {
      const w = world();
      for (let i = 0; i < 12; i++)
        put(path.join(w.bots, 'beta', 'memory', `n${i}.md`), `Note ${i}.\n`);
      const backup = service(w);
      await backup.run('manual');
      rmSync(path.join(w.bots, 'beta', 'memory'), { recursive: true });
      const run = await backup.run('manual');
      expect(run.error).toContain('would delete 12 saved memory files');
      expect(run.removed).toBe(0);
      expect(
        saved(w).filter((f) => f.startsWith('bots/beta/memory-copy/memory/')),
      ).toHaveLength(12);
    },
  );

  it.skipIf(!hasGit)('reports links instead of following them', async () => {
    const w = world();
    const outside = path.join(w.base, 'outside');
    put(path.join(outside, 'SOUL.md'), 'outside\n');
    symlinkSync(outside, path.join(w.bots, 'linked'), 'junction');
    symlinkSync(
      outside,
      path.join(w.bots, 'alpha', 'memory', 'linked'),
      'junction',
    );
    const run = await service(w).run('manual');
    expect(run.skipped).toEqual(
      expect.arrayContaining([
        { path: 'bots/linked', reason: 'link' },
        { path: 'bots/alpha/memory/linked', reason: 'link' },
      ]),
    );
    expect(saved(w).some((f) => f.includes('linked'))).toBe(false);
  });

  it.skipIf(!hasGit)(
    'waits for a rebase to end, and works on a detached HEAD',
    async () => {
      const w = world();
      git(w.top, 'reset', '-q');
      git(w.top, 'checkout', '-q', '-b', 'side');
      put(path.join(w.top, 'app', 'README.md'), '# side\n');
      git(w.top, 'commit', '-qam', 'Side');
      git(w.top, 'checkout', '-q', 'main');
      put(path.join(w.top, 'app', 'README.md'), '# main\n');
      git(w.top, 'commit', '-qam', 'Main');
      expect(() => git(w.top, 'rebase', 'side')).toThrow();
      const gh = fakeGh();
      const backup = service(w, { gh });
      const run = await backup.run('manual');
      expect(run.error).toMatch(/in the middle of a rebase/);
      expect((await backup.status()).problem).toMatch(/rebase/);
      expect(gh.calls).toHaveLength(0);

      git(w.top, 'rebase', '--abort');
      git(w.top, 'checkout', '-q', '--detach');
      const before = owners(w);
      expect((await backup.run('manual')).push).toBe('pushed');
      expect(owners(w)).toEqual(before);
    },
  );

  it.skipIf(!hasGit)("never runs the repository's own hooks", async () => {
    const w = world();
    const marker = path.join(w.base, 'hook-ran');
    const hook = `#!/bin/sh\necho ran > "${marker.replace(/\\/g, '/')}"\nexit 1\n`;
    for (const name of [
      'pre-commit',
      'commit-msg',
      'post-commit',
      'pre-push',
      'reference-transaction',
      'post-index-change',
    ])
      put(path.join(w.top, '.git', 'hooks', name), hook);
    // The hooks do run for an ordinary commit.
    expect(() =>
      git(w.top, 'commit', '-q', '--allow-empty', '-m', 'Hooked'),
    ).toThrow();
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    const run = await service(w).run('manual');
    expect(run.error).toBe('');
    expect(run.push).toBe('pushed');
    expect(existsSync(marker)).toBe(false);
    expect(readdirSync(path.join(w.data, 'backup', 'no-hooks'))).toEqual([]);
  });

  it.skipIf(!hasGit)(
    'refuses an Agent data folder that is a link or missing, or in another repository',
    async () => {
      const w = world();
      const link = path.join(w.base, 'skills-link');
      symlinkSync(w.skills, link, 'junction');
      const deep = path.join(w.top, 'nested', 'agent-skills');
      mkdirSync(deep, { recursive: true });
      for (const [folder, why] of [
        [link, /does not exist or is a link/],
        [path.join(w.top, 'missing'), /does not exist or is a link/],
        [deep, /inside another git repository/],
      ] as const) {
        const run = await trackedBackup({
          dataDir: w.data,
          agentSkillsDir: () => folder,
          botsDir: () => w.bots,
          git: mapped(w),
          gh: fakeGh(),
          target: () => ({ ...NO_TARGET, repo: 'backup-owner/backup-repo' }),
          daily: false,
        }).run('manual');
        expect(run.error).toMatch(why);
        expect(run.push).toBe('skipped');
      }
      expect(git(w.backup, 'for-each-ref')).toBe('');
      expect(existsSync(path.join(w.top, 'missing'))).toBe(false);
    },
  );

  it.skipIf(!hasGit)(
    'can be restored with the commands in the README',
    async () => {
      const w = world();
      await service(w).run('manual');
      const pc = path.join(w.base, 'restored');
      git(
        w.base,
        'clone',
        '-q',
        '--single-branch',
        '--branch',
        DEFAULT_BRANCH,
        w.backup,
        pc,
      );
      expect(
        readFileSync(
          path.join(pc, 'agent-skills/bots/alpha/memory-copy/MEMORY.md'),
          'utf8',
        ),
      ).toContain('Owner likes short reports.');
      // One file back into the owner's checkout, without touching the rest.
      git(w.top, 'fetch', '-q', w.backup, DEFAULT_BRANCH);
      put(path.join(w.skills, 'rules', 'review.md'), 'broken\n');
      git(
        w.top,
        'restore',
        '--source=FETCH_HEAD',
        '--',
        'agent-skills/rules/review.md',
      );
      expect(
        readFileSync(path.join(w.skills, 'rules', 'review.md'), 'utf8'),
      ).toBe('# Review\n');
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
    'runs daily only when the last good run is a day old',
    { timeout: gitTestTimeout },
    async () => {
      const w = world();
      let now = new Date('2026-12-16T09:00:00Z');
      const backup = service(w, { now: () => now });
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

      // While an update installs, no run starts.
      await backup.pause();
      await expect(backup.run('manual')).rejects.toThrow(
        /installing an update/,
      );
      backup.resume();
      await backup.stop();
      expect(
        statSync(path.join(w.data, 'backup', 'last-run.json')).isFile(),
      ).toBe(true);
    },
  );

  it('reads the report of an older version: an unpushed run is due again at once', async () => {
    const data = mkdtempSync(path.join(os.tmpdir(), 'agent-ops-backup-'));
    temps.push(data);
    const old = {
      trigger: 'daily',
      startedAt: '2026-12-22T05:00:00.000Z',
      finishedAt: '2026-12-22T05:00:05.000Z',
      bots: 1,
      copied: 1,
      unchanged: 0,
      removed: 0,
      skipped: [],
      skippedTotal: 0,
      commit: 'a'.repeat(40),
      committedFiles: 1,
      push: 'skipped',
      pushMessage: 'Branch main also has 3 commits of your own.',
      error: '',
    };
    const open = () =>
      new BackupService({
        dataDir: data,
        agentSkillsDir: () => 'C:\\agent-skills',
        botsDir: () => 'C:\\bots',
        git: backupGit,
        gh: null,
        daily: true,
        now: () => new Date('2026-12-22T07:00:00.000Z'),
      });
    const file = path.join(data, 'backup', 'last-run.json');
    put(file, JSON.stringify(old));
    expect(await open().due()).toBe(true);
    put(file, JSON.stringify({ ...old, push: 'pushed' }));
    const pushed = open();
    expect(await pushed.due()).toBe(false);
    expect((await pushed.status()).lastRun?.lastReachedAt).toBe(old.finishedAt);
  });
});

describe('backup push account', () => {
  it('asks gh for that account only, ignoring an inherited token', async () => {
    const gh = fakeGh();
    const signal = new AbortController().signal;
    expect(await accountToken(gh, 'backup-owner', signal)).toBe(TOKEN);
    expect(gh.calls).toEqual([
      ['auth', 'token', '--hostname', 'github.com', '--user', 'backup-owner'],
    ]);
    // Not signed in, or an answer that is not a token: no token.
    expect(await accountToken(gh, 'other-owner', signal)).toBe('');
    const junk: GhRunner = () => Promise.resolve('two words\n');
    expect(await accountToken(junk, 'sample-owner', signal)).toBe('');
    // With an env, an inherited token never reaches gh; without, it does.
    const saved = process.env.GH_TOKEN;
    process.env.GH_TOKEN = 'inherited-value';
    try {
      expect(ghEnvironment({}).GH_TOKEN).toBeUndefined();
      expect(ghEnvironment({ GH_TOKEN: TOKEN }).GH_TOKEN).toBe(TOKEN);
      expect(ghEnvironment().GH_TOKEN).toBe('inherited-value');
    } finally {
      if (saved === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = saved;
    }
  });

  it('removes tokens from problems', () => {
    expect(redact(`remote: bad ${TOKEN} here`)).toBe(
      'remote: bad [token removed] here',
    );
    expect(redact('x plain-secret-value y', ['plain-secret-value'])).toBe(
      'x [token removed] y',
    );
    expect(
      problem(
        new Error(
          `Command failed: git push\nfatal: unable to access 'https://x:${TOKEN}@github.com/o/r/'`,
        ),
      ),
    ).not.toContain(TOKEN);
    expect(
      problem(new Error('fatal: denied for abc-not-shaped'), [
        'abc-not-shaped',
      ]),
    ).toBe('denied for [token removed]');
  });

  it.skipIf(!hasGit)(
    'gives git the token from the environment of that one command only',
    async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-ops-cred-'));
      temps.push(dir);
      git(dir, 'init', '-q');
      const push = withCredential('sample-owner', TOKEN, []);
      const helperArgs = push.args.slice(0, 4);
      const out = execFileSync(
        'git',
        ['-C', dir, ...helperArgs, 'credential', 'fill'],
        {
          input: 'protocol=https\nhost=github.com\npath=sample-owner/x.git\n\n',
          encoding: 'utf8',
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...push.env },
        },
      );
      expect(out).toContain('username=sample-owner\n');
      expect(out).toContain(`password=${TOKEN}\n`);
      // Nothing was written to the repository's config.
      expect(
        readFileSync(path.join(dir, '.git', 'config'), 'utf8'),
      ).not.toContain('credential');
    },
  );

  it.skipIf(!hasGit)(
    'never gives the token to another host or to plain http',
    async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-ops-cred-'));
      temps.push(dir);
      git(dir, 'init', '-q');
      const push = withCredential('sample-owner', TOKEN, []);
      const helperArgs = push.args.slice(0, 4);
      const fill = (request: string): string => {
        try {
          return execFileSync(
            'git',
            [
              '-C',
              dir,
              '-c',
              'core.askPass=',
              ...helperArgs,
              'credential',
              'fill',
            ],
            {
              input: request,
              encoding: 'utf8',
              stdio: ['pipe', 'pipe', 'pipe'],
              env: {
                ...process.env,
                GIT_TERMINAL_PROMPT: '0',
                GIT_ASKPASS: '',
                SSH_ASKPASS: '',
                GCM_INTERACTIVE: 'never',
                ...push.env,
              },
            },
          );
        } catch (e) {
          const err = e as { stdout?: string; stderr?: string };
          return `${err.stdout ?? ''}${err.stderr ?? ''}`;
        }
      };
      for (const request of [
        'protocol=https\nhost=github.com.example.test\n\n',
        'protocol=https\nhost=example.test\n\n',
        'protocol=https\nhost=evilgithub.com\n\n',
        'protocol=http\nhost=github.com\n\n',
        'protocol=https\nhost=github.com:8443\n\n',
      ])
        expect(fill(request)).not.toContain(TOKEN);
      // The same request shape for https://github.com still gets it.
      expect(fill('protocol=https\nhost=GitHub.com\n\n')).toContain(
        `password=${TOKEN}\n`,
      );
    },
  );
});

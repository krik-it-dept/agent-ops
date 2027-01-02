// The configured backup repository: parsing, the push to its own URL (never
// origin, never forced), the hidden pushed ref, Check, Sign in and the copy
// that a skipped memory file keeps. Every repository here is a temp folder;
// the backup repository's github.com URL is mapped to a local bare repo by
// the git runner, and gh is a fake. Nothing reaches GitHub.

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  defaultConfig,
  parseConfig,
  serializeConfig,
  validateConfig,
} from '../settings/config';
import type { GitRunner } from '../plans/git';
import { copyBotMemory } from './copy';
import { contentProblem } from './rules';
import {
  activeAccount,
  backupGit,
  GH_LOGIN_ARGS,
  loginCommand,
  loginEnvironment,
  PUSH_CREDENTIAL_HELPER,
  PUSH_TOKEN_VARIABLE,
  PUSH_USER_VARIABLE,
  pushedRef,
  remoteTip,
  rewriteProblem,
  targetPushCommand,
  type GhLogin,
  type GhRunner,
  type PushTarget,
} from './git';
import { BackupService } from './service';
import {
  checkTarget,
  DEFAULT_BRANCH,
  NO_TARGET,
  parseRepo,
  pushAccount,
  readTarget,
  repoUrl,
  validBranch,
  validLogin,
  type BackupTargetSetting,
} from './target';

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
})();
const gitTestTimeout = 60_000;
/** Token-shaped test value; not a real credential. */
const TOKEN = 'gho_' + 'B'.repeat(36);
const BACKUP = 'backup-owner/backup-repo';
const BACKUP_URL = 'https://github.com/backup-owner/backup-repo.git';

const temps: string[] = [];
const services: BackupService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.stop()));
  for (const dir of temps.splice(0))
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}, gitTestTimeout);

function put(file: string, text: string) {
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
      '-c',
      'user.name=Backup Test',
      '-c',
      'user.email=backup@example.invalid',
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
  /** origin, a local bare repo, or '' when the repo has no origin. */
  origin: string;
  /** The bare repo that stands in for github.com/backup-owner/backup-repo. */
  backup: string;
  head(): string;
}

function world(options: { origin?: boolean } = {}): World {
  const base = realpathSync.native(
    mkdtempSync(path.join(os.tmpdir(), 'agent-ops-target-')),
  );
  temps.push(base);
  const top = path.join(base, 'repo');
  const skills = path.join(top, 'agent-skills');
  const bots = path.join(base, 'home', '.orca', 'bots');
  const backup = path.join(base, 'backup.git');
  put(path.join(skills, 'README.md'), '# agent-skills\n');
  git(base, 'init', '-q', '--bare', backup);
  git(top, 'init', '-q', '-b', 'main');
  git(top, 'config', 'user.name', 'Backup Test');
  git(top, 'config', 'user.email', 'backup@example.invalid');
  git(top, 'add', '.');
  git(top, 'commit', '-q', '-m', 'Start');
  let origin = '';
  if (options.origin !== false) {
    origin = path.join(base, 'origin.git');
    git(base, 'init', '-q', '--bare', origin);
    git(top, 'remote', 'add', 'origin', origin);
    git(top, 'push', '-q', '-u', 'origin', 'HEAD');
  }
  put(path.join(bots, 'alpha', 'MEMORY.md'), '- Owner likes short reports.\n');
  return {
    top,
    skills,
    bots,
    data: path.join(base, 'data'),
    origin,
    backup,
    head: () => git(top, 'rev-parse', 'HEAD').trim(),
  };
}

/**
 * The real git runner, with the backup repository's github.com URL mapped to
 * the local bare repo, and origin reported as a GitHub https URL.
 */
function runnerFor(w: World) {
  const calls: (readonly string[])[] = [];
  const envs: (Readonly<Record<string, string>> | undefined)[] = [];
  const runner: GitRunner = (dir, args, signal, env) => {
    calls.push(args);
    envs.push(env);
    if (args.includes('get-url'))
      return w.origin
        ? Promise.resolve('https://github.com/origin-owner/agent-ops.git\n')
        : Promise.reject(new Error("error: No such remote 'origin'"));
    const mapped = args.map((a) => (a === BACKUP_URL ? w.backup : a));
    return backupGit(dir, mapped, signal, env);
  };
  return Object.assign(runner, { calls, envs });
}

const ACCESS = {
  full_name: BACKUP,
  private: true,
  visibility: 'private',
  permissions: { admin: true, push: true, pull: true },
};

/** A fake gh: tokens per account, an answer for `api`, and `auth status`. */
function fakeGh(
  options: {
    tokens?: Record<string, string>;
    api?: unknown;
    active?: () => string;
    onSwitch?: (user: string) => void;
  } = {},
) {
  const calls: string[][] = [];
  const envs: (Readonly<Record<string, string>> | undefined)[] = [];
  const tokens = options.tokens ?? { 'backup-owner': TOKEN };
  const gh: GhRunner = (args, _signal, env) => {
    calls.push([...args]);
    envs.push(env);
    if (args[0] === 'auth' && args[1] === 'token') {
      const token = tokens[args[args.indexOf('--user') + 1] ?? ''];
      return token
        ? Promise.resolve(token + '\n')
        : Promise.reject(new Error('no oauth token found'));
    }
    if (args[0] === 'auth' && args[1] === 'status') {
      const active = options.active?.() ?? '';
      return Promise.resolve(
        JSON.stringify({
          hosts: {
            'github.com': [
              { login: 'first-account', active: active === 'first-account' },
              { login: 'backup-owner', active: active === 'backup-owner' },
            ],
          },
        }),
      );
    }
    if (args[0] === 'auth' && args[1] === 'switch') {
      options.onSwitch?.(args[args.indexOf('--user') + 1] ?? '');
      return Promise.resolve('');
    }
    const answer = options.api ?? ACCESS;
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(JSON.stringify(answer));
  };
  return Object.assign(gh, { calls, envs });
}

function service(
  w: World,
  gh: GhRunner,
  runner: GitRunner,
  setting: BackupTargetSetting = {
    repo: BACKUP,
    branch: '',
    signInAs: '',
  },
  extra: Partial<ConstructorParameters<typeof BackupService>[0]> = {},
) {
  let saved = setting;
  const backup = new BackupService({
    dataDir: w.data,
    agentSkillsDir: () => w.skills,
    botsDir: () => w.bots,
    git: runner,
    gh,
    daily: false,
    target: () => saved,
    saveTarget: (next) => {
      saved = next;
      return Promise.resolve();
    },
    ...extra,
  });
  services.push(backup);
  return backup;
}

const bareHas = (bare: string, branch: string) =>
  git(bare, 'for-each-ref', `refs/heads/${branch}`) !== '';

describe('backup repository setting', () => {
  it('reads owner/name and https github.com URLs only', () => {
    expect(parseRepo('backup-owner/backup-repo')).toEqual({
      owner: 'backup-owner',
      name: 'backup-repo',
    });
    for (const url of [
      'https://github.com/backup-owner/backup-repo',
      'https://github.com/backup-owner/backup-repo.git',
      'https://github.com/backup-owner/backup-repo/',
      ' HTTPS://GitHub.com/backup-owner/backup-repo.git ',
    ])
      expect(parseRepo(url)).toEqual({
        owner: 'backup-owner',
        name: 'backup-repo',
      });
    expect(parseRepo('Some-Org/.github')).toEqual({
      owner: 'Some-Org',
      name: '.github',
    });
  });

  it('refuses other hosts, protocols, user info and bad names', () => {
    for (const bad of [
      '',
      'backup-owner',
      'backup-owner/backup-repo/extra',
      'http://github.com/backup-owner/backup-repo',
      'git@github.com:backup-owner/backup-repo.git',
      'ssh://git@github.com/backup-owner/backup-repo.git',
      'https://gitlab.com/backup-owner/backup-repo',
      'https://github.com.evil.test/backup-owner/backup-repo',
      'https://evil.test/github.com/backup-owner/backup-repo',
      'https://user@github.com/backup-owner/backup-repo',
      'https://user:pw@github.com/backup-owner/backup-repo',
      'https://github.com:443/backup-owner/backup-repo',
      'https://github.com/backup-owner/backup-repo?x=1',
      'https://github.com/backup-owner/backup-repo#x',
      '-owner/repo',
      'owner-/repo',
      'own--er/repo',
      'a'.repeat(40) + '/repo',
      'owner/' + 'r'.repeat(101),
      'owner/..',
      'owner/.',
      'owner/-repo',
      'owner/re po',
      'owner/re;po',
      'owner/repo.git.git',
      'own_er/repo',
      'owner/repo\n',
    ])
      expect(parseRepo(bad), bad).toBeNull();
    expect(validLogin('a'.repeat(39))).toBe(true);
    expect(validLogin('a'.repeat(40))).toBe(false);
  });

  it('checks branch names like git', () => {
    for (const ok of ['main', 'backup/daily', 'release-1.2', 'a_b'])
      expect(validBranch(ok), ok).toBe(true);
    for (const bad of [
      '',
      '-main',
      '/main',
      'main/',
      'main.',
      'a..b',
      'a//b',
      'HEAD',
      '.hidden',
      'a/.b',
      'x.lock',
      'a b',
      'a~1',
      'a^b',
      'a:b',
      'a@{1}',
      '+main',
    ])
      expect(validBranch(bad), bad).toBe(false);
  });

  it('stores owner/name, drops a sign-in account equal to the owner, and keeps bad saved values out', () => {
    expect(
      checkTarget({
        repo: 'https://github.com/backup-owner/backup-repo.git',
        branch: ' backup ',
        signInAs: 'Backup-Owner',
      }),
    ).toEqual({ repo: BACKUP, branch: 'backup', signInAs: '' });
    expect(
      checkTarget({ repo: 'some-org/vault', branch: '', signInAs: 'person' }),
    ).toEqual({ repo: 'some-org/vault', branch: '', signInAs: 'person' });
    expect(checkTarget({ repo: '', branch: '', signInAs: '' })).toEqual(
      NO_TARGET,
    );
    expect(() =>
      checkTarget({ repo: 'gitlab.com/x', branch: '', signInAs: '' }),
    ).toThrow(/owner\/name/);
    expect(() =>
      checkTarget({ repo: BACKUP, branch: 'a..b', signInAs: '' }),
    ).toThrow(/branch/);
    expect(() =>
      checkTarget({ repo: BACKUP, branch: '', signInAs: 'bad name' }),
    ).toThrow(/account/);
    expect(() =>
      checkTarget({ repo: '', branch: 'main', signInAs: '' }),
    ).toThrow(/first/);
    expect(readTarget({ repo: 'https://evil.test/a/b' })).toEqual(NO_TARGET);
    expect(readTarget('x')).toEqual(NO_TARGET);
    expect(pushAccount({ repo: BACKUP, branch: '', signInAs: '' })).toBe(
      'backup-owner',
    );
    expect(
      pushAccount({ repo: 'some-org/vault', branch: '', signInAs: 'person' }),
    ).toBe('person');
    expect(repoUrl({ owner: 'o', name: 'r' })).toBe(
      'https://github.com/o/r.git',
    );
  });

  it('round-trips in config.json and never makes settings unreadable', () => {
    const config = defaultConfig();
    expect(serializeConfig(config)).not.toContain('backupTarget');
    config.backupTarget = { repo: BACKUP, branch: 'backup', signInAs: '' };
    const text = serializeConfig(config);
    expect(JSON.parse(text).backupTarget).toEqual({
      repo: BACKUP,
      branch: 'backup',
    });
    const back = parseConfig(text);
    expect(back.backupTarget).toEqual(config.backupTarget);
    expect(back.extra).not.toHaveProperty('backupTarget');
    expect(validateConfig(back)).toBe('');
    const bad = parseConfig(
      JSON.stringify({ version: 1, backupTarget: { repo: 'evil.test/x/y' } }),
    );
    expect(bad.backupTarget).toEqual(NO_TARGET);
    expect(validateConfig(bad)).toBe('');
    const tampered = defaultConfig();
    tampered.backupTarget = { repo: 'x', branch: '', signInAs: '' };
    expect(validateConfig(tampered)).toContain('backup repository');
  });
});

describe('push command to the backup repository', () => {
  const target: PushTarget = {
    repo: { owner: 'backup-owner', name: 'backup-repo' },
    branch: 'main',
    account: 'backup-owner',
  };

  it('names the repo URL and branch, never origin or force, and keeps the token out of argv', () => {
    const push = targetPushCommand(target, TOKEN, 'c'.repeat(40));
    expect(push.args).toEqual([
      '-c',
      'credential.helper=',
      '-c',
      `credential.helper=${PUSH_CREDENTIAL_HELPER}`,
      'push',
      '--quiet',
      '--no-follow-tags',
      '--recurse-submodules=no',
      BACKUP_URL,
      `${'c'.repeat(40)}:refs/heads/main`,
    ]);
    expect(push.args).not.toContain('origin');
    expect(push.args.join(' ')).not.toMatch(/--force|--mirror|\s\+|-f\b/);
    expect(push.args.join(' ')).not.toContain(TOKEN);
    expect(push.env).toEqual({
      [PUSH_USER_VARIABLE]: 'backup-owner',
      [PUSH_TOKEN_VARIABLE]: TOKEN,
    });
  });

  it('keeps one hidden pushed ref per repository and branch', () => {
    const ref = pushedRef(target);
    expect(ref).toMatch(/^refs\/agent-ops\/backup-pushed\/[0-9a-f]{16}$/);
    expect(pushedRef({ ...target, branch: 'other' })).not.toBe(ref);
    expect(
      pushedRef({
        ...target,
        repo: { owner: 'Backup-Owner', name: 'Backup-Repo' },
      }),
    ).toBe(ref);
  });

  it('refuses git settings that would rewrite the backup URL', () => {
    expect(rewriteProblem('', BACKUP_URL)).toBe('');
    expect(
      rewriteProblem(
        'url.git@gitlab.com:.insteadof https://github.com/\n',
        BACKUP_URL,
      ),
    ).toContain('rewrite https://github.com/');
    expect(
      rewriteProblem(
        'url.https://evil.test/.pushinsteadof https://github.com/backup-owner\n',
        BACKUP_URL,
      ),
    ).toContain('Nothing was pushed');
    expect(
      rewriteProblem(
        'url.https://mirror.test/.insteadof https://gitlab.com/\n',
        BACKUP_URL,
      ),
    ).toBe('');
  });
});

describe('remote tip', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  it('reads only the exact branch ref, never a branch that ends with it', () => {
    // ls-remote lists every ref whose tail matches the pattern.
    const both = `${a}\trefs/heads/main\n${b}\trefs/heads/x/refs/heads/main\n`;
    expect(remoteTip(both, 'refs/heads/main')).toBe(a);
    const decoy = `${b}\trefs/heads/x/refs/heads/main\n`;
    expect(remoteTip(decoy, 'refs/heads/main')).toBe('');
    expect(remoteTip(`${b}\trefs/heads/main\r\n`, 'refs/heads/main')).toBe(b);
    expect(remoteTip('', 'refs/heads/main')).toBe('');
  });
});

describe('sign in', () => {
  it('opens a fixed gh auth login in its own window', () => {
    expect(GH_LOGIN_ARGS).toEqual([
      'auth',
      'login',
      '--hostname',
      'github.com',
      '--web',
      '--git-protocol',
      'https',
    ]);
    const command = loginCommand('C:\\Windows');
    expect(command.file).toBe(path.join('C:\\Windows', 'System32', 'cmd.exe'));
    expect(command.args).toEqual([
      '/d',
      '/c',
      'start "Sign in to GitHub for Agent Ops backup" /wait gh auth login --hostname github.com --web --git-protocol https',
    ]);
    expect(command.args.join(' ')).not.toMatch(/--with-token|token\s/);
  });

  it('gives the window no inherited token, host override or prompt block', () => {
    const keys = [
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'GH_HOST',
      'GH_REPO',
      'GH_PROMPT_DISABLED',
    ];
    const saved = keys.map((k) => process.env[k]);
    for (const k of keys) process.env[k] = 'x';
    try {
      const env = loginEnvironment();
      for (const k of keys) expect(env[k]).toBeUndefined();
      expect(env.PATH ?? env.Path).toBeDefined();
    } finally {
      keys.forEach((k, i) => {
        if (saved[i] === undefined) delete process.env[k];
        else process.env[k] = saved[i];
      });
    }
  });

  it('reads the active account from gh auth status', async () => {
    const gh = fakeGh({ active: () => 'first-account' });
    expect(await activeAccount(gh, new AbortController().signal)).toBe(
      'first-account',
    );
    expect(gh.calls[0]).toEqual([
      'auth',
      'status',
      '--hostname',
      'github.com',
      '--json',
      'hosts',
    ]);
    // Inherited tokens are dropped for the status call.
    expect(gh.envs[0]).toEqual({});
    const broken: GhRunner = () => Promise.reject(new Error('no gh'));
    expect(await activeAccount(broken, new AbortController().signal)).toBe('');
  });

  it('switches gh back to the account that was active before', async () => {
    const w = world();
    let active = 'first-account';
    const gh = fakeGh({
      active: () => active,
      onSwitch: (user) => (active = user),
    });
    const login: GhLogin = () => {
      active = 'backup-owner';
      return Promise.resolve(0);
    };
    const backup = service(w, gh, runnerFor(w), undefined, { ghLogin: login });
    const result = await backup.signIn();
    expect(result.account).toBe('backup-owner');
    expect(result.restored).toBe('first-account');
    expect(result.message).toContain('Signed in to gh as backup-owner');
    expect(result.message).toContain('first-account again');
    expect(active).toBe('first-account');
    expect(gh.calls).toContainEqual([
      'auth',
      'switch',
      '--hostname',
      'github.com',
      '--user',
      'first-account',
    ]);
    // gh never sees a token argument; Agent Ops never asks for one here.
    expect(gh.calls.flat()).not.toContain('--show-token');
    expect(gh.calls.some((c) => c[1] === 'token')).toBe(false);
  });

  it('does not switch when the active account did not change or the sign-in was closed', async () => {
    const w = world();
    const gh = fakeGh({ active: () => 'first-account' });
    const backup = service(w, gh, runnerFor(w), undefined, {
      ghLogin: () => Promise.resolve(1),
    });
    const result = await backup.signIn();
    expect(result.restored).toBe('');
    expect(result.account).toBe('');
    expect(result.message).toContain('closed before the sign-in finished');
    expect(gh.calls.some((c) => c[1] === 'switch')).toBe(false);
  });

  it('is off without a sign-in runner', async () => {
    const w = world();
    await expect(service(w, fakeGh(), runnerFor(w)).signIn()).rejects.toThrow(
      /installed app/,
    );
  });
});

describe('check', () => {
  it('reports signed in, found, private and push access for the account', async () => {
    const w = world();
    const gh = fakeGh();
    const check = await service(w, gh, runnerFor(w)).check();
    expect(check).toMatchObject({
      repo: BACKUP,
      account: 'backup-owner',
      signedIn: true,
      repoFound: true,
      private: true,
      push: true,
    });
    expect(check.message).toContain('Ready');
    expect(gh.calls).toContainEqual(['api', 'repos/backup-owner/backup-repo']);
    expect(gh.envs[gh.calls.findIndex((c) => c[0] === 'api')]).toEqual({
      GH_TOKEN: TOKEN,
    });
    expect(JSON.stringify(check)).not.toContain(TOKEN);
  });

  it('says what is missing', async () => {
    const w = world();
    const signedOut = await service(
      w,
      fakeGh({ tokens: {} }),
      runnerFor(w),
    ).check();
    expect(signedOut.signedIn).toBe(false);
    expect(signedOut.repoFound).toBeNull();
    expect(signedOut.message).toContain('Click Sign in');

    const missing = await service(
      w,
      fakeGh({ api: new Error('gh: Not Found (HTTP 404)') }),
      runnerFor(w),
    ).check();
    expect(missing).toMatchObject({ signedIn: true, repoFound: false });
    expect(missing.message).toContain('cannot see');

    const open = await service(
      w,
      fakeGh({ api: { ...ACCESS, private: false, visibility: 'public' } }),
      runnerFor(w),
    ).check();
    expect(open).toMatchObject({ repoFound: true, private: false });
    expect(open.message).toContain('not private');

    const readOnly = await service(
      w,
      fakeGh({ api: { ...ACCESS, permissions: { push: false } } }),
      runnerFor(w),
    ).check();
    expect(readOnly).toMatchObject({ private: true, push: false });

    const unset = await service(w, fakeGh(), runnerFor(w), {
      ...NO_TARGET,
    }).check();
    expect(unset.message).toContain('Set the backup repository first');
  });
});

describe(
  'backup to the configured repository',
  { timeout: gitTestTimeout },
  () => {
    it.skipIf(!hasGit)(
      'works without an origin, on the branch in Settings or the default one',
      async () => {
        const w = world({ origin: false });
        const own = await service(w, fakeGh(), runnerFor(w), {
          repo: BACKUP,
          branch: 'pc/backup',
          signInAs: '',
        }).run('manual');
        expect(own.push).toBe('pushed');
        expect(own.pushMessage).toBe(
          `Pushed to ${BACKUP} branch pc/backup (private) as backup-owner.`,
        );
        expect(bareHas(w.backup, 'pc/backup')).toBe(true);
        expect(bareHas(w.backup, DEFAULT_BRANCH)).toBe(false);
        const usual = await service(w, fakeGh(), runnerFor(w)).run('manual');
        expect(usual.push).toBe('pushed');
        expect(bareHas(w.backup, DEFAULT_BRANCH)).toBe(true);
        expect(bareHas(w.backup, 'main')).toBe(false);
      },
    );

    it.skipIf(!hasGit)(
      'never falls back to origin when no backup repository is set',
      async () => {
        const w = world();
        const before = git(w.origin, 'for-each-ref');
        const runner = runnerFor(w);
        const gh = fakeGh({ tokens: { 'origin-owner': TOKEN } });
        const backup = service(w, gh, runner, { ...NO_TARGET });
        const run = await backup.run('manual');
        expect(run.push).toBe('skipped');
        expect(run.error).toContain('No backup repository is set');
        expect(git(w.origin, 'for-each-ref')).toBe(before);
        expect(runner.calls.some((a) => a.includes('push'))).toBe(false);
        // The form offers origin, for the owner to confirm.
        const status = await backup.status();
        expect(status.problem).toContain('No backup repository is set');
        expect(status.target).toMatchObject({
          repo: '',
          account: '',
          suggested: 'origin-owner/agent-ops',
          defaultBranch: DEFAULT_BRANCH,
          editable: true,
        });
      },
    );

    it.skipIf(!hasGit)('saves the setting through setTarget', async () => {
      const w = world();
      const backup = service(w, fakeGh(), runnerFor(w), { ...NO_TARGET });
      const status = await backup.setTarget({
        repo: 'https://github.com/backup-owner/backup-repo',
        branch: '',
        signInAs: '',
      });
      expect(status.target).toMatchObject({
        repo: BACKUP,
        account: 'backup-owner',
        suggested: '',
      });
      await expect(
        backup.setTarget({ repo: 'evil.test/a/b', branch: '', signInAs: '' }),
      ).rejects.toThrow(/owner\/name/);
    });
  },
);

describe('a skipped memory file keeps its copy', () => {
  it('keeps the last good copy and reports it, and still removes a deleted source', async () => {
    const base = realpathSync.native(
      mkdtempSync(path.join(os.tmpdir(), 'agent-ops-keep-')),
    );
    temps.push(base);
    const bots = path.join(base, 'bots');
    const skills = path.join(base, 'agent-skills');
    mkdirSync(skills, { recursive: true });
    const memory = path.join(bots, 'alpha', 'MEMORY.md');
    put(memory, '- Owner likes short reports.\n');
    put(path.join(bots, 'alpha', 'memory', 'a.md'), 'A\n');
    put(path.join(bots, 'alpha', 'memory', 'b.md'), 'B\n');
    const signal = new AbortController().signal;
    const own = { tip: '', known: false };
    await copyBotMemory(bots, skills, own, '', signal);
    const copy = path.join(skills, 'bots', 'alpha', 'memory-copy', 'MEMORY.md');
    expect(readFileSync(copy, 'utf8')).toBe('- Owner likes short reports.\n');

    // A line now looks like a secret: skipped, but the old copy stays.
    const keyLine = '- Key: wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    expect(contentProblem(Buffer.from(keyLine))).toBe('possible secret');
    put(memory, `- Owner likes short reports.\n${keyLine}\n`);
    const second = await copyBotMemory(bots, skills, own, '', signal);
    expect(second.removed).toBe(0);
    expect(second.skipped).toEqual([
      { path: 'alpha/MEMORY.md', reason: 'possible secret', keptCopy: true },
    ]);
    expect(readFileSync(copy, 'utf8')).toBe('- Owner likes short reports.\n');

    // A file whose source is really gone is still removed.
    await rm(path.join(bots, 'alpha', 'memory', 'b.md'));
    const third = await copyBotMemory(bots, skills, own, '', signal);
    expect(third.removed).toBe(1);
    expect(existsSync(copy)).toBe(true);
    expect(
      existsSync(
        path.join(skills, 'bots', 'alpha', 'memory-copy', 'memory', 'b.md'),
      ),
    ).toBe(false);

    // A new file that is skipped has no copy to keep.
    put(
      path.join(bots, 'alpha', 'memory', 'c.md'),
      `token: ${'Ab1'.repeat(8)}\n`,
    );
    const fourth = await copyBotMemory(bots, skills, own, '', signal);
    expect(fourth.skipped).toContainEqual({
      path: 'alpha/memory/c.md',
      reason: 'possible secret',
    });
  });
});

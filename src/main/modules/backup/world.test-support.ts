// A world for backup tests: its own repository, bare remotes and bot folders
// in a temp folder, and a fake `gh`. The backup repository's github.com URL is
// mapped to a local bare repo by the git runner. Nothing here reads real bot
// folders, the real private repo or GitHub.

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect } from 'vitest';
import type { GitRunner } from '../plans/git';
import { backupGit, pushedRef, type GhRunner } from './git';
import { BackupService } from './service';
import { DEFAULT_BRANCH, NO_TARGET, type BackupTargetSetting } from './target';

// A fake key with the shape of a real one; never a real secret.
export const CANARY = 'sk-ant-api03-CANARYcanary0123456789abcdefGHIJ';

export const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
})();

// These integration cases launch many real Git processes, including local pushes.
export const gitTestTimeout = 60_000;
export const temps: string[] = [];
export const backups: BackupService[] = [];
afterEach(async () => {
  // Vitest can enter teardown before a timed-out test's backup has finished.
  await Promise.all(backups.splice(0).map((backup) => backup.stop()));
  for (const dir of temps.splice(0))
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}, gitTestTimeout);

export function trackedBackup(
  options: ConstructorParameters<typeof BackupService>[0],
) {
  const backup = new BackupService(options);
  backups.push(backup);
  return backup;
}

export function put(file: string, text: string | Buffer) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Test git calls bring their own identity: a clone or a build server has none. */
export function git(dir: string, ...args: string[]): string {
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

export interface World {
  base: string;
  top: string;
  skills: string;
  bots: string;
  data: string;
  /** origin: the owner's own remote. The backup must never touch it. */
  origin: string;
  /** The bare repo that stands in for github.com/backup-owner/backup-repo. */
  backup: string;
  head(): string;
}

/**
 * The private repo: app/ and agent-skills/ under one root with a bare origin,
 * a separate bare backup repository, plus a home folder with two bots and
 * every file the backup must leave alone.
 */
export function world(): World {
  const base = realpathSync.native(
    mkdtempSync(path.join(os.tmpdir(), 'agent-ops-backup-')),
  );
  temps.push(base);
  const top = path.join(base, 'repo');
  const skills = path.join(top, 'agent-skills');
  const bots = path.join(base, 'home', '.orca', 'bots');
  const data = path.join(base, 'data');
  const origin = path.join(base, 'origin.git');
  const backup = path.join(base, 'backup.git');
  put(path.join(top, 'app', 'README.md'), '# app\n');
  put(path.join(skills, 'README.md'), '# agent-skills\n');
  put(path.join(skills, 'rules', 'review.md'), '# Review\n');
  git(base, 'init', '-q', '--bare', origin);
  git(base, 'init', '-q', '--bare', backup);
  git(top, 'init', '-q', '-b', 'main');
  git(top, 'config', 'user.name', 'Backup Test');
  git(top, 'config', 'user.email', 'backup@example.invalid');
  git(top, 'add', '.');
  git(top, 'commit', '-q', '-m', 'Start');
  git(top, 'remote', 'add', 'origin', origin);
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
    base,
    top,
    skills,
    bots,
    data,
    origin,
    backup,
    head: () => git(top, 'rev-parse', 'HEAD').trim(),
  };
}

export const URL = 'https://github.com/backup-owner/backup-repo.git';
export const REF = `refs/heads/${DEFAULT_BRANCH}`;
/** Token-shaped test value; not a real credential. */
export const TOKEN = 'gho_' + 'T'.repeat(36);

export type Env = Readonly<Record<string, string>> | undefined;

/**
 * The real git runner, with the backup repository's github.com URL mapped to
 * the local bare repo. `before` runs ahead of each call and may throw.
 */
export function mapped(
  w: World,
  before: (args: readonly string[], env: Env) => void = () => {},
): GitRunner & { calls: (readonly string[])[]; envs: Env[] } {
  const calls: (readonly string[])[] = [];
  const envs: Env[] = [];
  const runner: GitRunner = async (dir, args, signal, env) => {
    calls.push(args);
    envs.push(env);
    before(args, env);
    return backupGit(
      dir,
      args.map((a) => (a === URL ? w.backup : a)),
      signal,
      env,
    );
  };
  return Object.assign(runner, { calls, envs });
}

export const PRIVATE = {
  full_name: 'backup-owner/backup-repo',
  private: true,
  visibility: 'private',
  permissions: { push: true },
};

/** A fake gh for the account backup-owner; `answer` is GitHub's word on the repo. */
export function fakeGh(
  answer: unknown = PRIVATE,
  signedIn = true,
): GhRunner & { calls: string[][]; envs: Env[] } {
  const calls: string[][] = [];
  const envs: Env[] = [];
  const gh: GhRunner = (args, _signal, env) => {
    calls.push([...args]);
    envs.push(env);
    if (args[0] === 'auth')
      return signedIn && args.at(-1) === 'backup-owner'
        ? Promise.resolve(TOKEN + '\n')
        : Promise.reject(new Error('no oauth token found'));
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(JSON.stringify(answer));
  };
  return Object.assign(gh, { calls, envs });
}

export function service(
  w: World,
  options: {
    gh?: GhRunner;
    git?: GitRunner;
    now?: () => Date;
    target?: Partial<BackupTargetSetting>;
    data?: string;
    bots?: string;
    log?: (category: string, error?: unknown) => void;
    changed?: () => void;
  } = {},
) {
  return trackedBackup({
    dataDir: options.data ?? w.data,
    agentSkillsDir: () => w.skills,
    botsDir: () => options.bots ?? w.bots,
    git: options.git ?? mapped(w),
    gh: options.gh ?? fakeGh(),
    daily: true,
    target: () => ({
      ...NO_TARGET,
      repo: 'backup-owner/backup-repo',
      ...options.target,
    }),
    ...(options.now ? { now: options.now } : {}),
    ...(options.log ? { log: options.log } : {}),
    ...(options.changed ? { changed: options.changed } : {}),
  });
}

/** The backup branch's newest commit in the backup repository, or ''. */
export const tip = (w: World, ref = REF) =>
  git(w.backup, 'for-each-ref', '--format=%(objectname)', ref).trim();
/** Every file on the backup branch, without the agent-skills/ prefix. */
export const saved = (w: World) =>
  git(w.backup, 'ls-tree', '-r', '-z', '--name-only', REF)
    .split('\0')
    .filter(Boolean)
    .map((f) => {
      expect(f.startsWith('agent-skills/')).toBe(true);
      return f.slice('agent-skills/'.length);
    })
    .sort();
export const read = (w: World, file: string) =>
  git(w.backup, 'show', `${REF}:agent-skills/${file}`);
export const subjects = (w: World) =>
  git(w.backup, 'log', '--format=%s', REF).split('\n').filter(Boolean);
/** The folder of bot memory copies the backup keeps in its own data folder. */
export const mirror = (w: World) =>
  path.join(
    w.data,
    'backup',
    'memory',
    path.basename(
      pushedRef({
        repo: { owner: 'backup-owner', name: 'backup-repo' },
        branch: DEFAULT_BRANCH,
        account: 'backup-owner',
      }),
    ),
    'bots',
  );

/** Everything of the owner's a backup must leave exactly as it was. */
export const owners = (w: World) => ({
  head: readFileSync(path.join(w.top, '.git', 'HEAD'), 'utf8'),
  index: readFileSync(path.join(w.top, '.git', 'index')).toString('base64'),
  refs: git(
    w.top,
    'for-each-ref',
    '--format=%(refname) %(objectname)',
    'refs/heads',
    'refs/remotes',
    'refs/tags',
  ),
  origin: git(w.origin, 'for-each-ref'),
  fetchHead: existsSync(path.join(w.top, '.git', 'FETCH_HEAD')),
  config: readFileSync(path.join(w.top, '.git', 'config'), 'utf8'),
  files: Object.fromEntries(
    allFiles(w.top)
      .filter((f) => !f.startsWith(path.join(w.top, '.git') + path.sep))
      .map((f) => [f, readFileSync(f, 'utf8')]),
  ),
});

export function allFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? allFiles(path.join(dir, e.name))
      : [path.join(dir, e.name)],
  );
}

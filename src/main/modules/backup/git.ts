// The git and gh calls of a backup, with fixed argument lists and no shell.
// Every git call carries the catalog's GIT_SAFE_CONFIG and --literal-pathspecs.
// The repository's own hooks never run: core.hooksPath points at an empty
// folder. The push goes only to the https URL of the repository set in
// Settings > Backup, as that repository's account, never to origin and never
// with force, after `gh api` says the repository is private. The account's
// token goes only into the environment of the child processes that need it.
// What is committed, and on which branch, is in branch.ts.

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { BackupPushState } from '../../../shared/contracts/dto';
import { GIT_SAFE_CONFIG } from '../catalog/git';
import { gitRunner, runGit, type GitRunner } from '../plans/git';
import { repoUrl, slugOf, validLogin, type RepoName } from './target';

/** A commit or push can take longer than a status read. */
export const BACKUP_GIT_TIMEOUT_MS = 120_000;
/** Git Credential Manager may never open a sign-in window during the daily run. */
export const backupGit: GitRunner = gitRunner(8 << 20, BACKUP_GIT_TIMEOUT_MS, {
  GCM_INTERACTIVE: 'never',
});

/**
 * Runs `gh` with a fixed argument list, no shell and a time limit. With `env`
 * the call ignores any token the app itself inherited and adds `env` (a
 * GH_TOKEN for one account) to that one gh process only.
 */
export type GhRunner = (
  args: readonly string[],
  signal: AbortSignal,
  env?: Readonly<Record<string, string>>,
) => Promise<string>;
export const GH_TIMEOUT_MS = 30_000;
/** Variables through which gh takes a token instead of its signed-in accounts. */
const TOKEN_VARIABLES =
  /^(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$/i;
/** gh without variables that point it at another host or repo; the repo is named in full. */
export function ghEnvironment(
  extra?: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (
      !/^(?:GH_HOST|GH_REPO)$/i.test(key) &&
      !(extra && TOKEN_VARIABLES.test(key))
    )
      env[key] = value;
  return { ...env, ...extra, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' };
}
export const ghRunner: GhRunner = (args, signal, extra) =>
  new Promise((resolve, reject) => {
    execFile(
      'gh',
      [...args],
      {
        signal,
        timeout: GH_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 1 << 20,
        env: ghEnvironment(extra),
      },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });

/** Settings on every backup git call, on top of the catalog's. */
export const BACKUP_GIT_CONFIG = [
  ...GIT_SAFE_CONFIG,
  '-c',
  'commit.gpgSign=false',
  // No cleanup of the owner's repository starts from a backup.
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
  // A renamed or moved repository is never followed to its new place, and no
  // sign-in from the owner's git settings is sent along.
  '-c',
  'http.followRedirects=false',
  '-c',
  'http.https://github.com/.extraHeader=',
  '--literal-pathspecs',
] as const;

export class BackupGit {
  /**
   * `hooksDir` is an empty folder given as core.hooksPath, so no repository
   * hook runs. `signal` stops reads; a write (`write()`) is never killed
   * halfway, so it cannot leave index.lock behind; its time limit still holds.
   */
  constructor(
    private readonly runner: GitRunner,
    readonly dir: string,
    private readonly signal: AbortSignal,
    private readonly hooksDir: string,
  ) {}
  /** The same runner in another folder; pathspecs are relative to it. */
  at(dir: string): BackupGit {
    return new BackupGit(this.runner, dir, this.signal, this.hooksDir);
  }
  private call(
    args: readonly string[],
    timeout: number,
    signal?: AbortSignal,
    env?: Readonly<Record<string, string>>,
  ) {
    return runGit(
      this.runner,
      this.dir,
      [...BACKUP_GIT_CONFIG, '-c', `core.hooksPath=${this.hooksDir}`, ...args],
      signal,
      timeout,
      env,
    );
  }
  run(
    args: readonly string[],
    timeout = BACKUP_GIT_TIMEOUT_MS,
    env?: Readonly<Record<string, string>>,
  ) {
    return this.call(args, timeout, this.signal, env);
  }
  write(
    args: readonly string[],
    timeout = BACKUP_GIT_TIMEOUT_MS,
    env?: Readonly<Record<string, string>>,
  ) {
    return this.call(args, timeout, undefined, env);
  }
}

/** GitHub token shapes (classic, fine-grained, app and OAuth tokens). */
const TOKEN_SHAPE =
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g;

/** `text` with every GitHub-token-shaped run and each of `secrets` replaced. */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets)
    if (secret) out = out.split(secret).join('[token removed]');
  return out.replace(TOKEN_SHAPE, '[token removed]');
}

/** A short plain sentence from a failed git or gh call, with no token in it. */
export function problem(
  error: unknown,
  secrets: readonly string[] = [],
): string {
  const text = redact(
    error instanceof Error ? error.message : String(error),
    secrets,
  );
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^Command failed:/.test(l));
  const line =
    lines.find((l) => /^(?:fatal|error|remote|ERROR|!)/.test(l)) ??
    lines[0] ??
    'unknown error';
  return redact(
    line.replace(/^(?:fatal|error):\s*/i, '').slice(0, 300),
    secrets,
  );
}

const comparable = (path: string) =>
  path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * The repository of the agent-skills folder. Its root must be that folder or
 * the folder just above it (the one private repo), as for the catalog.
 * `scope` is the folder relative to the root, '.' when they are the same.
 */
export async function findRepo(
  git: BackupGit,
): Promise<{ root: string; scope: string }> {
  const root = (await git.run(['rev-parse', '--show-toplevel'], 10_000))
    .trim()
    .replace(/\\/g, '/');
  if (!root)
    throw new Error('The Agent data folder is not in a git repository.');
  if (comparable(root) === comparable(git.dir)) return { root, scope: '.' };
  if (comparable(root) === comparable(dirname(git.dir)))
    return { root, scope: basename(git.dir) };
  throw new Error(
    'The Agent data folder is inside another git repository, so it is not backed up.',
  );
}

/** Git's marker files for work in progress, with the owner-facing name. */
const IN_PROGRESS: [string, string][] = [
  ['rebase-merge', 'a rebase'],
  ['rebase-apply', 'a rebase'],
  ['MERGE_HEAD', 'a merge'],
  ['CHERRY_PICK_HEAD', 'a cherry-pick'],
  ['REVERT_HEAD', 'a revert'],
  ['BISECT_LOG', 'a bisect'],
];

/** Thrown when the repository is busy with the owner's own git work. */
export class RepositoryBusy extends Error {}

/**
 * Throws RepositoryBusy while a rebase, merge, cherry-pick, revert or bisect
 * is in progress: the files on disk may be half old, half new. The backup
 * itself never touches the owner's branch, so a detached HEAD is fine.
 */
export async function refuseWhileBusy(
  git: BackupGit,
  root: string,
): Promise<void> {
  const paths = (
    await git.run(
      ['rev-parse', ...IN_PROGRESS.flatMap(([name]) => ['--git-path', name])],
      10_000,
    )
  )
    .split(/\r?\n/)
    .map((l) => l.trim());
  for (const [index, [, what]] of IN_PROGRESS.entries()) {
    const path = paths[index];
    if (!path) continue;
    const exists = await fs
      .lstat(resolve(root, path))
      .then(() => true)
      .catch(() => false);
    if (exists)
      throw new RepositoryBusy(
        `The repository is in the middle of ${what}, so nothing was backed up. Finish or abort it; the backup tries again later.`,
      );
  }
}

/** owner/name of a GitHub remote URL, or null for any other host. */
export function githubSlug(url: string): string | null {
  const match =
    /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|ssh:\/\/git@github\.com(?::22)?\/|git@github\.com:)([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    );
  if (!match || match[2] === '.' || match[2] === '..') return null;
  return `${match[1]}/${match[2]}`;
}

/** What a GitHub token may look like; anything else from gh is not used. */
const TOKEN_TEXT = /^[A-Za-z0-9_.-]{20,255}$/;

/**
 * The token gh holds for `owner` on github.com, or '' when that account is not
 * signed in to gh. It never switches gh's active account; a token inherited
 * by the app is ignored, so the answer is gh's own for that account.
 */
export async function accountToken(
  gh: GhRunner,
  owner: string,
  signal: AbortSignal,
): Promise<string> {
  try {
    const out = (
      await gh(
        ['auth', 'token', '--hostname', 'github.com', '--user', owner],
        signal,
        {},
      )
    ).trim();
    return TOKEN_TEXT.test(out) ? out : '';
  } catch {
    signal.throwIfAborted();
    return '';
  }
}

/** Variables that carry the push account to the credential helper below. */
export const PUSH_USER_VARIABLE = 'AGENT_OPS_PUSH_USER';
export const PUSH_TOKEN_VARIABLE = 'AGENT_OPS_PUSH_TOKEN';
/**
 * A credential helper for one git command: it answers `get` from the two
 * variables above and ignores `store` and `erase`. The token is never in
 * git's arguments or config files; it lives only in that child's environment.
 * It answers only when git asks for https on github.com (read from git's
 * request on stdin), so a redirect or a rewritten URL to any other host or
 * protocol never gets the token.
 */
export const PUSH_CREDENTIAL_HELPER = `!f() { test "$1" = get || exit 0; p=; h=; while IFS= read -r l; do case "$l" in protocol=*) p="\${l#protocol=}";; host=*) h="\${l#host=}";; esac; done; case "$p" in [Hh][Tt][Tt][Pp][Ss]) ;; *) exit 0;; esac; case "$h" in [Gg][Ii][Tt][Hh][Uu][Bb].[Cc][Oo][Mm]) ;; *) exit 0;; esac; echo "username=$${PUSH_USER_VARIABLE}"; echo "password=$${PUSH_TOKEN_VARIABLE}"; }; f`;

/**
 * `command` run with the one-command credential helper for `user`. Every
 * configured credential helper (Git Credential Manager, `gh auth
 * git-credential`) is cleared for this one command.
 */
export function withCredential(
  user: string | null,
  token: string,
  command: readonly string[],
): { args: string[]; env?: Record<string, string> } {
  if (!user || !token) return { args: [...command] };
  return {
    args: [
      '-c',
      'credential.helper=',
      '-c',
      `credential.helper=${PUSH_CREDENTIAL_HELPER}`,
      ...command,
    ],
    env: { [PUSH_USER_VARIABLE]: user, [PUSH_TOKEN_VARIABLE]: token },
  };
}

/**
 * The push to the backup repository: its explicit https URL and
 * `<commit>:refs/heads/<branch>`. Never HEAD or a branch of the owner's, and
 * never --force, --mirror or a `+` refspec, so GitHub refuses anything that
 * is not a fast-forward.
 */
export function targetPushCommand(
  target: PushTarget,
  token: string,
  commit: string,
): { args: string[]; env?: Record<string, string> } {
  return withCredential(target.account, token, [
    'push',
    '--quiet',
    // Only the branch: no tags or submodules a git setting might add.
    '--no-follow-tags',
    '--recurse-submodules=no',
    repoUrl(target.repo),
    `${commit}:refs/heads/${target.branch}`,
  ]);
}

/** A configured backup repository, the branch it receives and the account that pushes. */
export interface PushTarget {
  repo: RepoName;
  branch: string;
  account: string;
}

/**
 * The hidden ref that remembers what was last pushed to one backup repository
 * and branch. It lives under refs/agent-ops, so no branch list, `--remotes`
 * or fetch ever shows or moves it.
 */
export function pushedRef(target: PushTarget): string {
  const key = `${slugOf(target.repo).toLowerCase()}:${target.branch}`;
  return `refs/agent-ops/backup-pushed/${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

/**
 * Why git's url.<base>.insteadOf or pushInsteadOf settings would send the
 * push for `url` somewhere else, or ''. `config` is the output of
 * `git config --get-regexp ^url\.`.
 */
export function rewriteProblem(config: string, url: string): string {
  for (const line of config.split(/\r?\n/)) {
    const match = /^url\.(.+)\.(?:push)?insteadof\s+(.*)$/i.exec(line.trim());
    if (!match) continue;
    const from = match[2]!.trim();
    if (from && url.toLowerCase().startsWith(from.toLowerCase()))
      return `Your git settings rewrite ${from} to another address (url.*.insteadOf), so the backup could go somewhere else. Nothing was pushed. Remove that setting to back up.`;
  }
  return '';
}

/** What GitHub says about a repository for one account. */
export interface RepoAccess {
  /** false: GitHub answered 404 (missing, or that account cannot see it). */
  found: boolean;
  /** The name GitHub answers with, when it is not the one asked for (renamed). */
  renamed: string;
  private: boolean;
  push: boolean;
}

/**
 * repoAccess asks GitHub (`gh api repos/<owner>/<name>`) as `token`'s account.
 * Throws when gh fails for another reason than a missing repository.
 */
export async function repoAccess(
  gh: GhRunner,
  repo: RepoName,
  token: string,
  signal: AbortSignal,
): Promise<RepoAccess> {
  let out: string;
  try {
    out = await gh(['api', `repos/${slugOf(repo)}`], signal, {
      GH_TOKEN: token,
    });
  } catch (e) {
    signal.throwIfAborted();
    const text = redact(e instanceof Error ? e.message : String(e), [token]);
    if (/\bHTTP 404\b/.test(text))
      return { found: false, renamed: '', private: false, push: false };
    throw new Error(problem(e, [token]), { cause: e });
  }
  const value: unknown = JSON.parse(out);
  if (!value || typeof value !== 'object')
    throw new Error('GitHub gave an answer gh could not read.');
  const v = value as {
    full_name?: unknown;
    private?: unknown;
    visibility?: unknown;
    permissions?: { push?: unknown } | null;
  };
  const name = typeof v.full_name === 'string' ? v.full_name : '';
  return {
    found: true,
    renamed:
      name.toLowerCase() === slugOf(repo).toLowerCase()
        ? ''
        : name || 'another repository',
    private:
      v.private === true &&
      (v.visibility === undefined || v.visibility === 'private'),
    push: v.permissions?.push === true,
  };
}

/** The active gh account on github.com, or '' when there is none or gh fails. */
export async function activeAccount(
  gh: GhRunner,
  signal: AbortSignal,
): Promise<string> {
  try {
    const value: unknown = JSON.parse(
      await gh(
        ['auth', 'status', '--hostname', 'github.com', '--json', 'hosts'],
        signal,
        {},
      ),
    );
    const hosts = (value as { hosts?: Record<string, unknown> } | null)?.hosts;
    const list = hosts?.['github.com'];
    if (!Array.isArray(list)) return '';
    for (const entry of list as unknown[]) {
      const e = entry as { active?: unknown; login?: unknown } | null;
      if (e?.active === true && typeof e.login === 'string')
        return validLogin(e.login) ? e.login : '';
    }
    return '';
  } catch {
    signal.throwIfAborted();
    return '';
  }
}

/** gh sign-in, in its own console window, waiting until the owner closes it. */
export type GhLogin = (signal: AbortSignal) => Promise<number | null>;
/** The owner has this long to finish signing in before the window is let go. */
export const GH_LOGIN_TIMEOUT_MS = 15 * 60_000;
/** The sign-in: github.com, in the browser, git over https. Fixed; no value from the window. */
export const GH_LOGIN_ARGS = [
  'auth',
  'login',
  '--hostname',
  'github.com',
  '--web',
  '--git-protocol',
  'https',
] as const;
/**
 * The visible window for the sign-in. Agent Ops has no console of its own,
 * so cmd's `start /wait` opens one for gh and waits for it. The whole command
 * line is the fixed text below (no path, name or setting goes into it), passed
 * verbatim so the window title keeps its quotes.
 */
export function loginCommand(systemRoot: string | undefined): {
  file: string;
  args: string[];
} {
  return {
    file: join(systemRoot || 'C:\\Windows', 'System32', 'cmd.exe'),
    args: [
      '/d',
      '/c',
      `start "Sign in to GitHub for Agent Ops backup" /wait gh ${GH_LOGIN_ARGS.join(' ')}`,
    ],
  };
}
/** The sign-in window's environment: no token or host override, prompts allowed. */
export function loginEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (
      !TOKEN_VARIABLES.test(key) &&
      !/^(?:GH_HOST|GH_REPO|GH_PROMPT_DISABLED)$/i.test(key)
    )
      env[key] = value;
  return env;
}
export const ghLogin: GhLogin = (signal) =>
  new Promise((resolve, reject) => {
    const command = loginCommand(process.env.SystemRoot);
    const child = spawn(command.file, command.args, {
      signal,
      timeout: GH_LOGIN_TIMEOUT_MS,
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: 'ignore',
      env: loginEnvironment(),
    });
    child.once('error', reject);
    child.once('exit', (code) => resolve(code));
  });

/** Subjects of the commits the app's backup makes, or a script that copies bot memory. */
export const BACKUP_SUBJECT = /^Back up (?:agent-skills|bot memory)\b/;

export interface PushResult {
  state: BackupPushState;
  message: string;
}

/**
 * The object `ref` points to in `git ls-remote` output, or ''. ls-remote
 * matches its pattern against the tail of every ref, so a branch such as
 * `x/refs/heads/main` is listed for `refs/heads/main` too: only the line whose
 * ref name is exactly `ref` counts.
 */
export function remoteTip(out: string, ref: string): string {
  for (const line of out.split(/\r?\n/)) {
    const match = /^([0-9a-f]{40}|[0-9a-f]{64})\t(.+)$/.exec(line);
    if (match && match[2] === ref) return match[1]!;
  }
  return '';
}

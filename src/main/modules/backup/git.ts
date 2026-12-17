// Steps 2 and 3 of a backup: commit agent-skills/ and push it, with fixed git
// and gh argument lists and no shell. Every git call carries the catalog's
// GIT_SAFE_CONFIG and --literal-pathspecs; the commit names its paths in a
// pathspec file under agent-skills only, with `commit --only`, so nothing
// else staged in the repository (app/ work in progress) is ever committed.
// A push happens only after `gh repo view` says the origin repo is PRIVATE,
// and only when every push URL of origin is that one repo. The repository's
// own hooks never run: core.hooksPath points at an empty folder. A run is
// refused on a detached HEAD or during a rebase, merge, cherry-pick, revert
// or bisect, so a backup commit never lands inside the owner's work.

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type {
  BackupPushState,
  BackupSkip,
} from '../../../shared/contracts/dto';
import { GIT_SAFE_CONFIG } from '../catalog/git';
import { gitRunner, runGit, type GitRunner } from '../plans/git';
import { contentProblem, MAX_BYTES, pathProblem } from './rules';

/** A commit or push can take longer than a status read. */
export const BACKUP_GIT_TIMEOUT_MS = 120_000;
/** Git Credential Manager may never open a sign-in window during the daily run. */
export const backupGit: GitRunner = gitRunner(8 << 20, BACKUP_GIT_TIMEOUT_MS, {
  GCM_INTERACTIVE: 'never',
});

/** Runs `gh` with a fixed argument list, no shell and a time limit. */
export type GhRunner = (
  args: readonly string[],
  signal: AbortSignal,
) => Promise<string>;
export const GH_TIMEOUT_MS = 30_000;
/** gh without variables that point it at another host or repo; the repo is named in full. */
function ghEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!/^(?:GH_HOST|GH_REPO)$/i.test(key)) env[key] = value;
  return { ...env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' };
}
export const ghRunner: GhRunner = (args, signal) =>
  new Promise((resolve, reject) => {
    execFile(
      'gh',
      [...args],
      {
        signal,
        timeout: GH_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 1 << 20,
        env: ghEnvironment(),
      },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });

/** Settings on every backup git call; the catalog's plus no commit signing. */
export const BACKUP_GIT_CONFIG = [
  ...GIT_SAFE_CONFIG,
  '-c',
  'commit.gpgSign=false',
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
  private call(args: readonly string[], timeout: number, signal?: AbortSignal) {
    return runGit(
      this.runner,
      this.dir,
      [...BACKUP_GIT_CONFIG, '-c', `core.hooksPath=${this.hooksDir}`, ...args],
      signal,
      timeout,
    );
  }
  run(args: readonly string[], timeout = BACKUP_GIT_TIMEOUT_MS) {
    return this.call(args, timeout, this.signal);
  }
  write(args: readonly string[], timeout = BACKUP_GIT_TIMEOUT_MS) {
    return this.call(args, timeout);
  }
}

/** A short plain sentence from a failed git or gh call. */
export function problem(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^Command failed:/.test(l));
  const line =
    lines.find((l) => /^(?:fatal|error|remote|ERROR|!)/.test(l)) ??
    lines[0] ??
    'unknown error';
  return line.replace(/^(?:fatal|error):\s*/i, '').slice(0, 300);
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
 * The checked-out branch, or RepositoryBusy on a detached HEAD or while a
 * rebase, merge, cherry-pick, revert or bisect is in progress.
 */
export async function currentBranch(
  git: BackupGit,
  root: string,
): Promise<string> {
  const branch = await git
    .run(['symbolic-ref', '-q', '--short', 'HEAD'], 10_000)
    .then((out) => out.trim())
    .catch(() => '');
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
        `The repository is in the middle of ${what}, so nothing was backed up. Finish or abort it, and the next run backs up.`,
      );
  }
  if (!branch)
    throw new RepositoryBusy(
      'The repository has no branch checked out (detached HEAD), so nothing was backed up. Check out a branch, and the next run backs up.',
    );
  return branch;
}

/** `git status --porcelain=v1 -z --no-renames`: "XY path" entries. */
export function parseStatus(output: string): { xy: string; path: string }[] {
  return output
    .split('\0')
    .filter((e) => e.length >= 4)
    .map((e) => ({ xy: e.slice(0, 2), path: e.slice(3) }));
}

async function withPathspec<T>(
  paths: string[],
  use: (file: string) => Promise<T>,
): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'agent-ops-backup-'));
  const file = join(folder, 'paths');
  try {
    await writeFile(file, paths.join('\0') + '\0', 'utf8');
    return await use(file);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const fromFile = (file: string) => [
  `--pathspec-from-file=${file}`,
  '--pathspec-file-nul',
];

/** Why a changed file may not be committed, or '' when it may. */
async function fileProblem(full: string, relative: string): Promise<string> {
  const byName = pathProblem(relative);
  if (byName) return byName;
  let stat;
  try {
    stat = await fs.lstat(full);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw e;
  }
  if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)) return 'link';
  if (stat.isDirectory()) return 'nested repository';
  if (!stat.isFile()) return 'not a file';
  if (stat.size > MAX_BYTES) return 'over 1 MiB';
  return contentProblem(await fs.readFile(full));
}

export interface CommitResult {
  /** The new commit, or '' when nothing was committed. */
  sha: string;
  files: string[];
  skipped: BackupSkip[];
}

/**
 * commitAgentSkills commits every change under the agent-skills folder that
 * passes the name allowlist and the secret check, and nothing else.
 */
export async function commitAgentSkills(
  git: BackupGit,
  repo: { root: string; scope: string },
  message: string,
): Promise<CommitResult> {
  const status = parseStatus(
    await git.run(
      [
        'status',
        '--porcelain=v1',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--',
        repo.scope,
      ],
      30_000,
    ),
  );
  const prefix = repo.scope === '.' ? '' : repo.scope + '/';
  const files: string[] = [];
  const untracked: string[] = [];
  const skipped: BackupSkip[] = [];
  for (const { xy, path } of status) {
    // The pathspec already limits status to agent-skills; check it again.
    if (prefix && !path.toLowerCase().startsWith(prefix.toLowerCase()))
      continue;
    const relative = path.slice(prefix.length);
    const reason = await fileProblem(join(repo.root, path), relative);
    if (reason) {
      skipped.push({ path: relative, reason });
      continue;
    }
    files.push(path);
    if (xy === '??') untracked.push(path);
  }
  if (!files.length) return { sha: '', files, skipped };
  if (untracked.length)
    await withPathspec(untracked, (file) =>
      git.write(['add', '--intent-to-add', ...fromFile(file)]),
    );
  try {
    await withPathspec(files, (file) =>
      git.write([
        'commit',
        '--only',
        '--quiet',
        '-m',
        message,
        ...fromFile(file),
      ]),
    );
  } catch (e) {
    if (untracked.length)
      await withPathspec(untracked, (file) =>
        git.write(['reset', '--quiet', ...fromFile(file)]),
      ).catch(() => {});
    throw e;
  }
  const sha = (await git.run(['rev-parse', 'HEAD'], 10_000)).trim();
  return { sha, files, skipped };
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

export interface PushResult {
  state: BackupPushState;
  message: string;
}

/**
 * pushIfPrivate pushes the current branch to origin when something is
 * waiting to go up, and only when GitHub says origin is a private repo.
 */
export async function pushIfPrivate(
  git: BackupGit,
  gh: GhRunner | null,
  committed: boolean,
  signal: AbortSignal,
  branch: string,
): Promise<PushResult> {
  if (!committed) {
    // No upstream (or no commit yet) counts as nothing to push.
    const ahead = await git
      .run(['rev-list', '--count', '@{upstream}..HEAD'], 10_000)
      .then((out) => Number(out.trim()))
      .catch(() => 0);
    if (!(ahead > 0))
      return { state: 'nothing', message: 'Nothing new to push.' };
  }
  // `git push origin` goes to every push URL (or every URL when there is no
  // pushurl); --all lists exactly those, after insteadOf rewriting.
  const urls = await git
    .run(['remote', 'get-url', '--push', '--all', 'origin'], 10_000)
    .then((out) =>
      out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean),
    )
    .catch(() => null);
  if (!urls?.length)
    return {
      state: 'skipped',
      message: 'The repository has no origin remote, so nothing was pushed.',
    };
  const slugs = urls.map(githubSlug);
  if (slugs.some((s) => !s))
    return {
      state: 'refused',
      message:
        'Origin pushes to a place that is not a GitHub repository, so Agent Ops cannot check that it is private. Nothing was pushed.',
    };
  const distinct = [...new Set(slugs.map((s) => s!.toLowerCase()))];
  if (distinct.length > 1)
    return {
      state: 'refused',
      message: `Origin pushes to more than one repository (${distinct.join(', ')}). Only one private repository is pushed, so nothing was pushed.`,
    };
  const slug = slugs[0]!;
  if (!gh)
    return {
      state: 'skipped',
      message: 'The GitHub check is off in this build, so nothing was pushed.',
    };
  let visibility = '';
  try {
    const view: unknown = JSON.parse(
      await gh(
        [
          'repo',
          'view',
          `github.com/${slug}`,
          '--json',
          'isPrivate,visibility',
        ],
        signal,
      ),
    );
    if (view && typeof view === 'object') {
      const v = view as { isPrivate?: unknown; visibility?: unknown };
      visibility =
        v.isPrivate === true && v.visibility === 'PRIVATE'
          ? 'PRIVATE'
          : typeof v.visibility === 'string'
            ? v.visibility.toUpperCase().slice(0, 20)
            : 'NOT PRIVATE';
    }
  } catch {
    signal.throwIfAborted();
    return {
      state: 'failed',
      message: `GitHub CLI (gh) could not confirm that ${slug} is private, so nothing was pushed.`,
    };
  }
  if (visibility !== 'PRIVATE')
    return {
      state: 'refused',
      message: `GitHub says ${slug} is ${visibility || 'not private'}. Only a private repository is pushed, so nothing was pushed.`,
    };
  try {
    await git.write(['push', '--quiet', 'origin', 'HEAD']);
  } catch (e) {
    signal.throwIfAborted();
    return { state: 'failed', message: `The push failed: ${problem(e)}` };
  }
  return {
    state: 'pushed',
    message: `Pushed branch ${branch} to ${slug} (private).`,
  };
}

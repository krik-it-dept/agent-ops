// Reads the agent-skills folder's git state with three fixed git calls
// (rev-parse, status, log) through the plans module's bounded runner, each with
// GIT_SAFE_CONFIG. No argument comes from the window or from file contents.

import { dirname, join } from 'node:path';
import { gitRunner, runGit, type GitRunner } from '../plans/git';

export interface GitState {
  /** The repository root git reports, with forward slashes. */
  root: string;
  /** Repo-root-relative paths (forward slashes) with uncommitted changes. */
  dirty: Set<string>;
  /** Repo-root-relative path → its newest commit. */
  commits: Map<string, { at: string; subject: string }>;
}

export const LOG_LIMIT = '2000';
const RECORD = '\x1e';
const FIELD = '\x1f';

/** `git status --porcelain=v1 -z`: entries are "XY path", renames add the old path. */
export function parseStatus(output: string): Set<string> {
  const dirty = new Set<string>();
  const parts = output.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    dirty.add(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') i++;
  }
  return dirty;
}

/** `git log --format=%x1e%cI%x1f%s --name-only`: the first commit per path is the newest. */
export function parseLog(
  output: string,
): Map<string, { at: string; subject: string }> {
  const commits = new Map<string, { at: string; subject: string }>();
  for (const record of output.split(RECORD)) {
    const [head = '', ...files] = record.split('\n');
    const [at = '', subject = ''] = head.split(FIELD);
    if (!at) continue;
    for (const file of files) {
      const path = file.trim();
      if (path && !commits.has(path))
        commits.set(path, { at, subject: subject.slice(0, 300) });
    }
  }
  return commits;
}

/**
 * Settings given on every catalog git call, so a repository's own config
 * cannot start an fsmonitor hook, use a stale untracked cache, run gpg for
 * signatures or quote non-ASCII paths.
 */
export const GIT_SAFE_CONFIG = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'log.showSignature=false',
  '-c',
  'core.quotePath=false',
] as const;

/** `git log -n 2000 --name-only` can exceed the 1 MiB plans runner limit. */
export const CATALOG_GIT_BUFFER = 32 << 20;
export const catalogGit: GitRunner = gitRunner(CATALOG_GIT_BUFFER);

const comparable = (path: string) =>
  path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** Why git flags are off although git ran. */
export class ForeignRepository extends Error {}

/**
 * Git state of the agent-skills folder, read only when the repository root is
 * that folder or the folder just above it (the private repo that holds Tasks
 * and agent-skills). Inside any other repository it throws ForeignRepository.
 */
export async function readGit(
  runner: GitRunner,
  dir: string,
): Promise<GitState> {
  const git = (args: string[]) =>
    runGit(runner, dir, [...GIT_SAFE_CONFIG, ...args]);
  const root = (await git(['rev-parse', '--show-toplevel']))
    .trim()
    .replace(/\\/g, '/');
  if (!root) throw new Error('Not a git repository.');
  const r = comparable(root);
  if (r !== comparable(dir) && r !== comparable(dirname(dir)))
    throw new ForeignRepository(
      'The agent-skills folder is inside another git repository.',
    );
  const status = await git([
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--',
    '.',
  ]);
  const log = await git([
    'log',
    '-n',
    LOG_LIMIT,
    `--format=${RECORD}%cI${FIELD}%s`,
    '--name-only',
    '--',
    '.',
  ]);
  return { root, dirty: parseStatus(status), commits: parseLog(log) };
}

/** A path relative to the git root, or null when it is outside it. */
export function repoRelative(root: string, path: string): string | null {
  const a = root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const p = path.replace(/\\/g, '/');
  if (!p.toLowerCase().startsWith(a + '/')) return null;
  return p.slice(a.length + 1);
}

export interface ChangelogLine {
  date: string;
  change: string;
  why: string;
  mistake: string;
}

/** Table rows of CHANGELOG.md: `| date | change | why | which mistake |`. */
export function parseChangelog(text: string): ChangelogLine[] {
  const out: ChangelogLine[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim());
    if (cells.length < 3 || !/^\d{4}-\d{2}-\d{2}$/.test(cells[0]!)) continue;
    out.push({
      date: cells[0]!,
      change: cells[1] ?? '',
      why: cells[2] ?? '',
      mistake: cells[3] ?? '',
    });
  }
  return out;
}

/** The newest CHANGELOG line that names this rule or skill, as one sentence. */
export function changelogReason(lines: ChangelogLine[], name: string): string {
  const pattern = new RegExp(
    `(^|[^\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w-]|$)`,
    'i',
  );
  const line = lines
    .filter((l) => pattern.test(l.change))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!line) return '';
  const mistake =
    line.mistake && line.mistake.toLowerCase() !== 'none'
      ? ` (mistake: ${line.mistake})`
      : '';
  return `${line.date}: ${line.why || line.change}${mistake}`;
}

export const CHANGELOG = (dir: string) => join(dir, 'CHANGELOG.md');

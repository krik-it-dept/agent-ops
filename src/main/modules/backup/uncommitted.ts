// How long the owner's agent-skills folder has had uncommitted changes. The
// backup no longer commits to the owner's branch, so logs and rules stay
// uncommitted until the owner commits them, and git then refuses some pulls
// and merges. The app only reminds and shows the commands; it never commits.
//
// The commands name each file. A file the backup refuses (a possible secret,
// an excluded name, a link, a file that cannot be checked) is left out and
// listed with the reason, so nothing risky lands on the owner's branch.

import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { GIT_SAFE_CONFIG } from '../catalog/git';
import { runGit, type GitRunner } from '../plans/git';
import type {
  BackupSkip,
  BackupUncommitted,
} from '../../../shared/contracts/dto';
import { linkedFolder, readFile } from './branch';

/** The owner is reminded only after this long. */
export const REMIND_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Left out files listed; the total is always counted. */
const MAX_LEFT_OUT = 200;
/** Windows consoles take about 8,000 characters in one command. */
const MAX_COMMAND = 7_000;

/**
 * A PowerShell literal: nothing in it is expanded. PowerShell reads curly
 * single quotes as quotes too, so they are doubled as well.
 */
const quote = (text: string) =>
  `'${text.replace(/['\u2018-\u201b]/g, (q) => q + q)}'`;

interface Change {
  path: string;
  /** Git does not know the file yet, so it must be added first. */
  isNew: boolean;
}

/**
 * The commands that commit exactly `changes`. `commit -- <files>` takes only
 * the named files, whatever else is staged. Many files make several commits.
 */
export function commitCommands(
  folder: string,
  changes: readonly Change[],
): string[] {
  const git = `git --literal-pathspecs -C ${quote(folder)}`;
  const out: string[] = [];
  let part: Change[] = [];
  let length = 0;
  const flush = () => {
    const added = part.filter((c) => c.isNew);
    if (added.length)
      out.push(`${git} add -- ${added.map((c) => quote(c.path)).join(' ')}`);
    if (part.length)
      out.push(
        `${git} commit -m 'Update agent-skills' -- ${part.map((c) => quote(c.path)).join(' ')}`,
      );
    part = [];
    length = git.length + 50;
  };
  flush();
  for (const change of changes) {
    const size = quote(change.path).length + 1;
    if (length + size > MAX_COMMAND) flush();
    part.push(change);
    length += size;
  }
  flush();
  return out;
}

/** Splits the changes in `folder` into safe ones and ones the backup refuses. */
async function sort(
  folder: string,
  prefix: string,
  status: string,
): Promise<{ safe: Change[]; leftOut: BackupSkip[] }> {
  const changes = new Map<string, boolean>();
  for (const entry of status.split('\0').filter(Boolean)) {
    const path = entry.slice(3).slice(prefix.length).replace(/\/$/, '');
    changes.set(path, entry.startsWith('??') || changes.get(path) === true);
  }
  const safe: Change[] = [];
  const leftOut = new Map<string, string>();
  const folders = new Map<string, boolean>();
  for (const [path, isNew] of [...changes].sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    const gone = await fs.lstat(join(folder, path)).then(
      () => false,
      (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
    );
    const link = await linkedFolder(folder, path, folders);
    if (link) leftOut.set(link, 'link');
    // Committing a deletion adds nothing.
    else if (gone) safe.push({ path, isNew: false });
    else {
      const read = await readFile(join(folder, path), path);
      if (read && 'reason' in read) leftOut.set(path, read.reason);
      else safe.push({ path, isNew });
    }
  }
  return {
    safe,
    leftOut: [...leftOut].map(([path, reason]) => ({ path, reason })),
  };
}

async function firstSeen(file: string, folder: string): Promise<number> {
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8')) as {
      folder?: unknown;
      since?: unknown;
    };
    const since = Date.parse(String(value.since));
    return value.folder === folder && Number.isFinite(since) ? since : 0;
  } catch {
    return 0;
  }
}

/**
 * Reads the changes in `folder` and keeps in `file` since when any of them
 * can be committed.
 * A commit in the folder starts the count again: the owner is keeping up.
 */
export async function readUncommitted(
  runner: GitRunner,
  folder: string,
  file: string,
  now: Date,
): Promise<BackupUncommitted | null> {
  const git = (...args: string[]) =>
    runGit(
      runner,
      folder,
      // Status must not refresh the owner's index file.
      ['--no-optional-locks', ...GIT_SAFE_CONFIG, ...args],
      undefined,
      30_000,
    );
  const prefix = (await git('rev-parse', '--show-prefix')).replace(
    /\r?\n$/,
    '',
  );
  const { safe, leftOut } = await sort(
    folder,
    prefix,
    await git(
      'status',
      '--porcelain',
      '-z',
      '--no-renames',
      '--untracked-files=all',
      '--',
      '.',
    ),
  );
  const found = {
    files: safe.length,
    commands: commitCommands(folder, safe),
    leftOut: leftOut.slice(0, MAX_LEFT_OUT),
    leftOutTotal: leftOut.length,
  };
  // Files that are always left out are no reason to remind.
  if (!safe.length) {
    await fs.rm(file, { force: true });
    return leftOut.length
      ? { ...found, since: now.toISOString(), overdue: false }
      : null;
  }
  const committed =
    Number(await git('log', '-1', '--format=%ct', '--', '.').catch(() => '0')) *
    1000;
  const seen = await firstSeen(file, folder);
  // A time in the future means the clock was set back: count from now.
  const since = Math.min(
    Math.max(seen || now.getTime(), committed),
    now.getTime(),
  );
  if (since !== seen) {
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({ folder, since: new Date(since).toISOString() }),
      'utf8',
    );
  }
  return {
    ...found,
    since: new Date(since).toISOString(),
    overdue: now.getTime() - since > REMIND_AFTER_MS,
  };
}

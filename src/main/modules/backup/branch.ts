// The backup branch: a branch of its own that holds only backup commits. It
// shares no history with the owner's branches, so the owner's commits, pushed
// or not, are never part of it and never hold it up.
//
// A run first asks the backup repository what the branch holds (remoteState),
// then puts one snapshot of the agent-skills folder on top and pushes that
// one commit. The snapshot is made in a staging folder with an index file of
// its own, so the owner's HEAD, branches, index and files are only ever read.
// In the owner's repository a run adds git objects and moves one hidden ref
// under refs/agent-ops; nothing else. A snapshot that did not reach the
// repository is dropped, and the next run makes a new one.
//
// A run that would take saved files off the branch, or start a branch again
// that was deleted, stops and asks the owner first (NeedsConfirm).
//
// Every file is checked by name and content before git sees it, and the bytes
// that were checked are the bytes that are staged.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { BackupConfirm, BackupSkip } from '../../../shared/contracts/dto';
import {
  accountToken,
  BACKUP_GIT_TIMEOUT_MS,
  BACKUP_SUBJECT,
  problem,
  pushedRef,
  redact,
  remoteTip,
  repoAccess,
  rewriteProblem,
  targetPushCommand,
  withCredential,
  type BackupGit,
  type GhRunner,
  type PushResult,
  type PushTarget,
  type RepoAccess,
} from './git';
import {
  BOTS_DIR,
  contentProblem,
  inMirror,
  MAX_BYTES,
  MIRROR_DIR,
  pathProblem,
} from './rules';
import { repoUrl, slugOf } from './target';

/** What the backup repository holds, once it may be pushed to. */
export interface RemoteState {
  token: string;
  /** The backup branch's newest commit, present locally; '' when there is no branch yet. */
  tip: string;
  /** The newest commit this PC's backups left there, or '' when there is none. */
  last: string;
  /** False when the branch is not where this PC's last backup left it. */
  known: boolean;
}

/** The repository's root and the agent-skills folder in it ('.' when they are the same). */
export interface RepoScope {
  root: string;
  scope: string;
}

/** Files named in a message; the page lists more. */
const NAMED_FILES = 5;
/** Files listed for the owner to look at before they confirm. */
export const MAX_CONFIRM_FILES = 200;
/** The most files outside logs, rules and drafts one run may remove unasked. */
export const MAX_UNASKED_REMOVALS = 10;
/** Lost log lines shown per file, and how much of each. The ID covers them all. */
const MAX_CONFIRM_LINES = 50;
const MAX_LINE_LENGTH = 500;
/** What a backup exists for; none of it is ever removed unasked. */
const PRECIOUS = /^(?:logs|rules|drafts)\//i;

interface LostLines {
  file: string;
  lines: string[];
}

/** The question that stops a run which would take `files` off the newest backup. */
export function askRemoval(
  files: readonly string[],
  remote: Pick<RemoteState, 'tip' | 'known'>,
  lost: readonly LostLines[] = [],
): NeedsConfirm {
  const more = files.length - NAMED_FILES;
  return new NeedsConfirm(
    `The backup was stopped because it would remove ${files.length === 1 ? 'a file or log lines' : `${files.length} files or log lines`} that this PC does not have${remote.known ? '' : ', and the newest backup was not made by this PC'}: ${files.slice(0, NAMED_FILES).join(', ')}${more > 0 ? ` and ${more} more` : ''}. Nothing was removed or pushed. If they should be here, restore them first (README, "Backup branch and restore"). If you deleted them on purpose, open Settings > Backup and click Remove from the backup.`,
    'remove',
    files,
    remote.tip,
    lost,
  );
}

/**
 * Thrown when only the owner can say that the run may go on. Nothing was
 * committed or pushed. The same question gets the same ID, so a confirmation
 * holds for exactly what the owner saw and nothing more.
 */
export class NeedsConfirm extends Error {
  readonly confirm: BackupConfirm;
  constructor(
    message: string,
    kind: BackupConfirm['kind'],
    files: readonly string[],
    /** What the question is about besides the files: the ref and commit. */
    about: string,
    /** Every line the named logs would lose. */
    lost: readonly LostLines[] = [],
  ) {
    super(message);
    this.name = 'NeedsConfirm';
    this.confirm = {
      id: createHash('sha256')
        .update(JSON.stringify([kind, about, files, lost]))
        .digest('hex'),
      kind,
      files: files.slice(0, MAX_CONFIRM_FILES),
      total: files.length,
      ...(lost.length
        ? {
            lines: lost.slice(0, MAX_CONFIRM_FILES).map(({ file, lines }) => ({
              file,
              lines: lines
                .slice(0, MAX_CONFIRM_LINES)
                .map((line) =>
                  line.length > MAX_LINE_LENGTH
                    ? `${line.slice(0, MAX_LINE_LENGTH)}…`
                    : line,
                ),
              total: lines.length,
            })),
          }
        : {}),
    };
  }
}

const refused = (message: string): PushResult => ({
  state: 'refused',
  message,
});
const notPushed = (message: string): PushResult => ({
  state: 'failed',
  message,
});

/**
 * remoteState checks that the backup may go to the configured repository:
 * GitHub must say, for the pushing account, that it is that very repository,
 * private, and open to a push. It then reads the backup branch and brings its
 * commits here. A branch with any commit that is not a backup is refused, so
 * a backup never lands on a branch of the owner's.
 */
export async function remoteState(
  git: BackupGit,
  gh: GhRunner | null,
  target: PushTarget,
  scope: string,
  signal: AbortSignal,
): Promise<RemoteState | PushResult> {
  const slug = slugOf(target.repo);
  const url = repoUrl(target.repo);
  const ref = `refs/heads/${target.branch}`;
  const rewritten = rewriteProblem(
    await git
      .run(['config', '--get-regexp', '^url\\.'], 10_000)
      // Exit 1 means no such setting.
      .catch(() => ''),
    url,
  );
  if (rewritten) return refused(rewritten);
  if (!gh)
    return {
      state: 'skipped',
      message: 'The GitHub check is off in this build, so nothing was pushed.',
    };
  const token = await accountToken(gh, target.account, signal);
  if (!token)
    return notPushed(
      `GitHub account ${target.account} is not signed in to gh, so nothing was pushed. Use Sign in in Settings > Backup.`,
    );
  let access: RepoAccess;
  try {
    access = await repoAccess(gh, target.repo, token, signal);
  } catch (e) {
    signal.throwIfAborted();
    return notPushed(
      `GitHub CLI (gh) could not confirm that ${slug} is private, so nothing was pushed (${problem(e, [token])}).`,
    );
  }
  if (!access.found)
    return refused(
      `GitHub account ${target.account} cannot see ${slug} (not found). Nothing was pushed. Check the backup repository in Settings > Backup.`,
    );
  if (access.renamed)
    return refused(
      `GitHub says ${slug} is now ${access.renamed}, so nothing was pushed. Set the new name in Settings > Backup if it is still your backup repository.`,
    );
  if (!access.private)
    return refused(
      `GitHub says ${slug} is not private. Only a private repository is pushed, so nothing was pushed.`,
    );
  if (!access.push)
    return refused(
      `GitHub account ${target.account} may not push to ${slug}, so nothing was pushed.`,
    );
  let tip: string;
  try {
    const list = withCredential(target.account, token, [
      'ls-remote',
      '--heads',
      url,
      ref,
    ]);
    tip = remoteTip(await git.run(list.args, 60_000, list.env), ref);
    if (tip && !(await exists(git, tip))) {
      // Objects only: no ref, tag or FETCH_HEAD of the owner's changes.
      const fetch = withCredential(target.account, token, [
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-write-fetch-head',
        '--recurse-submodules=no',
        url,
        ref,
      ]);
      await git.write(fetch.args, BACKUP_GIT_TIMEOUT_MS, fetch.env);
    }
  } catch (e) {
    signal.throwIfAborted();
    return notPushed(
      `Git could not read ${slug}: ${problem(e, [token])}. Nothing was pushed.`,
    );
  }
  const last = await git
    .run(['rev-parse', '--verify', '--quiet', pushedRef(target)], 10_000)
    .then((out) => out.trim())
    .catch(() => '');
  if (!tip) return { token, tip, last, known: false };
  const subjects = (
    await git.run(['log', '--format=%s', tip, '--'], 30_000)
  ).split(/\r?\n/);
  subjects.pop();
  const top = (await git.run(['ls-tree', '-z', '--name-only', tip], 30_000))
    .split('\0')
    .filter(Boolean);
  if (
    subjects.some((s) => !BACKUP_SUBJECT.test(s)) ||
    (scope !== '.' && top.some((name) => name !== scope))
  )
    return refused(
      `Branch ${target.branch} of ${slug} holds more than backups, so nothing was pushed. Name a branch used only for the backup in Settings > Backup, or leave Branch empty.`,
    );
  return { token, tip, last, known: last === tip };
}

const exists = (git: BackupGit, commit: string) =>
  git.run(['cat-file', '-e', `${commit}^{commit}`], 10_000).then(
    () => true,
    () => false,
  );

/**
 * Stops a run that would start the branch again: this PC backed up to it
 * before, and now it is gone from the backup repository.
 */
export function refuseRestart(
  target: PushTarget,
  remote: RemoteState,
  confirmed: string,
): void {
  if (remote.tip || !remote.last) return;
  const ask = new NeedsConfirm(
    `Branch ${target.branch} is gone from ${slugOf(target.repo)}, but this PC backed up to it before. Nothing was pushed. If it was deleted by mistake, put it back first (README, "The backup branch is gone"). To begin with a new, empty branch, open Settings > Backup and click Start a new backup branch.`,
    'restart',
    [],
    `${pushedRef(target)} ${remote.last}`,
  );
  if (ask.confirm.id !== confirmed) throw ask;
}

/**
 * Settings for the backup commit when git knows no name and email for it: then
 * it is made as Agent Ops instead of failing. An identity the owner set is used.
 */
async function identity(git: BackupGit): Promise<string[]> {
  try {
    await git.run(['var', 'GIT_AUTHOR_IDENT'], 10_000);
    await git.run(['var', 'GIT_COMMITTER_IDENT'], 10_000);
    return [];
  } catch (e) {
    // 128 is git's own no; a slow or stopped call says nothing about the name.
    if ((e as { code?: unknown }).code !== 128) throw e;
    return [
      '-c',
      'user.name=Agent Ops',
      '-c',
      'user.email=agent-ops@localhost',
    ];
  }
}

/** Keeps the old history of a branch that is started again, under a hidden ref. */
export async function keepOld(git: BackupGit, last: string): Promise<void> {
  await git.write(['update-ref', `refs/agent-ops/backup-old/${last}`, last]);
}

/**
 * git on the staging folder. It has a git folder of its own that shares only
 * the repository's object store, so none of the owner's index, files, config
 * or attributes is used. Its attributes switch every conversion off, also one
 * asked for by a .gitattributes among the files: bytes go in and come out as
 * they are.
 */
class Staging {
  private readonly env: Readonly<Record<string, string>>;
  private readonly prefix: readonly string[];
  private constructor(
    private readonly git: BackupGit,
    gitDir: string,
    objects: string,
    readonly files: string,
    index: string,
  ) {
    this.env = { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects };
    this.prefix = [
      `--git-dir=${gitDir}`,
      `--work-tree=${files}`,
      // Exact names and bytes, whatever the owner's global settings are.
      ...[
        'core.autocrlf=false',
        'core.safecrlf=false',
        'core.fileMode=false',
        'core.ignoreCase=false',
        'core.symlinks=false',
        'core.longPaths=true',
        'core.sparseCheckout=false',
      ].flatMap((setting) => ['-c', setting]),
    ];
  }
  /** `work` is an empty folder outside the repository. */
  static async open(git: BackupGit, work: string): Promise<Staging> {
    const files = join(work, 'files');
    await fs.mkdir(files, { recursive: true });
    const [objects, format] = (
      await git.run(
        ['rev-parse', '--git-path', 'objects', '--show-object-format'],
        10_000,
      )
    )
      .split(/\r?\n/)
      .map((line) => line.trim());
    const own = join(work, 'own');
    await git.write([
      'init',
      '--quiet',
      '--template=',
      `--object-format=${format}`,
      own,
    ]);
    const gitDir = join(own, '.git');
    await fs.mkdir(join(gitDir, 'info'), { recursive: true });
    await fs.writeFile(
      join(gitDir, 'info', 'attributes'),
      '* -text -eol -ident -filter -working-tree-encoding\n',
    );
    return new Staging(
      git.at(files),
      gitDir,
      resolve(git.dir, objects!),
      files,
      join(work, 'index'),
    );
  }
  write(...args: string[]): Promise<string> {
    return this.git.write([...this.prefix, ...args], undefined, this.env);
  }
}

/** A new empty folder for one step of a run; `use` gets its path. */
export async function withWorkFolder<T>(
  work: string,
  use: (work: string) => Promise<T>,
): Promise<T> {
  await fs.rm(work, { recursive: true, force: true });
  await fs.mkdir(work, { recursive: true });
  try {
    return await use(work);
  } finally {
    await fs.rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Writes the agent-skills folder of `commit` into `work` and returns its path. */
export async function checkOut(
  git: BackupGit,
  commit: string,
  scope: string,
  work: string,
): Promise<string> {
  const staging = await Staging.open(git, work);
  await staging.write('read-tree', commit);
  await staging.write('checkout-index', '--all', '--quiet');
  return join(staging.files, scope);
}

/**
 * The bytes of one file to back up, why it may not be, or null when it is
 * gone. A link is never followed.
 */
export async function readFile(
  full: string,
  relative: string,
): Promise<{ bytes: Buffer } | { reason: string } | null> {
  const byName = pathProblem(relative);
  if (byName) return { reason: byName };
  try {
    const stat = await fs.lstat(full);
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1))
      return { reason: 'link' };
    // A folder where git knew a file: that file is gone.
    if (stat.isDirectory())
      return (await fs.stat(join(full, '.git')).catch(() => null))
        ? { reason: 'nested repository' }
        : null;
    if (!stat.isFile()) return { reason: 'not a file' };
    if (stat.size > MAX_BYTES) return { reason: 'over 1 MiB' };
    const bytes = await fs.readFile(full);
    const reason = contentProblem(bytes);
    return reason ? { reason } : { bytes };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * The first folder on the way from `root` to `path` that is a link or
 * junction, relative to `root`, or ''. `known` keeps the answers of one run.
 */
export async function linkedFolder(
  root: string,
  path: string,
  known: Map<string, boolean>,
): Promise<string> {
  const parts = path.split('/').slice(0, -1);
  let folder = '';
  for (const part of parts) {
    folder = folder ? `${folder}/${part}` : part;
    const full = join(root, folder);
    let link = known.get(full);
    if (link === undefined) {
      link = await fs.lstat(full).then(
        (stat) => stat.isSymbolicLink(),
        // Gone: reading the file says so.
        () => false,
      );
      known.set(full, link);
    }
    if (link) return folder;
  }
  return '';
}

const lines = (text: string) =>
  text.split('\n').map((line) => line.replace(/\r$/, ''));

/**
 * Lines that the backed up copy of an append-only log has and the file on
 * disk lost: an older branch, clone or restore, never normal use.
 */
async function lostLines(
  git: BackupGit,
  parent: string,
  path: string,
  bytes: Buffer,
): Promise<string[]> {
  const now = new Set(lines(bytes.toString('utf8')));
  const saved = lines(
    await git.run(['cat-file', 'blob', `${parent}:${path}`], 30_000),
  );
  return saved.filter((line) => line && !now.has(line));
}

/** The ID git gives these bytes; `like` is an ID of the same repository. */
function blobId(bytes: Buffer, like: string): string {
  return createHash(like.length === 64 ? 'sha256' : 'sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');
}

/** The bot memory copies in the mirror, as agent-skills paths. */
async function mirrorFiles(mirror: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (relative: string): Promise<void> => {
    for (const e of await fs.readdir(join(mirror, relative), {
      withFileTypes: true,
    })) {
      const path = `${relative}/${e.name}`;
      if (e.isDirectory()) await walk(path);
      else if (e.isFile()) out.push(path);
    }
  };
  for (const bot of await fs.readdir(join(mirror, BOTS_DIR))) {
    const copy = `${BOTS_DIR}/${bot}/${MIRROR_DIR}`;
    if (await fs.stat(join(mirror, copy)).catch(() => null)) await walk(copy);
  }
  return out;
}

export interface Snapshot {
  /** The new commit, or '' when the branch already holds exactly this. */
  commit: string;
  /** Files the commit adds, changes or removes. */
  changed: number;
  skipped: BackupSkip[];
}

/**
 * snapshot makes one commit on top of `parent` ('' for the first) with every
 * agent-skills file that passes the name rules and the secret check: tracked
 * and new files as they are on disk now, ignored ones left out, and the bot
 * memory from the mirror. A file that is skipped now keeps the copy the
 * branch has, unless its name may never be backed up.
 *
 * It throws NeedsConfirm when the commit would remove a log, rule or draft,
 * lines of a log, more than a few other files, or anything at all while the
 * newest backup is not this PC's own. A file whose exact content the commit
 * holds under another name was moved, not lost. `confirmed` is the question the owner
 * said yes to. Bot memory has its own guard in copyBotMemory.
 */
export async function snapshot(
  git: BackupGit,
  repo: RepoScope,
  mirror: string,
  remote: Pick<RemoteState, 'tip' | 'known'>,
  confirmed: string,
  message: string,
  work: string,
  signal: AbortSignal,
): Promise<Snapshot> {
  const parent = remote.tip;
  const prefix = repo.scope === '.' ? '' : repo.scope + '/';
  const listed = new Set(
    (
      await git.run(
        [
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
          '--',
          repo.scope,
        ],
        30_000,
      )
    )
      .split('\0')
      .filter((path) => path.startsWith(prefix) && path !== prefix)
      .map((path) => path.slice(prefix.length).replace(/\/$/, '')),
  );
  const own = join(repo.root, prefix);
  const sources: [string, string][] = [
    ...[...listed]
      .filter((path) => path && !inMirror(path))
      .map((path): [string, string] => [path, own]),
    ...(await mirrorFiles(mirror)).map((path): [string, string] => [
      path,
      mirror,
    ]),
  ];
  /** Each file of the newest backup, with its blob ID. */
  const before = new Map(
    parent
      ? (await git.run(['ls-tree', '-r', '-z', '--full-tree', parent], 30_000))
          .split('\0')
          .filter(Boolean)
          .map((entry): [string, string] => {
            const tab = entry.indexOf('\t');
            return [
              entry.slice(tab + 1),
              entry.slice(0, tab).split(' ')[2] ?? '',
            ];
          })
      : [],
  );
  const staging = await Staging.open(git, work);
  const keep = new Set<string>();
  const skipped: BackupSkip[] = [];
  const seen = new Set<string>();
  const folders = new Map<string, boolean>();
  const linkSkips = new Map<string, BackupSkip>();
  const shortened: LostLines[] = [];
  const [someId = ''] = before.values();
  /** The blob IDs the commit will hold. */
  const contents = new Set<string>();
  for (const [path, root] of sources) {
    signal.throwIfAborted();
    // Two spellings of one name are one file on Windows.
    if (seen.has(path.toLowerCase())) continue;
    seen.add(path.toLowerCase());
    const link = await linkedFolder(root, path, folders);
    if (link) {
      // One line for the folder, however many files are behind it.
      let skip = linkSkips.get(link);
      if (!skip) {
        skip = { path: link, reason: 'link' };
        linkSkips.set(link, skip);
        skipped.push(skip);
      }
      if (before.has(prefix + path) && !pathProblem(path)) {
        keep.add(prefix + path);
        skip.keptCopy = true;
      }
      continue;
    }
    const read = await readFile(join(root, path), path);
    if (!read) continue;
    if ('reason' in read) {
      const kept = before.has(prefix + path) && !pathProblem(path);
      if (kept) keep.add(prefix + path);
      skipped.push({
        path,
        reason: read.reason,
        ...(kept ? { keptCopy: true } : {}),
      });
      continue;
    }
    if (/^logs\/.+\.jsonl$/i.test(path) && before.has(prefix + path)) {
      const lines = await lostLines(git, parent, prefix + path, read.bytes);
      if (lines.length) shortened.push({ file: path, lines });
    }
    const target = join(staging.files, prefix, path);
    await fs.mkdir(dirname(target), { recursive: true });
    await fs.writeFile(target, read.bytes, { flag: 'wx' });
    keep.add(prefix + path);
    if (someId) contents.add(blobId(read.bytes, someId));
  }
  const gone = [...before.keys()].filter((path) => !keep.has(path));
  // A new spelling of the same name is not a removal.
  const kept = new Set([...keep].map((path) => path.toLowerCase()));
  const lost = gone
    .filter((path) => !kept.has(path.toLowerCase()))
    .filter((path) => !contents.has(before.get(path)!))
    .map((path) => path.slice(prefix.length))
    // Bot memory is guarded before this; a forbidden name always goes.
    .filter((path) => !inMirror(path) && !pathProblem(path));
  if (
    shortened.length ||
    lost.some((path) => PRECIOUS.test(path)) ||
    lost.length > MAX_UNASKED_REMOVALS ||
    (lost.length && !remote.known)
  ) {
    const files = [
      ...lost,
      ...shortened.map(
        ({ file, lines }) =>
          `${file} (${lines.length} ${lines.length === 1 ? 'line' : 'lines'})`,
      ),
    ].sort();
    const ask = askRemoval(files, remote, shortened);
    if (ask.confirm.id !== confirmed) throw ask;
  }
  await staging.write('read-tree', ...(parent ? [parent] : ['--empty']));
  if (gone.length) {
    const list = join(work, 'gone');
    await fs.writeFile(list, gone.join('\0') + '\0', 'utf8');
    await staging.write(
      'rm',
      '--cached',
      '--force',
      '--quiet',
      `--pathspec-from-file=${list}`,
      '--pathspec-file-nul',
    );
  }
  await staging.write('add', '--force', '--ignore-removal', '--', '.');
  const tree = (await staging.write('write-tree')).trim();
  signal.throwIfAborted();
  if (parent) {
    const old = (
      await git.run(['rev-parse', '--verify', `${parent}^{tree}`], 10_000)
    ).trim();
    if (old === tree) return { commit: '', changed: 0, skipped };
  }
  const commit = (
    await git.write([
      ...(await identity(git)),
      'commit-tree',
      tree,
      ...(parent ? ['-p', parent] : []),
      '-m',
      message,
    ])
  ).trim();
  const changed = (
    await git.run(
      [
        'diff-tree',
        '--root',
        '--no-commit-id',
        '--no-renames',
        '-r',
        '-z',
        '--name-only',
        commit,
      ],
      30_000,
    )
  )
    .split('\0')
    .filter(Boolean).length;
  return { commit, changed, skipped };
}

/** Remembers, in the hidden ref, which commit the backup branch holds. */
export async function remember(
  git: BackupGit,
  target: PushTarget,
  commit: string,
): Promise<void> {
  // When it fails, the next run reads the branch again as if it had moved.
  await git
    .write([
      'update-ref',
      '-m',
      'Agent Ops backup: pushed',
      pushedRef(target),
      commit,
    ])
    .catch(() => {});
}

/**
 * pushBackup sends one backup commit to the backup branch. When the branch
 * moved since remoteState read it, GitHub refuses the push; nothing is
 * forced, and the next run builds on what the branch holds then.
 */
export async function pushBackup(
  git: BackupGit,
  target: PushTarget,
  token: string,
  commit: string,
  signal: AbortSignal,
): Promise<PushResult> {
  const slug = slugOf(target.repo);
  const push = targetPushCommand(target, token, commit);
  try {
    await git.write(push.args, BACKUP_GIT_TIMEOUT_MS, push.env);
  } catch (e) {
    signal.throwIfAborted();
    const text = redact(e instanceof Error ? e.message : String(e), [token]);
    return notPushed(
      /non-fast-forward|fetch first|\[(?:remote )?rejected\].*cannot lock ref/i.test(
        text,
      )
        ? `Branch ${target.branch} of ${slug} changed while the backup ran, so nothing was pushed or overwritten.`
        : `The push failed: ${problem(e, [token])}`,
    );
  }
  await remember(git, target, commit);
  return {
    state: 'pushed',
    message: `Pushed to ${slug} branch ${target.branch} (private) as ${target.account}.`,
  };
}

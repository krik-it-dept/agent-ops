// Step 1 of a backup: copy each bot's SOUL.md, MEMORY.md and memory/**/*.md
// into <mirror>/bots/<bot>/memory-copy. The mirror is a folder in the app's own
// data folder that holds what the backup branch holds; the owner's repository
// is never written to. Only allowlisted Markdown is read; links, hard links,
// excluded names, large files, non-text and secret-looking files are skipped
// and reported.
// Copies whose source is gone are removed, so the copy mirrors the bot. A
// copy whose source is still there but skipped for its content (a possible
// secret, too large, not text) or as a link is kept as it was: such a skip
// never deletes the last good copy. A copy of a never-copied name still goes.

import { randomUUID } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import { dirname, join, parse, relative, sep } from 'node:path';
import type { BackupSkip } from '../../../shared/contracts/dto';
import { askRemoval, type RemoteState } from './branch';
import {
  BOTS_DIR,
  contentProblem,
  excludedName,
  isMarkdown,
  MAX_BYTES,
  MEMORY_DIR,
  MIRROR_DIR,
  TOP_LEVEL,
} from './rules';

/**
 * The most copies one run may delete without the owner. A larger cut, a
 * whole bot's copy, or any delete while the bots folder is empty stops the
 * run before anything is deleted (see RemovalNeedsOwner).
 */
export const MAX_REMOVALS = 10;

/**
 * Thrown when a run would delete more than it may without the owner. Nothing
 * is deleted, committed or pushed; the message tells the owner what to do.
 */
export class RemovalNeedsOwner extends Error {
  constructor(
    readonly bots: string[],
    readonly files: number,
    folder: string,
    /** Every bot that would lose files. */
    losing: readonly string[],
  ) {
    const which = bots.length
      ? `the saved memory of ${bots.length === 1 ? 'bot' : 'bots'} ${bots.slice(0, 5).join(', ')}${bots.length > 5 ? ' and more' : ''} (missing or empty in the bots folder)`
      : `${files} saved memory files of ${losing.join(', ')}`;
    const where =
      losing.length === 1
        ? `the folder ${join(folder, losing[0]!)}`
        : `the folders of these bots under ${folder}`;
    super(
      `The backup was skipped because it would delete ${which}. Nothing was deleted, committed or pushed. Restore the bots first, or, if you removed them on purpose, delete ${where} yourself and click Back up now. What those bots still have is copied again.`,
    );
    this.name = 'RemovalNeedsOwner';
  }
}

export interface CopyResult {
  bots: number;
  copied: number;
  unchanged: number;
  removed: number;
  skipped: BackupSkip[];
}

async function entry(path: string): Promise<Stats | null> {
  try {
    return await fs.lstat(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

const linked = (s: Stats) => s.isSymbolicLink() || (s.isFile() && s.nlink > 1);

/**
 * plainDirectory checks every folder from the drive root down: each must be
 * a real folder, never a link or junction. A missing folder is created when
 * `create` is set, accepted when `allowMissing` is set, and refused otherwise.
 */
export async function plainDirectory(
  path: string,
  options: { create?: boolean; allowMissing?: boolean } = {},
): Promise<boolean> {
  const { root } = parse(path);
  const parts = path.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const stat = await entry(current);
    if (stat) {
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
      continue;
    }
    if (options.create) {
      await fs.mkdir(current);
      continue;
    }
    return !!options.allowMissing;
  }
  return true;
}

interface Found {
  /** Relative to the bot folder (or the copy), forward slashes. */
  path: string;
  full: string;
  stat: Stats;
  skip: string;
}

/** Lists one folder at a time; links are reported, never entered. */
async function markdown(
  folder: string,
  inside: string,
  mirror: boolean,
  out: Found[],
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const names = (await fs.readdir(folder)).sort();
  for (const name of names) {
    const full = join(folder, name);
    const stat = await entry(full);
    if (!stat) continue;
    const path = inside + name;
    if (!inside) {
      if (!TOP_LEVEL.test(name)) continue;
      const wantFolder = name.toLowerCase() === MEMORY_DIR;
      if (stat.isDirectory() !== wantFolder && !stat.isSymbolicLink()) continue;
    } else if (!mirror && excludedName(name)) {
      if (stat.isFile() && isMarkdown(name))
        out.push({ path, full, stat, skip: 'excluded name' });
      continue;
    } else if (
      !stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      !isMarkdown(name)
    )
      continue;
    if (linked(stat)) out.push({ path, full, stat, skip: 'link' });
    else if (stat.isDirectory())
      await markdown(full, path + '/', mirror, out, signal);
    else if (stat.isFile()) out.push({ path, full, stat, skip: '' });
  }
}

/** Reads the exact bytes that are checked and copied, at most 1 MiB + 1. */
async function readChecked(
  full: string,
): Promise<{ bytes: Buffer } | { skip: string }> {
  const handle = await fs.open(full, 'r');
  try {
    if ((await handle.stat()).size > MAX_BYTES) return { skip: 'over 1 MiB' };
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    const problem = contentProblem(bytes);
    return problem ? { skip: problem } : { bytes };
  } finally {
    await handle.close();
  }
}

/** Writes beside the target, then renames over it. */
async function writeAtomic(target: string, bytes: Buffer): Promise<void> {
  const temporary = join(dirname(target), `.backup-${randomUUID()}`);
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx' });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/**
 * copyBotMemory copies every bot folder under `botsRoot` into
 * `<mirrorDir>/bots/<folder>/memory-copy`. `mirrorDir` must already exist;
 * only its bots folder may be created. While the newest backup is not this
 * PC's own (`remote`), every file it would remove needs the owner's yes
 * (`confirmed`, see NeedsConfirm).
 */
export async function copyBotMemory(
  botsRoot: string,
  mirrorDir: string,
  remote: Pick<RemoteState, 'tip' | 'known'>,
  confirmed: string,
  signal: AbortSignal,
): Promise<CopyResult> {
  const result: CopyResult = {
    bots: 0,
    copied: 0,
    unchanged: 0,
    removed: 0,
    skipped: [],
  };
  if (!(await plainDirectory(botsRoot)))
    throw new Error('The bot folders are not in a plain folder.');
  if (!(await plainDirectory(mirrorDir)))
    throw new Error('The folder for the memory copies is missing or a link.');
  const destination = join(mirrorDir, BOTS_DIR);
  if (!(await plainDirectory(destination, { create: true })))
    throw new Error('The bots folder of the memory copies is a link.');

  // Copies of bots that are gone stay listed, so their files are removed,
  // but only after the guard below has passed.
  const removals: string[] = [];
  const goneBots: string[] = [];
  const losing: string[] = [];
  const bots = new Map<string, string | null>();
  for (const name of await fs.readdir(destination)) {
    const stat = await entry(join(destination, name));
    if (
      stat?.isDirectory() &&
      !stat.isSymbolicLink() &&
      (await entry(join(destination, name, MIRROR_DIR)))
    )
      bots.set(name, null);
  }
  for (const name of await fs.readdir(botsRoot)) {
    const stat = await entry(join(botsRoot, name));
    if (!stat) continue;
    if (stat.isSymbolicLink()) {
      result.skipped.push({ path: name, reason: 'link' });
      bots.delete(name);
    } else if (stat.isDirectory()) bots.set(name, join(botsRoot, name));
  }

  for (const [bot, source] of [...bots].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    signal.throwIfAborted();
    if (source) result.bots++;
    const skip = (path: string, reason: string) =>
      result.skipped.push({ path: `${bot}/${path}`, reason });
    const botDir = join(destination, bot);
    const mirror = join(botDir, MIRROR_DIR);
    const botEntry = await entry(botDir);
    const mirrorEntry = await entry(mirror);
    if (
      (botEntry && (!botEntry.isDirectory() || botEntry.isSymbolicLink())) ||
      (mirrorEntry &&
        (!mirrorEntry.isDirectory() || mirrorEntry.isSymbolicLink()))
    ) {
      skip(MIRROR_DIR, 'unsafe destination');
      continue;
    }
    const kept = new Set<string>();
    /** Skipped sources: their earlier copy stays, and the report says so. */
    const held = new Map<string, BackupSkip>();
    if (source) {
      const files: Found[] = [];
      await markdown(source, '', false, files, signal);
      const hold = (path: string, reason: string) => {
        const entry = { path: `${bot}/${path}`, reason };
        result.skipped.push(entry);
        held.set(path.toLowerCase(), entry);
      };
      for (const file of files) {
        // A name that is never backed up: any old copy of it goes.
        if (file.skip === 'excluded name') {
          skip(file.path, file.skip);
          continue;
        }
        if (file.skip) {
          hold(file.path, file.skip);
          continue;
        }
        const read = await readChecked(file.full);
        if ('skip' in read) {
          hold(file.path, read.skip);
          continue;
        }
        const target = join(mirror, ...file.path.split('/'));
        if (!(await plainDirectory(dirname(target), { create: true }))) {
          skip(file.path, 'unsafe destination');
          continue;
        }
        const existing = await entry(target);
        if (existing && (!existing.isFile() || linked(existing))) {
          skip(file.path, 'unsafe destination');
          continue;
        }
        if (
          existing &&
          existing.size === read.bytes.length &&
          (await fs.readFile(target)).equals(read.bytes)
        )
          result.unchanged++;
        else {
          await writeAtomic(target, read.bytes);
          result.copied++;
        }
        kept.add(file.path.toLowerCase());
      }
    }
    if (await entry(mirror)) {
      const copies: Found[] = [];
      await markdown(mirror, '', true, copies, signal);
      let stale = 0;
      for (const copy of copies) {
        const heldSkip = held.get(copy.path.toLowerCase());
        if (copy.skip === 'link') skip(copy.path, 'destination link');
        else if (heldSkip && !copy.skip) {
          heldSkip.keptCopy = true;
          kept.add(copy.path.toLowerCase());
        } else if (!copy.skip && !kept.has(copy.path.toLowerCase())) {
          removals.push(copy.full);
          stale++;
        }
      }
      // A bot folder that is gone, or present but with no memory left, would
      // lose its whole copy.
      if (stale) losing.push(bot);
      if (stale && (!source || kept.size === 0)) goneBots.push(bot);
    }
  }
  const foreign = remote.tip !== '' && !remote.known;
  // A new PC, a renamed or briefly missing bot folder, or a big cut: the
  // owner decides, so nothing is deleted and the run stops here.
  if (
    removals.length &&
    (result.bots === 0 ||
      goneBots.length ||
      (!foreign && removals.length > MAX_REMOVALS))
  )
    throw new RemovalNeedsOwner(
      goneBots,
      removals.length,
      destination,
      goneBots.length ? goneBots : losing,
    );
  if (removals.length && foreign) {
    const ask = askRemoval(
      removals
        .map((full) => relative(mirrorDir, full).replaceAll('\\', '/'))
        .sort(),
      remote,
    );
    if (ask.confirm.id !== confirmed) throw ask;
  }
  for (const full of removals) {
    signal.throwIfAborted();
    await fs.unlink(full);
    result.removed++;
  }
  return result;
}

/**
 * seedMirror fills `mirrorDir` with the memory copies under `from`/bots, so
 * the delete guard above compares with what is already backed up. Links and
 * anything but the backup's own Markdown copies are left out.
 */
export async function seedMirror(
  from: string,
  mirrorDir: string,
  signal: AbortSignal,
): Promise<void> {
  const source = join(from, BOTS_DIR);
  if (!(await plainDirectory(source))) return;
  for (const bot of await fs.readdir(source)) {
    const copy = join(source, bot, MIRROR_DIR);
    if (!(await plainDirectory(copy))) continue;
    const files: Found[] = [];
    await markdown(copy, '', true, files, signal);
    for (const file of files) {
      if (file.skip) continue;
      const target = join(
        mirrorDir,
        BOTS_DIR,
        bot,
        MIRROR_DIR,
        ...file.path.split('/'),
      );
      await fs.mkdir(dirname(target), { recursive: true });
      await fs.copyFile(file.full, target);
    }
  }
}

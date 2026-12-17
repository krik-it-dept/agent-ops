// Step 1 of a backup: copy each bot's SOUL.md, MEMORY.md and memory/**/*.md
// into <agent-skills>/bots/<bot>/memory-copy.
// Only allowlisted Markdown is read; links, hard links, excluded names,
// large files, non-text and secret-looking files are skipped and reported.
// Copies whose source is gone are removed, so the copy mirrors the bot.

import { randomUUID } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import { dirname, join, parse, sep } from 'node:path';
import type { BackupSkip } from '../../../shared/contracts/dto';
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
  relative: string,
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
    const path = relative + name;
    if (!relative) {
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
 * `<skillsDir>/bots/<folder>/memory-copy`. `skillsDir` must already exist;
 * only its bots folder may be created.
 */
export async function copyBotMemory(
  botsRoot: string,
  skillsDir: string,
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
  if (!(await plainDirectory(skillsDir)))
    throw new Error('The Agent data folder is missing or is a link.');
  const destination = join(skillsDir, BOTS_DIR);
  if (!(await plainDirectory(destination, { create: true })))
    throw new Error('The bots folder in the Agent data folder is a link.');

  // Copies of bots that are gone stay listed, so their files are removed.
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
    if (source) {
      const files: Found[] = [];
      await markdown(source, '', false, files, signal);
      for (const file of files) {
        if (file.skip) {
          skip(file.path, file.skip);
          continue;
        }
        const read = await readChecked(file.full);
        if ('skip' in read) {
          skip(file.path, read.skip);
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
      for (const copy of copies) {
        if (copy.skip === 'link') skip(copy.path, 'destination link');
        else if (!copy.skip && !kept.has(copy.path.toLowerCase())) {
          await fs.unlink(copy.full);
          result.removed++;
        }
      }
    }
  }
  return result;
}

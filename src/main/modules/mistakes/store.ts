// Monthly append-only JSON Lines files: <logs>\<kind>\YYYY-MM.jsonl. Writers
// append one complete line in a single write; nothing ever rewrites a line.
// No folder or file on the way may be a link, so a log can never be redirected
// outside the data folder.

import { promises as fs } from 'node:fs';
import path from 'node:path';

export const MISTAKES_DIR_NAME = 'mistakes';
export const PROOFS_DIR_NAME = 'proofs';
export const LOGS_DIR_NAME = 'logs';
export const SCORECARDS_DIR_NAME = 'scorecards';
export const DRAFTS_DIR_NAME = 'drafts';
/** A draft or snapshot file is never larger than this. */
export const MAX_SMALL_FILE_BYTES = 1024 * 1024;
/** One month's file stops taking records at this size. */
export const MAX_MONTH_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_LINE_BYTES = 16 * 1024;
/** At most this many monthly files are read. */
export const MAX_MONTHS = 13;

export interface LogPaths {
  /** The folder nothing is ever written outside of. */
  root: string;
  /** The fallback data folder may be created; an Agent data folder must exist. */
  createRoot: boolean;
  mistakes: string;
  proofs: string;
  /** Frozen weekly scorecards, YYYY-Www.json. */
  scorecards: string;
  /** Fix rules the owner approved. */
  drafts: string;
}

/**
 * logPaths names the log folders: <agent data folder>\logs\mistakes, \proofs
 * and \scorecards plus <agent data folder>\drafts when the owner set an Agent
 * data folder, otherwise mistakes\, proofs\, scorecards\ and drafts\ in the
 * Agent Ops data folder.
 */
export function logPaths(dataDir: string, agentDataDir: string): LogPaths {
  const root = agentDataDir ? path.resolve(agentDataDir) : dataDir;
  const base = agentDataDir ? path.join(root, LOGS_DIR_NAME) : root;
  return {
    root,
    createRoot: !agentDataDir,
    mistakes: path.join(base, MISTAKES_DIR_NAME),
    proofs: path.join(base, PROOFS_DIR_NAME),
    scorecards: path.join(base, SCORECARDS_DIR_NAME),
    drafts: path.join(root, DRAFTS_DIR_NAME),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
/** The month a record written at this time belongs to, in UTC. */
export const monthName = (at: Date): string =>
  `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}`;

async function plainFolder(dir: string): Promise<void> {
  const info = await fs.lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error('The log folder must be a regular folder, not a link.');
}

/** Creates the folder chain under root, refusing links on the way. */
async function ensureFolder(root: string, dir: string): Promise<void> {
  const rel = path.relative(root, dir);
  if (rel.startsWith('..') || path.isAbsolute(rel))
    throw new Error('The log folder is outside the data folder.');
  let current = root;
  await plainFolder(current);
  // One level at a time: a link is refused before anything is created through it.
  for (const part of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      await fs.mkdir(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    await plainFolder(current);
  }
}

/**
 * appendRecord appends one JSON line to this month's file under dir. A line
 * cut by a crash gets a newline first and stays one skipped line.
 */
export async function appendRecord(
  paths: Pick<LogPaths, 'root' | 'createRoot'>,
  dir: string,
  at: Date,
  value: unknown,
): Promise<void> {
  if (paths.createRoot) await fs.mkdir(paths.root, { recursive: true });
  try {
    await plainFolder(paths.root);
  } catch {
    throw new Error(
      `The Agent data folder ${paths.root} does not exist or is a link.`,
    );
  }
  await ensureFolder(paths.root, dir);
  const line = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(line) - 1 > MAX_LINE_BYTES)
    throw new Error('The record is too large.');
  const file = path.join(dir, `${monthName(at)}.jsonl`);
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink())
      throw new Error('A log file must be a regular file, not a link.');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const handle = await fs.open(file, 'a+');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink > 1)
      throw new Error('A log file must be a regular file without links.');
    let prefix = '';
    if (info.size > 0) {
      const last = Buffer.alloc(1);
      await handle.read(last, 0, 1, info.size - 1);
      if (last[0] !== 0x0a) prefix = '\n';
    }
    if (info.size + Buffer.byteLength(prefix + line) > MAX_MONTH_FILE_BYTES)
      throw new Error("This month's log is full.");
    await handle.appendFile(prefix + line);
  } finally {
    await handle.close();
  }
}

/**
 * createFile writes a new file under dir (inside the data folder) and never
 * replaces one: it returns false when the name already exists. Folders on the
 * way are created one level at a time and may not be links.
 */
export async function createFile(
  paths: Pick<LogPaths, 'root' | 'createRoot'>,
  dir: string,
  name: string,
  text: string,
): Promise<boolean> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(name) || name.includes('..'))
    throw new Error('The file name is not valid.');
  if (Buffer.byteLength(text) > MAX_SMALL_FILE_BYTES)
    throw new Error('The file is too large.');
  if (paths.createRoot) await fs.mkdir(paths.root, { recursive: true });
  try {
    await plainFolder(paths.root);
  } catch {
    throw new Error(
      `The Agent data folder ${paths.root} does not exist or is a link.`,
    );
  }
  await ensureFolder(paths.root, dir);
  try {
    await fs.writeFile(path.join(dir, name), text, { flag: 'wx' });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

/**
 * writeFileOnce writes dir\name atomically (a temporary file, then a link or
 * rename into place) unless the file already holds content `keep` accepts:
 * a valid file is never overwritten, an invalid one is replaced. Returns true
 * when it wrote. Folders on the way are created and may not be links.
 */
export async function writeFileOnce(
  paths: Pick<LogPaths, 'root' | 'createRoot'>,
  dir: string,
  name: string,
  text: string,
  keep: (existing: string) => boolean,
): Promise<boolean> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(name) || name.includes('..'))
    throw new Error('The file name is not valid.');
  if (Buffer.byteLength(text) > MAX_SMALL_FILE_BYTES)
    throw new Error('The file is too large.');
  if (paths.createRoot) await fs.mkdir(paths.root, { recursive: true });
  try {
    await plainFolder(paths.root);
  } catch {
    throw new Error(
      `The Agent data folder ${paths.root} does not exist or is a link.`,
    );
  }
  await ensureFolder(paths.root, dir);
  const target = path.join(dir, name);
  const valid = async () => {
    const existing = await readSmallFile(target);
    return existing !== null && keep(existing);
  };
  if (await valid()) return false;
  const temp = path.join(
    dir,
    `.${name}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  await fs.writeFile(temp, text, { flag: 'wx' });
  try {
    let exists = true;
    try {
      await fs.lstat(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      exists = false;
    }
    if (!exists) {
      try {
        // A link fails when another writer got there first, so a valid file
        // written meanwhile is never replaced.
        await fs.link(temp, target);
        return true;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') {
          if (await valid()) return false;
        } else if (
          !['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS'].includes(code ?? '')
        )
          throw err;
      }
    }
    await fs.rename(temp, target);
    return true;
  } finally {
    await fs.rm(temp, { force: true });
  }
}

/** readSmallFile reads a regular file (never a link) of at most 1 MiB, or returns null. */
export async function readSmallFile(file: string): Promise<string | null> {
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    if (info.size > MAX_SMALL_FILE_BYTES) return null;
    const text = await fs.readFile(file, 'utf8');
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return null;
  }
}

/** The names in a folder that is not a link, or [] when it is missing. */
export async function listFolder(dir: string): Promise<string[]> {
  try {
    await plainFolder(dir);
    return await fs.readdir(dir);
  } catch {
    return [];
  }
}

/**
 * A problem while reading a log, with the latest time the records it left out
 * could have been written: a bad line's own time when it can still be read,
 * else the end of its monthly file (writers append each record to the file of
 * its own month), or Infinity when even the month is not known.
 */
export interface LogDamage {
  problem: string;
  latest: number;
}

export interface ReadResult<T> {
  records: T[];
  /** Plain sentences about files that could not be read. */
  problems: string[];
  /** The same problems, each with the latest time it may hide records from. */
  damage: LogDamage[];
}

/** The start of the next UTC month after a YYYY-MM file name. */
function monthEnd(name: string): number {
  const year = Number(name.slice(0, 4));
  const month = Number(name.slice(5, 7));
  return Date.UTC(year, month, 1);
}

const AT_FIELD =
  /"at"\s*:\s*"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)"/;

/**
 * lineTime returns the time a bad line was written when it still shows its own
 * ISO "at" inside its file's month, else null. Records put "at" near the start,
 * so a line cut by a crash usually still has it.
 */
function lineTime(line: string, name: string): number | null {
  const found = AT_FIELD.exec(line);
  if (!found) return null;
  const at = Date.parse(found[1]!);
  const end = monthEnd(name);
  const start = Date.UTC(
    Number(name.slice(0, 4)),
    Number(name.slice(5, 7)) - 1,
    1,
  );
  return Number.isFinite(at) && at >= start && at < end ? at : null;
}

/**
 * readRecords reads the newest monthly files (at most `months`), oldest
 * first, keeping lines that pass the check. A missing folder has no records.
 */
export async function readRecords<T>(
  dir: string,
  check: (v: unknown) => v is T,
  months = MAX_MONTHS,
): Promise<ReadResult<T>> {
  const damage: LogDamage[] = [];
  const problem = (text: string, latest: number) =>
    damage.push({ problem: text, latest });
  const result = (records: T[]): ReadResult<T> => ({
    records,
    problems: damage.map((d) => d.problem),
    damage,
  });
  let names: string[];
  try {
    await plainFolder(dir);
    names = await fs.readdir(dir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return result([]);
    problem(`The log folder ${dir} could not be read.`, Infinity);
    return result([]);
  }
  const files = names
    .filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n))
    .sort()
    .slice(-Math.max(1, Math.min(months, MAX_MONTHS)));
  const records: T[] = [];
  for (const name of files) {
    const file = path.join(dir, name);
    const end = monthEnd(name);
    try {
      const info = await fs.lstat(file);
      if (!info.isFile() || info.isSymbolicLink()) {
        problem(`${name} is not a regular file and was skipped.`, end);
        continue;
      }
      if (info.size > MAX_MONTH_FILE_BYTES + MAX_LINE_BYTES) {
        problem(`${name} is too large and was skipped.`, end);
        continue;
      }
      let text = await fs.readFile(file, 'utf8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      // A cut, foreign or invalid line is skipped, and the owner is told.
      // Each bad line is dated by its own "at" when it still shows one.
      let bad = 0;
      let latest = -Infinity;
      const skip = (line: string) => {
        bad++;
        latest = Math.max(latest, lineTime(line, name) ?? end);
      };
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
          skip(line.slice(0, 512));
          continue;
        }
        try {
          const value: unknown = JSON.parse(line);
          if (check(value)) records.push(value);
          else skip(line);
        } catch {
          skip(line);
        }
      }
      if (bad)
        problem(
          `${bad} ${bad === 1 ? 'line' : 'lines'} in ${name} could not be read and ${bad === 1 ? 'was' : 'were'} left out.`,
          latest,
        );
    } catch {
      problem(`${name} could not be read.`, end);
    }
  }
  return result(records);
}

/** The newest change time of the monthly files, or 0; used to notice new records. */
export async function stamp(dir: string): Promise<string> {
  try {
    const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl'));
    const parts: string[] = [];
    for (const n of names) {
      const info = await fs.lstat(path.join(dir, n));
      parts.push(`${n}:${info.size}:${info.mtimeMs}`);
    }
    return parts.sort().join('|');
  } catch {
    return '';
  }
}

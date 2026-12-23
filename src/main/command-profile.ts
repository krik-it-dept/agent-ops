import {
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

/**
 * Command mode (`--report`, `--handoff`, `--hook`) needs a Chromium profile
 * folder, but Chromium keeps writing to it while it shuts down, so a per-call
 * folder cannot be removed reliably. Instead each call claims a slot folder
 * under one parent in the temporary folder and never removes it: the folder is
 * reused by a later call. A slot belongs to one process at a time, recorded in
 * a lock file holding that process id; a lock whose process has ended is free.
 * Concurrent calls therefore never share a folder and never wait, and the
 * number of folders is bounded by the peak number of simultaneous calls.
 */
export const COMMAND_PROFILE_PARENT = 'agent-ops-command';

export interface CommandProfileOptions {
  tempDir: string;
  pid: number;
  isAlive?: (pid: number) => boolean;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function claimCommandProfile(options: CommandProfileOptions): string {
  const { tempDir, pid, isAlive = processAlive } = options;
  const parent = join(tempDir, COMMAND_PROFILE_PARENT);
  // Not recursive: a missing temporary folder must fail, as it always did.
  try {
    mkdirSync(parent);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  for (let slot = 0; ; slot++) {
    const folder = join(parent, `slot-${slot}`);
    if (!claimLock(`${folder}.lock`, pid, isAlive)) continue;
    mkdirSync(folder, { recursive: true });
    return folder;
  }
}

/** True when the lock file is free: no call owns it, or its owner has ended. */
function isStale(
  lock: string,
  pid: number,
  isAlive: (pid: number) => boolean,
): boolean {
  const owner = Number.parseInt(safeRead(lock), 10);
  // An empty lock is a claim still being written; only an old one is stale.
  if (!Number.isFinite(owner)) return !recentlyChanged(lock);
  return owner === pid || !isAlive(owner);
}

function claimLock(
  lock: string,
  pid: number,
  isAlive: (pid: number) => boolean,
): boolean {
  try {
    writeFileSync(lock, String(pid), { flag: 'wx' });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  if (!isStale(lock, pid, isAlive)) return false;
  // Taking over a stale lock is serialised by a second exclusive file, and the
  // lock is judged again inside it, so two calls can never both take it over.
  // The loser simply uses the next slot.
  const mutex = `${lock}.takeover`;
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(mutex, String(pid), { flag: 'wx' });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      // A takeover lasts milliseconds; an old mutex means a call died inside it.
      if (attempt > 0 || recentlyChanged(mutex)) return false;
      try {
        unlinkSync(mutex);
      } catch {
        return false;
      }
    }
  }
  try {
    if (!isStale(lock, pid, isAlive)) return false;
    writeFileSync(lock, String(pid));
    return true;
  } finally {
    try {
      unlinkSync(mutex);
    } catch {
      /* Already gone. */
    }
  }
}

function safeRead(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function recentlyChanged(file: string): boolean {
  try {
    return Date.now() - statSync(file).mtimeMs < 5_000;
  } catch {
    return false;
  }
}

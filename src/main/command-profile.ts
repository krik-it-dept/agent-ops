import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
} from 'node:fs';
import { join } from 'node:path';

/**
 * Command mode (`--report`, `--handoff`, `--hook`) needs a Chromium profile
 * folder, but Chromium keeps writing to it while it shuts down, so a per-call
 * folder cannot be removed reliably. Instead each call claims a slot folder
 * under one parent in the temporary folder and never removes it: a later call
 * reuses it.
 *
 * A slot belongs to the call that holds `slot-N.lock` open with an exclusive
 * share mode (libuv `UV_FS_O_EXLOCK`, Windows share mode 0). Windows releases
 * it the moment the process ends, however it ends, so there are no stale
 * locks, no process ids to check and no takeover to race for; the content of
 * an old lock file is never read. Concurrent calls get different slots and
 * never wait.
 *
 * Claiming never fails a call because of a bad slot (a plain file, no
 * permission, a link): that slot is skipped, and when no slot works the call
 * gets its own folder as before. Only an unusable temporary folder throws.
 */
export const COMMAND_PROFILE_PARENT = 'agent-ops-command';
export const MAX_COMMAND_SLOTS = 128;
/** libuv `UV_FS_O_EXLOCK`: not in `fs.constants`, honoured on Windows only. */
const EXCLUSIVE = 0x10000000;

export interface CommandProfile {
  folder: string;
  /** Gives the slot back early. A command-mode process never needs this. */
  release(): void;
}

export interface CommandProfileOptions {
  tempDir: string;
  maxSlots?: number;
  /** Injected so tests can run the Windows-only locking path or the fallback. */
  platform?: NodeJS.Platform;
}

export function claimCommandProfile(
  options: CommandProfileOptions,
): CommandProfile {
  const {
    tempDir,
    maxSlots = MAX_COMMAND_SLOTS,
    platform = process.platform,
  } = options;
  const parent = join(tempDir, COMMAND_PROFILE_PARENT);
  if (platform === 'win32' && usableDirectory(parent, true)) {
    for (let slot = 0; slot < maxSlots; slot++) {
      const folder = join(parent, `slot-${slot}`);
      let handle: number;
      try {
        handle = openSync(
          `${folder}.lock`,
          constants.O_CREAT | constants.O_RDWR | EXCLUSIVE,
        );
      } catch {
        continue; // In use by another call, or not usable: next slot.
      }
      if (usableDirectory(folder, false)) {
        return { folder, release: () => closeQuietly(handle) };
      }
      closeQuietly(handle);
    }
  }
  // One folder for this call alone. A missing temporary folder still throws.
  return {
    folder: mkdtempSync(join(tempDir, 'agent-ops-report-')),
    release: () => undefined,
  };
}

/** True when `folder` is a real directory (not a file or link), creating it if wanted. */
function usableDirectory(folder: string, parentFolder: boolean): boolean {
  try {
    // A missing temporary folder must not be created here: it is an error.
    mkdirSync(folder, { recursive: !parentFolder });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return false;
  }
  try {
    return lstatSync(folder).isDirectory();
  } catch {
    return false;
  }
}

function closeQuietly(handle: number): void {
  try {
    closeSync(handle);
  } catch {
    /* Already closed. */
  }
}

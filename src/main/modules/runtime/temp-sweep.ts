// Versions up to 1.4.0 left a browser profile folder in Temp for each command
// and health check (0.6 to 1.1 MB). Commands now reuse a few folders or need
// none (command-profile.ts); this removes the old ones, and the folder of its
// own that a command gets when no reusable one is free.

import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** mkdtemp adds exactly six characters; test folders and other names do not match. */
const NAME = /^agent-ops-(report|health-profile)-[A-Za-z0-9]{6}$/;
const MIN_AGE_MS = 60 * 60 * 1000;

/**
 * Deletes such folders older than one hour and returns how many went. Links,
 * younger folders and folders in use stay. It never throws.
 */
export async function sweepCommandProfiles(
  temp: string,
  now = Date.now(),
): Promise<number> {
  let removed = 0;
  const names = await readdir(temp).catch(() => []);
  for (const name of names) {
    if (!NAME.test(name)) continue;
    const folder = join(temp, name);
    try {
      const info = await lstat(folder);
      if (!info.isDirectory()) continue;
      if (now - Math.max(info.birthtimeMs, info.mtimeMs) < MIN_AGE_MS) continue;
      await rm(folder, { recursive: true, force: true });
      removed++;
    } catch {
      /* In use, or already gone; the next run tries again. */
    }
  }
  return removed;
}

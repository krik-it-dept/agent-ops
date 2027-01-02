// Keeps the last good Orca answers in the cache file paths.ts names, written
// atomically, so the Bots view still shows data while Orca is closed.

import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../../lib/safe-io';
import type { CliBot, CliEvent, CliItem } from './cli';
import { cacheFile } from './paths';

export const CACHE_VERSION = 1;
/** Event history kept per item; older events are dropped. */
export const MAX_EVENTS_PER_ITEM = 200;

export interface ItemHistory {
  lastEventId: string | null;
  events: CliEvent[];
}
export interface OrcaCache {
  v: typeof CACHE_VERSION;
  /** Last successful read of the bot list, ISO time or ''. */
  checkedAt: string;
  bots: CliBot[];
  /** Per bot: open items plus recently closed ones. */
  items: Record<string, CliItem[]>;
  /** Per bot: newest chat activity, epoch ms. */
  chats: Record<string, number>;
  /**
   * Bots of this PC the last read could not get: their items and chats above
   * are from the time in `checkedAt` ('' when they were never read).
   */
  unread: Record<string, { checkedAt: string; error: string }>;
  /** Per item UID. */
  history: Record<string, ItemHistory>;
}

export function emptyCache(): OrcaCache {
  return {
    v: CACHE_VERSION,
    checkedAt: '',
    bots: [],
    items: {},
    chats: {},
    unread: {},
    history: {},
  };
}

export async function loadCache(dataDir: string): Promise<OrcaCache> {
  try {
    const value = JSON.parse(
      await readFile(cacheFile(dataDir), 'utf8'),
    ) as Partial<OrcaCache>;
    if (value?.v !== CACHE_VERSION || !Array.isArray(value.bots))
      return emptyCache();
    return {
      ...emptyCache(),
      ...value,
      checkedAt: typeof value.checkedAt === 'string' ? value.checkedAt : '',
    } as OrcaCache;
  } catch {
    return emptyCache();
  }
}

export async function saveCache(
  dataDir: string,
  cache: OrcaCache,
): Promise<void> {
  await writeFileAtomic(cacheFile(dataDir), JSON.stringify(cache));
}

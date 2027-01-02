// Refreshes the Orca cache on a timer (every 2 minutes while the window is
// visible, every 10 minutes while hidden), backfills item history in the
// background with at most 2 calls at once, and answers bots:list/bots:get.

import type {
  BotDetail,
  BotsResponse,
  OrcaStatus,
  SessionSummary,
} from '../../../shared/contracts';
import {
  emptyCache,
  loadCache,
  MAX_EVENTS_PER_ITEM,
  saveCache,
  type OrcaCache,
} from './cache';
import {
  listBots,
  listChats,
  listItems,
  OrcaRefusal,
  showItem,
  type CliBot,
  type CliEvent,
  type CliItem,
  type OrcaRunner,
} from './cli';
import { BotFiles } from './files';
import { isOpen, readBot, readBots } from './read';
import { BotsWatcher } from './watch';
import { botsDir } from './paths';

export const VISIBLE_REFRESH_MS = 2 * 60_000;
export const HIDDEN_REFRESH_MS = 10 * 60_000;
export const MAX_CONCURRENT_CALLS = 2;
/** Showing the window again refreshes at most this often. */
export const RESTORE_THROTTLE_MS = 30_000;
/** History pages read per item in one backfill. */
export const MAX_HISTORY_PAGES = 20;
/** Orca lists at most this many items per bot (`--limit 100`). */
export const ITEM_LIST_CAP = 100;
/**
 * A closed item that drops out of the newest 100 stays cached this long after
 * it closed: a week plus the scorecard's 28-day freeze window, so a week that
 * is not frozen yet still counts it.
 */
export const KEEP_CLOSED_MS = 35 * 24 * 60 * 60 * 1000;

/** One shared limiter: at most limit Orca calls run at once, whoever asks. */
export function limitRunner(runner: OrcaRunner, limit: number): OrcaRunner {
  let running = 0;
  const queue: (() => void)[] = [];
  return async (args) => {
    // A freed slot passes straight to the next waiter, so running never drops
    // below the limit while someone waits and no newcomer can slip in.
    if (running >= limit) await new Promise<void>((r) => queue.push(r));
    else running++;
    try {
      return await runner(args);
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  };
}

export interface OrcaServiceOptions {
  dataDir: string;
  /** The home folder that holds the bot folders; tests pass a temporary folder. */
  homeDir: string;
  /** null turns Orca calls off; the folders are still read. */
  runner: OrcaRunner | null;
  files?: BotFiles;
  sessions?: () => Promise<SessionSummary[]>;
  changed(event: { checkedAt: string }): void;
  log?: (category: string, error?: unknown) => void;
  now?: () => Date;
  /** Off in tests that drive refresh() themselves. */
  watch?: boolean;
  /** Timed refreshes; defaults to watch. */
  schedule?: boolean;
}

async function pool<T>(
  values: T[],
  limit: number,
  run: (value: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, values.length) }, async () => {
      while (next < values.length) await run(values[next++]!);
    }),
  );
}

export class OrcaService {
  private cache: OrcaCache = emptyCache();
  private status: OrcaStatus = { reachable: false, checkedAt: '', error: '' };
  private readonly files: BotFiles;
  private refreshing: Promise<void> | undefined;
  private backfilling: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private visible = true;
  private stopped = false;
  private loaded: Promise<void> | undefined;
  private watcher: BotsWatcher | undefined;
  private readonly runner: OrcaRunner | null;
  private lastFetchAt = 0;
  /** The last logged problem per bot ID ('' for Orca itself), so each is logged once. */
  private readonly logged = new Map<string, string>();

  constructor(private readonly options: OrcaServiceOptions) {
    this.files = options.files ?? new BotFiles();
    this.runner = options.runner
      ? limitRunner(options.runner, MAX_CONCURRENT_CALLS)
      : null;
    if (!options.runner)
      this.status.error = 'Agent Ops does not read Orca in this build.';
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private load(): Promise<void> {
    return (this.loaded ??= loadCache(this.options.dataDir).then((cache) => {
      this.cache = cache;
      this.status.checkedAt = cache.checkedAt;
    }));
  }

  async start(): Promise<void> {
    await this.load();
    if (this.options.watch !== false) {
      this.watcher = new BotsWatcher(botsDir(this.options.homeDir), {
        files: this.files,
        changed: () => this.emit(),
      });
      await this.watcher.start();
    }
    void this.refresh();
  }

  /** Window shown or hidden: the next refresh comes 2 or 10 minutes after the last. */
  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (
      visible &&
      !this.refreshing &&
      this.now().getTime() - this.lastFetchAt >= RESTORE_THROTTLE_MS
    )
      void this.refresh();
    else this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.stopped || (this.options.schedule ?? this.options.watch) === false)
      return;
    this.timer = setTimeout(
      () => void this.refresh(),
      this.visible ? VISIBLE_REFRESH_MS : HIDDEN_REFRESH_MS,
    );
    this.timer.unref?.();
  }

  private emit(): void {
    if (!this.stopped)
      this.options.changed({ checkedAt: this.status.checkedAt });
  }

  refresh(): Promise<void> {
    return (this.refreshing ??= this.load()
      .then(() => this.fetch())
      .finally(() => {
        this.refreshing = undefined;
        this.schedule();
      }));
  }

  private async fetch(): Promise<void> {
    const runner = this.runner;
    if (!runner || this.stopped) return;
    this.lastFetchAt = this.now().getTime();
    const before = this.status;
    try {
      const { bots, unreachable } = await listBots(runner);
      const items: OrcaCache['items'] = {};
      const chats: OrcaCache['chats'] = {};
      const unread: OrcaCache['unread'] = {};
      const readBot = async (bot: CliBot) => {
        const all = await listItems(runner, bot.id, true);
        let list = all.items;
        const openCount = Object.entries(all.counts)
          .filter(([status]) => isOpen(status))
          .reduce((sum, [, n]) => sum + n, 0);
        // Open items older than the newest 100 changes need the open-only list.
        if (openCount > list.filter((i) => isOpen(i.status)).length) {
          const open = await listItems(runner, bot.id, false);
          const seen = new Set(list.map((i) => i.uid));
          list = [...list, ...open.items.filter((i) => !seen.has(i.uid))];
        }
        // A full list leaves older items out; keep their cached copies (and
        // history) for a while. A shorter list is complete: what is missing is gone.
        if (all.items.length >= ITEM_LIST_CAP) {
          const seen = new Set(list.map((i) => i.uid));
          const keepAfter = this.now().getTime() - KEEP_CLOSED_MS;
          list = [
            ...list,
            ...(this.cache.items[bot.id] ?? []).filter(
              (i) =>
                !seen.has(i.uid) &&
                !isOpen(i.status) &&
                (i.closedAt || i.updatedAt) >= keepAfter,
            ),
          ];
        }
        items[bot.id] = list;
        try {
          chats[bot.id] = Math.max(
            0,
            ...(await listChats(runner, bot.id)).map((c) => c.lastActivityAt),
          );
        } catch {
          /* Chat activity is optional. */
        }
      };
      // This Orca only knows the items of its own bots.
      const local = bots.filter((b) => !b.server);
      let silent = 0;
      let failure: unknown;
      await pool(local, MAX_CONCURRENT_CALLS, async (bot) => {
        try {
          await readBot(bot);
          this.logged.delete(bot.id);
        } catch (e) {
          // One bot must not stop the others: it keeps its last data.
          if (!(e instanceof OrcaRefusal)) silent++;
          failure = e;
          const error =
            e instanceof Error ? e.message : 'Orca could not read this bot.';
          unread[bot.id] = {
            checkedAt:
              this.cache.unread[bot.id]?.checkedAt ??
              (this.cache.items[bot.id] ? this.cache.checkedAt : ''),
            error,
          };
          items[bot.id] = this.cache.items[bot.id] ?? [];
          if (this.cache.chats[bot.id] !== undefined)
            chats[bot.id] = this.cache.chats[bot.id]!;
          this.logOnce(bot.id, `Orca could not read bot ${bot.id}`, e);
        }
      });
      if (this.stopped) return;
      // No answer for any bot: Orca itself went away after the list.
      if (local.length && silent === local.length) throw failure;
      // A paired server that is off is left out of the list; its bots stay.
      bots.push(
        ...this.cache.bots.filter(
          (b) =>
            b.server &&
            unreachable.includes(b.server) &&
            !bots.some((x) => x.id === b.id),
        ),
      );
      const checkedAt = this.now().toISOString();
      const live = new Set(
        Object.values(items).flatMap((list) => list.map((i) => i.uid)),
      );
      const history = Object.fromEntries(
        Object.entries(this.cache.history).filter(([uid]) => live.has(uid)),
      );
      const changed =
        !before.reachable ||
        JSON.stringify([
          this.cache.bots,
          this.cache.items,
          this.cache.chats,
          this.cache.unread,
        ]) !== JSON.stringify([bots, items, chats, unread]);
      this.cache = {
        ...this.cache,
        checkedAt,
        bots,
        items,
        chats,
        unread,
        history,
      };
      this.logged.delete('');
      this.status = { reachable: true, checkedAt, error: '' };
      await this.save();
      if (changed) this.emit();
      void this.backfill();
    } catch (e) {
      this.status = {
        reachable: false,
        checkedAt: this.cache.checkedAt,
        error: 'Orca is not reachable. Is Orca running?',
      };
      this.logOnce('', 'Orca could not be read', e);
      if (before.reachable || before.error !== this.status.error) this.emit();
    }
  }

  private logOnce(key: string, category: string, error: unknown): void {
    const text = error instanceof Error ? error.message : String(error);
    if (this.logged.get(key) === text) return;
    this.logged.set(key, text);
    this.options.log?.(category, error);
  }

  private async save(): Promise<void> {
    try {
      await saveCache(this.options.dataDir, this.cache);
    } catch (e) {
      this.options.log?.('Orca cache could not be saved', e);
    }
  }

  /** Item history, fetched only after each item's last known event. */
  backfill(): Promise<void> {
    return (this.backfilling ??= this.runBackfill().finally(() => {
      this.backfilling = undefined;
    }));
  }

  private async runBackfill(): Promise<void> {
    const runner = this.runner;
    if (!runner) return;
    const pending: CliItem[] = Object.values(this.cache.items)
      .flat()
      .filter(
        (i) =>
          i.lastEventId &&
          this.cache.history[i.uid]?.lastEventId !== i.lastEventId,
      );
    let changed = false;
    await pool(pending, MAX_CONCURRENT_CALLS, async (item) => {
      if (this.stopped) return;
      const known = this.cache.history[item.uid];
      try {
        const fetched: CliEvent[] = [];
        let after = known?.lastEventId ?? null;
        for (let page = 0; page < MAX_HISTORY_PAGES && !this.stopped; page++) {
          const shown = await showItem(runner, item.uid, after);
          if (!shown.events.length) break;
          fetched.push(...shown.events);
          after = shown.events.at(-1)!.id;
          if (after === item.lastEventId) break;
        }
        const events = [...(known?.events ?? []), ...fetched].slice(
          -MAX_EVENTS_PER_ITEM,
        );
        this.cache.history[item.uid] = {
          lastEventId: events.at(-1)?.id ?? item.lastEventId,
          events,
        };
        changed = true;
      } catch (e) {
        this.options.log?.('Orca item history could not be read', e);
      }
    });
    if (changed && !this.stopped) {
      await this.save();
      this.emit();
    }
  }

  private async context() {
    await this.load();
    let sessions: SessionSummary[] = [];
    try {
      sessions = (await this.options.sessions?.()) ?? [];
    } catch {
      /* Sessions are optional. */
    }
    return {
      homeDir: this.options.homeDir,
      files: this.files,
      cache: this.cache,
      status: { ...this.status },
      sessions,
    };
  }

  async list(): Promise<BotsResponse> {
    return readBots(await this.context());
  }

  async get(id: string): Promise<BotDetail | null> {
    return readBot(await this.context(), id);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.watcher?.stop();
    await Promise.allSettled([this.refreshing, this.backfilling]);
  }
}

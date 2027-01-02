// Notices bot folder changes: fs.watch for speed plus a 60 s poll that
// compares sizes and times of the allowlisted files (lstat only, nothing is
// opened), because Windows can drop watch events.

import { watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import type { BotFiles } from './files';
import { allowedBotFile, BOT_FILE, MEMORY_FILE, ROLE_FILE } from './paths';

export const POLL_MS = 60_000;

export interface BotsWatcherOptions {
  files: BotFiles;
  changed(): void;
  pollMs?: number;
  debounceMs?: number;
  /** Tests turn the native watcher off and call poll() themselves. */
  native?: boolean;
}

export class BotsWatcher {
  private watcher: FSWatcher | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private signature = '';
  private stopped = false;

  constructor(
    private readonly dir: string,
    private readonly options: BotsWatcherOptions,
  ) {}

  async start(): Promise<void> {
    this.signature = await this.inspect();
    if (this.options.native !== false) this.attach();
    this.timer = setInterval(
      () => void this.poll(),
      this.options.pollMs ?? POLL_MS,
    );
    this.timer.unref?.();
  }

  private attach(): void {
    if (this.watcher || this.stopped) return;
    try {
      this.watcher = watch(
        this.dir,
        { recursive: true, persistent: false },
        (_event, name) => {
          const path = String(name ?? '').replace(/\\/g, '/');
          const inner = path.split('/').slice(1).join('/');
          // Only changes to files the reader may open, or to the folder list, matter.
          if (!inner || allowedBotFile(inner)) this.invalidate();
        },
      );
      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = undefined;
      });
    } catch {
      /* The folder may not exist yet; polling notices when it appears. */
    }
  }

  private invalidate(): void {
    if (this.stopped) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(
      () => void this.poll(),
      this.options.debounceMs ?? 300,
    );
    this.debounce.unref?.();
  }

  /** Compares the current signature with the last one and reports a change. */
  async poll(): Promise<boolean> {
    if (this.stopped) return false;
    const next = await this.inspect();
    if (this.options.native !== false) this.attach();
    if (next === this.signature || this.stopped) return false;
    this.signature = next;
    this.options.changed();
    return true;
  }

  private async inspect(): Promise<string> {
    const files = this.options.files;
    const parts: unknown[] = [];
    for (const folder of await files.botFolders(this.dir)) {
      const botDir = join(this.dir, folder);
      parts.push(folder);
      const paths = [
        BOT_FILE,
        ROLE_FILE,
        MEMORY_FILE,
        ...(await files.memoryPaths(botDir)),
      ];
      for (const path of paths)
        parts.push(path, await files.stamp(botDir, path));
    }
    return JSON.stringify(parts);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    this.watcher?.close();
    this.watcher = undefined;
  }
}

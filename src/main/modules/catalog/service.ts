// The Rules & skills catalog: a read-only view of every rule and skill file,
// where it lives, who can load it and what git says about it. It never writes.

import { join } from 'node:path';
import type {
  CatalogContent,
  CatalogItem,
  CatalogResponse,
} from '../../../shared/contracts/dto';
import { BotFiles, type BotFs } from '../orca/files';
import type { GitRunner } from '../plans/git';
import { buildItems } from './build';
import {
  CHANGELOG,
  ForeignRepository,
  parseChangelog,
  readGit,
  type ChangelogLine,
  type GitState,
} from './git';
import { botsDir, type CatalogHomes } from './paths';
import {
  folderOf,
  listRoots,
  nodeCatalogFs,
  readContent,
  realRoots,
  scan,
  type CatalogFs,
} from './scan';

export interface CatalogServiceOptions {
  /** Resolved on each read, so a changed Tasks folder moves agent-skills too. */
  homes(): Promise<CatalogHomes>;
  /** null: git is not called and git flags stay off. */
  git: GitRunner | null;
  /** Versions the app itself ships, e.g. { 'task-plan': '6' }. */
  shipped: Record<string, string>;
  fs?: CatalogFs;
  botFs?: BotFs;
  now?: () => Date;
  /** The file cap; tests lower it. */
  maxFiles?: number;
  log?: (category: string, error?: unknown) => void;
}

const FRESH_MS = 15_000;

export class CatalogService {
  private last: {
    at: number;
    response: CatalogResponse;
    /** The real catalog root folders of that read; content stays inside them. */
    roots: string[];
  } | null = null;
  private running: Promise<CatalogResponse> | null = null;
  private readonly fs: CatalogFs;
  private readonly bots: BotFiles;

  constructor(private readonly options: CatalogServiceOptions) {
    this.fs = options.fs ?? nodeCatalogFs;
    this.bots = new BotFiles(options.botFs);
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /** The catalog, read again when the last read is older than 15 s or `force` is set. */
  async list(force = false): Promise<CatalogResponse> {
    if (!force && this.last && this.now().getTime() - this.last.at < FRESH_MS)
      return this.last.response;
    this.running ??= this.read().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async botNames(homes: CatalogHomes): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const dir = botsDir(homes);
    for (const folder of await this.bots.botFolders(dir)) {
      const json = await this.bots.botJson(join(dir, folder));
      const name = json?.name || folder;
      names.set(folder, name);
      if (json?.id) names.set(json.id, name);
    }
    return names;
  }

  private async read(): Promise<CatalogResponse> {
    const homes = await this.options.homes();
    const names = await this.botNames(homes);
    const botName = (owner: string) => names.get(owner) ?? owner;
    const roots = await listRoots(homes, this.fs, botName);
    const allowed = await realRoots(roots, this.fs);
    const { files, capped } = await scan(
      roots,
      this.fs,
      allowed,
      this.options.maxFiles,
    );
    let repoReal = '';
    let found = false;
    if (homes.agentSkillsDir)
      try {
        found = (await this.fs.stat(homes.agentSkillsDir)).isDirectory();
        if (found) repoReal = await this.fs.realpath(homes.agentSkillsDir);
      } catch {
        found = false;
      }
    let git: GitState | null = null;
    let error = '';
    let changelog: ChangelogLine[] = [];
    if (found) {
      const text = await readContent(
        CHANGELOG(repoReal),
        'rule',
        [repoReal],
        this.fs,
      ).catch(() => null);
      if (text) changelog = parseChangelog(text.text);
      if (this.options.git)
        try {
          git = await readGit(this.options.git, repoReal);
        } catch (e) {
          if (e instanceof ForeignRepository)
            error =
              'The agent-skills folder is inside another git repository, so git flags are off.';
          else {
            this.options.log?.('Rules & skills git', e);
            error = 'Git could not read the agent-skills folder.';
          }
        }
    }
    const items = buildItems(files, {
      repoReal,
      git,
      changelog,
      botName,
      shipped: this.options.shipped,
    });
    const response: CatalogResponse = {
      items,
      agentSkills: {
        dir: homes.agentSkillsDir,
        found,
        git: !!git,
        error,
      },
      capped,
      readAt: this.now().toISOString(),
    };
    this.last = { at: this.now().getTime(), response, roots: allowed };
    return response;
  }

  private async find(id: string): Promise<CatalogItem | null> {
    const response = this.last?.response ?? (await this.list());
    return response.items.find((i) => i.id === id) ?? null;
  }

  /** The file's text for the read-only viewer, or null when the id is unknown. */
  async content(id: string): Promise<CatalogContent | null> {
    const item = await this.find(id);
    if (!item) return null;
    const path = item.locations[0]?.path ?? item.realPath;
    const text = await readContent(
      path,
      item.kind,
      this.last?.roots ?? [],
      this.fs,
    );
    return text ? { id, path, ...text } : null;
  }

  /** The folder "Open folder" shows for an item, or null when the id is unknown. */
  async folder(id: string): Promise<string | null> {
    const item = await this.find(id);
    return item ? folderOf(item.locations[0]?.path ?? item.realPath) : null;
  }

  /** Folders the catalog may ask the shell to open: those of the last read. */
  folders(): string[] {
    return (this.last?.response.items ?? []).map((i) =>
      folderOf(i.locations[0]?.path ?? i.realPath),
    );
  }
}

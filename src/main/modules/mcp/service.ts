// The MCP servers section of Rules & skills. Its main source is the config
// files themselves (sources.ts), read without starting any server. The Orca
// check (`orca bot tools`) starts every MCP server a bot has and takes about
// 40 s, so it never runs on its own: only when the owner presses the button
// for one bot. Its answers, names only, are cached in <dataDir>/mcp/cache.json.

import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  BotsResponse,
  McpApprovedServer,
  McpBot,
  McpResponse,
  McpServer,
  McpTokenWarning,
} from '../../../shared/contracts';
import { writeFileAtomic } from '../../lib/safe-io';
import { APPROVED_MAX_BYTES, readApproved } from './approved';
import { approvedMcpFile, mcpCacheFile } from './paths';
import { readConfigs, type Definition } from './sources';
import { botTools, narrowTools, type CliTool, type ToolsRunner } from './tools';

const CACHE_VERSION = 1;
/** The cache holds names only; it is capped like the approved list. */
export const CACHE_MAX_BYTES = APPROVED_MAX_BYTES;

interface BotEntry {
  checkedAt: string;
  error: string;
  tools: CliTool[];
}
interface McpCache {
  v: typeof CACHE_VERSION;
  bots: Record<string, BotEntry>;
}

function narrowCached(tools: unknown): CliTool[] {
  if (!Array.isArray(tools)) return [];
  const list = tools.filter(
    (t): t is Record<string, unknown> => !!t && typeof t === 'object',
  );
  const own = list.filter((t) => t.source === 'own');
  const inherited = list.filter((t) => t.source !== 'own');
  const problems = Object.fromEntries(
    list
      .filter((t) => t.problem === 'sign-in' || t.problem === 'not-starting')
      .map((t) => [t.name, t.problem === 'sign-in' ? 'sign-in' : 'start']),
  );
  return narrowTools({ own, inherited, problems });
}

export interface McpHomes {
  homeDir: string;
  roamingAppData: string;
  /** The agent-skills folder the catalog reads, or ''. */
  agentSkillsDir: string;
}

export interface McpServiceOptions {
  dataDir: string;
  /** null turns the Orca check off. */
  runner: ToolsRunner | null;
  homes(): Promise<McpHomes>;
  /** Workspace folders from Settings; their .mcp.json files are read. */
  workspaces(): Promise<string[]>;
  bots(): Promise<BotsResponse>;
  changed(): void;
  log?: (category: string, error?: unknown) => void;
  now?: () => Date;
}

const fold = (s: string) => s.trim().toLowerCase();
/** The plugin of a Claude plugin server name, plugin:<plugin>:<server>. */
const pluginOf = (name: string) => /^plugin:([^:]+):/.exec(name)?.[1] ?? null;
const EVERYONE = new Set(['*', 'all', 'all bots', 'every bot', 'everyone']);

/**
 * Whether an approved server's "who should have it" names this bot: by bot
 * name, bot id, bot folder, `agent:<agent>` (e.g. agent:claude) or `*` / all bots.
 * Free text such as "Agents that test web pages" names no bot.
 */
export function shouldHave(
  server: McpApprovedServer,
  bot: { id: string; name: string; agent: string; folder: string },
): boolean {
  return server.whoShouldHaveIt.some((raw) => {
    const w = fold(raw);
    return (
      EVERYONE.has(w) ||
      w === fold(bot.name) ||
      w === bot.id ||
      (!!bot.folder && w === fold(bot.folder)) ||
      (!!bot.agent && w === `agent:${fold(bot.agent)}`)
    );
  });
}

export class McpService {
  private cache: McpCache = { v: CACHE_VERSION, bots: {} };
  private loaded: Promise<void> | undefined;
  private checking: { id: string; done: Promise<void> } | undefined;
  private stopped = false;

  constructor(private readonly options: McpServiceOptions) {}

  private load(): Promise<void> {
    return (this.loaded ??= (async () => {
      const file = mcpCacheFile(this.options.dataDir);
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.size > CACHE_MAX_BYTES) return;
        const value = JSON.parse(
          await readFile(file, 'utf8'),
        ) as Partial<McpCache>;
        if (value?.v !== CACHE_VERSION || !value.bots) return;
        // Narrowed again, so an edited cache cannot bring in more than names.
        for (const [id, entry] of Object.entries(value.bots))
          this.cache.bots[id] = {
            checkedAt:
              typeof entry?.checkedAt === 'string' ? entry.checkedAt : '',
            error: typeof entry?.error === 'string' ? entry.error : '',
            tools: narrowCached(entry?.tools),
          };
      } catch {
        // No cache, or not one Agent Ops wrote.
      }
    })());
  }

  private async bots(): Promise<BotsResponse> {
    try {
      return await this.options.bots();
    } catch (e) {
      this.options.log?.('MCP servers: bots could not be read', e);
      const error = 'Bots could not be read.';
      return {
        bots: [],
        orphans: [],
        orca: { reachable: false, checkedAt: '', error },
      };
    }
  }

  async list(): Promise<McpResponse> {
    await this.load();
    const [homes, workspaces, botsResponse] = await Promise.all([
      this.options.homes(),
      this.options.workspaces().catch(() => [] as string[]),
      this.bots(),
    ]);
    const botsDir = join(homes.homeDir, '.orca', 'bots');
    const bots = botsResponse.bots.map((b) => ({
      id: b.id,
      name: b.name,
      agent: b.agent,
      folder: b.folder,
      path: b.folder ? join(botsDir, b.folder) : '',
    }));
    const [approved, config] = await Promise.all([
      readApproved(approvedMcpFile(homes.agentSkillsDir)),
      readConfigs({
        homeDir: homes.homeDir,
        roamingAppData: homes.roamingAppData,
        workspaces,
        bots: bots.map((b) => ({ ...b, folder: b.path })),
      }),
    ]);
    const approvedNames = new Set(approved.servers.map((s) => s.name));
    const isApproved = (d: Definition) =>
      approvedNames.has(d.fullName) ||
      approvedNames.has(d.name) ||
      (!!d.plugin && approvedNames.has(d.plugin));
    const botName = new Map(bots.map((b) => [b.id, b.name]));
    const servers: McpServer[] = config.definitions.map((d) => ({
      id: d.id,
      name: d.name,
      plugin: d.plugin,
      fullName: d.fullName,
      scope: d.scope,
      where: d.where,
      file: d.file,
      project: d.project,
      transport: d.transport,
      target: d.target,
      usedBy: d.usedBy,
      bots: d.botIds.map((id) => botName.get(id) ?? id),
      approved: isApproved(d),
      disabled: d.disabled,
      needsSignIn: d.needsSignIn,
      secrets: d.secrets,
      inGitRepo: d.inGitRepo,
    }));
    const warnings: McpTokenWarning[] = [];
    for (const d of config.definitions) {
      if (!d.inGitRepo || !d.secrets.length) continue;
      let w = warnings.find((x) => x.file === d.file);
      if (!w) warnings.push((w = { file: d.file, keys: [] }));
      for (const s of d.secrets) w.keys.push(`${d.name} ${s}`);
    }
    return {
      servers,
      approved: approved.servers,
      approvedError: approved.error,
      warnings,
      notes: config.notes,
      files: config.files,
      checking: this.checking?.id ?? '',
      orca: botsResponse.orca,
      readAt: (this.options.now?.() ?? new Date()).toISOString(),
      bots: bots.map((bot): McpBot => {
        const entry = this.cache.bots[bot.id];
        const names = new Set<string>();
        for (const d of config.definitions)
          if (!d.disabled && d.botIds.includes(bot.id)) {
            names.add(d.name);
            names.add(d.fullName);
            if (d.plugin) names.add(d.plugin);
          }
        const configured = [
          ...new Set(
            config.definitions
              .filter((d) => !d.disabled && d.botIds.includes(bot.id))
              .map((d) => d.fullName),
          ),
        ].sort();
        for (const t of entry?.tools ?? []) {
          names.add(t.name);
          const plugin = pluginOf(t.name);
          if (plugin) names.add(plugin);
        }
        return {
          id: bot.id,
          name: bot.name,
          agent: bot.agent,
          servers: configured,
          missing: approved.servers
            .filter((s) => shouldHave(s, bot) && !names.has(s.name))
            .map((s) => s.name),
          checkedAt: entry?.checkedAt ?? '',
          error: entry?.error ?? '',
          checked: (entry?.tools ?? []).map((t) => ({
            ...t,
            approved:
              approvedNames.has(t.name) ||
              approvedNames.has(pluginOf(t.name) ?? ''),
          })),
        };
      }),
    };
  }

  /**
   * Starts the Orca check for one bot and returns at once. Orca starts every
   * MCP server that bot has, so this runs only on the owner's button press,
   * one bot at a time.
   */
  check(botId: string): void {
    const runner = this.options.runner;
    if (!runner || this.checking || this.stopped) return;
    const done = this.runCheck(runner, botId)
      .catch((e) => this.options.log?.('MCP check failed', e))
      .finally(() => {
        this.checking = undefined;
        if (!this.stopped) this.options.changed();
      });
    this.checking = { id: botId, done };
    this.options.changed();
  }

  checkingBot(): string {
    return this.checking?.id ?? '';
  }

  /** For tests: resolves when the current check is done. */
  idle(): Promise<void> {
    return this.checking?.done ?? Promise.resolve();
  }

  private async runCheck(runner: ToolsRunner, botId: string): Promise<void> {
    await this.load();
    const { bots } = await this.bots();
    // Only a bot Orca lists is checked.
    if (!bots.some((b) => b.id === botId) || this.stopped) return;
    const previous = this.cache.bots[botId];
    const now = (this.options.now?.() ?? new Date()).toISOString();
    try {
      this.cache.bots[botId] = {
        checkedAt: now,
        error: '',
        tools: await botTools(runner, botId),
      };
    } catch (e) {
      this.options.log?.('MCP servers could not be checked', e);
      this.cache.bots[botId] = {
        checkedAt: previous?.checkedAt ?? '',
        error: 'Orca could not list this bot’s tools.',
        tools: previous?.tools ?? [],
      };
    }
    if (this.stopped) return;
    const body = JSON.stringify(this.cache);
    if (body.length > CACHE_MAX_BYTES) {
      this.options.log?.('MCP cache is too large to save');
      return;
    }
    try {
      await writeFileAtomic(mcpCacheFile(this.options.dataDir), body);
    } catch (e) {
      this.options.log?.('MCP cache could not be saved', e);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.checking?.done.catch(() => undefined);
  }
}

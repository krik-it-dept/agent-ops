// Reads every MCP server set up on this computer straight from the config
// files, without starting anything:
//   - ~/.claude.json: user servers and per-project servers;
//   - each Orca profile's .claude.json (Orca runs Claude bots with a profile);
//   - .mcp.json in known workspaces, project folders and bot folders;
//   - Claude Code plugins (installed_plugins.json, each plugin's .mcp.json or
//     plugin.json) and which settings.json enables them;
//   - Codex: ~/.codex/config.toml and Orca's Codex home.
// Every file is narrowed while it is read (json.ts, toml.ts): only names, the
// command's program name, the URL host and whether a secret is written inline
// are kept. Env values, headers, arguments and URL credentials never leave the
// parser. Error notes are fixed sentences and never quote a file.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { McpScope, McpTransport } from '../../../shared/contracts';
import { isNetworkOrDevicePath } from '../../lib/safe-io/paths';
import { GIT_SAFE_CONFIG } from '../catalog/git';
import { defaultGit, runGit, type GitRunner } from '../plans/git';
import { JsonError, NarrowJson, type JsonPath, type JsonPolicy } from './json';
import {
  argScanner,
  commandName,
  envValue,
  serverFacts,
  urlScanner,
} from './secrets';
import { readCodexToml, TomlError } from './toml';

export const CLAUDE_JSON_MAX_BYTES = 32 * 1024 * 1024;
export const CONFIG_MAX_BYTES = 1024 * 1024;
const MAX_WORKSPACES = 300;
const MAX_PLUGINS = 200;
const MiB = 1024 * 1024;

export interface SourceBot {
  id: string;
  name: string;
  agent: string;
  /** The bot's folder, or '' when it has none. */
  folder: string;
}

export interface ReadInput {
  homeDir: string;
  roamingAppData: string;
  /** Workspace folders the app knows, from Settings. */
  workspaces: string[];
  bots: SourceBot[];
  /** Runs git; tests give their own. */
  git?: GitRunner;
}

export interface Definition {
  id: string;
  name: string;
  plugin: string;
  /** How Claude names it: plugin servers are plugin:<plugin>:<server>. */
  fullName: string;
  scope: McpScope;
  where: string;
  file: string;
  project: string;
  transport: McpTransport;
  target: string;
  secrets: string[];
  disabled: boolean;
  usedBy: string[];
  botIds: string[];
  needsSignIn: boolean;
  /** Git tracks the file that holds the inline token (not merely a repo around it). */
  inGitRepo: boolean;
}

export interface SourceNote {
  file: string;
  error: string;
}

export interface ConfigRead {
  definitions: Definition[];
  notes: SourceNote[];
  /** Files that were found and read. */
  files: string[];
}

type Tree = Record<string, unknown>;
const isTree = (v: unknown): v is Tree =>
  !!v && typeof v === 'object' && !Array.isArray(v);

// ---- Reading files -------------------------------------------------------

type ReadResult =
  | { kind: 'ok'; value: unknown }
  | { kind: 'missing' }
  | { kind: 'error'; error: string };

const tooLarge = (max: number) =>
  `This file is larger than ${Math.round(max / MiB)} MiB, so it was skipped.`;

async function sized(file: string, max: number): Promise<ReadResult | null> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return { kind: 'error', error: 'This is not a file.' };
    if (info.size > max) return { kind: 'error', error: tooLarge(max) };
    return null;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR'
      ? { kind: 'missing' }
      : { kind: 'error', error: 'This file could not be read.' };
  }
}

/** Streams a JSON file through the policy; the file is never held whole. */
export async function readJsonFile(
  file: string,
  policy: JsonPolicy,
  max = CONFIG_MAX_BYTES,
): Promise<ReadResult> {
  const early = await sized(file, max);
  if (early) return early;
  const parser = new NarrowJson(policy);
  let read = 0;
  try {
    for await (const chunk of createReadStream(file, {
      encoding: 'utf8',
      highWaterMark: 64 * 1024,
    })) {
      read += (chunk as string).length;
      if (read > max) return { kind: 'error', error: tooLarge(max) };
      parser.write(chunk as string);
    }
    return { kind: 'ok', value: parser.end() };
  } catch (e) {
    return {
      kind: 'error',
      error:
        e instanceof JsonError
          ? 'This file is not valid JSON.'
          : 'This file could not be read.',
    };
  }
}

async function readTomlFile(file: string): Promise<ReadResult> {
  const early = await sized(file, CONFIG_MAX_BYTES);
  if (early) return early;
  try {
    const text = await readFile(file, 'utf8');
    if (text.length > CONFIG_MAX_BYTES)
      return { kind: 'error', error: tooLarge(CONFIG_MAX_BYTES) };
    return { kind: 'ok', value: readCodexToml(text) };
  } catch (e) {
    return {
      kind: 'error',
      error:
        e instanceof TomlError
          ? 'This file is not valid TOML.'
          : 'This file could not be read.',
    };
  }
}

// ---- Policies --------------------------------------------------------------

const SERVER_KEYS = new Set([
  'type',
  'command',
  'url',
  'args',
  'env',
  'headers',
  'disabled',
  'enabled',
]);

/** The path inside one server entry, or null outside a server. */
function serverRel(path: JsonPath): string[] | null {
  if (path[0] === 'mcpServers' && path.length >= 2) return path.slice(2);
  if (path[0] === 'projects' && path[2] === 'mcpServers' && path.length >= 4)
    return path.slice(4);
  return null;
}

function relWanted(rel: string[]): boolean {
  if (!rel.length) return true;
  if (!SERVER_KEYS.has(rel[0]!)) return false;
  if (rel.length === 1) return true;
  return rel.length === 2 && ['args', 'env', 'headers'].includes(rel[0]!);
}

/** ~/.claude.json, .mcp.json and plugin MCP files: server entries only. */
export const claudePolicy: JsonPolicy = {
  wanted(path) {
    if (!path.length) return true;
    if (path[0] === 'mcpServers')
      return path.length === 1 || relWanted(path.slice(2));
    if (path[0] === 'projects') {
      if (path.length <= 2) return true;
      if (path[2] !== 'mcpServers') return false;
      return path.length <= 4 || relWanted(path.slice(4));
    }
    return false;
  },
  string(path) {
    if (path.length === 1 && path[0] === 'mcpServers') return 'keep';
    const rel = serverRel(path);
    if (!rel) return 'presence';
    if (rel.length === 1 && rel[0] === 'type') return 'keep';
    if (rel.length === 1 && rel[0] === 'command') return commandName();
    if (rel.length === 1 && rel[0] === 'url') return urlScanner();
    if (rel[0] === 'args' && rel.length === 2) return argScanner();
    if ((rel[0] === 'env' || rel[0] === 'headers') && rel.length === 2)
      return envValue();
    return 'presence';
  },
};

const settingsPolicy: JsonPolicy = {
  wanted: (p) => p.length === 0 || (p[0] === 'enabledPlugins' && p.length <= 2),
  string: () => 'presence',
};

const keysPolicy: JsonPolicy = {
  wanted: (p) => p.length <= 1,
  string: () => 'presence',
};

const installedPolicy: JsonPolicy = {
  wanted: (p) =>
    p.length === 0 ||
    (p[0] === 'plugins' &&
      (p.length <= 3 ||
        (p.length === 4 &&
          ['installPath', 'scope', 'projectPath'].includes(p[3]!)))),
  string: () => 'keep',
};

// ---- Helpers ---------------------------------------------------------------

const comparable = (p: string) =>
  resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

function inside(root: string, path: string): boolean {
  const r = comparable(root);
  const p = comparable(path);
  return p === r || p.startsWith(r + '/');
}

const gitCache = new Map<string, Promise<boolean>>();
const trackedCache = new Map<string, Promise<boolean>>();

/** True when a folder above the file holds .git. */
async function inWorkTree(dir: string): Promise<boolean> {
  for (let i = 0; i < 64; i++) {
    const key = comparable(dir);
    let known = gitCache.get(key);
    if (!known) {
      known = lstat(join(dir, '.git')).then(
        () => true,
        () => false,
      );
      gitCache.set(key, known);
    }
    if (await known) return true;
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
  return false;
}

/**
 * True only when git tracks the file (`git ls-files --error-unmatch`). A file
 * that is untracked or gitignored, or sits outside a repository, is false: its
 * inline token is not in the repository. Runs with the catalog's safe settings;
 * the only argument is the file's own name, taken as a literal path.
 */
export function inGitRepo(
  file: string,
  runner: GitRunner = defaultGit,
): Promise<boolean> {
  const key = comparable(file);
  let known = trackedCache.get(key);
  if (!known) {
    const full = resolve(file);
    known = (async () => {
      if (!(await inWorkTree(dirname(full)))) return false;
      try {
        await runGit(runner, dirname(full), [
          ...GIT_SAFE_CONFIG,
          '--literal-pathspecs',
          'ls-files',
          '--error-unmatch',
          '--',
          basename(full),
        ]);
        return true;
      } catch {
        return false;
      }
    })();
    trackedCache.set(key, known);
  }
  return known;
}
export const clearGitCache = () => {
  gitCache.clear();
  trackedCache.clear();
};

async function dirs(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

const entries = (v: unknown): [string, Tree][] =>
  isTree(v)
    ? Object.entries(v).filter((e): e is [string, Tree] => isTree(e[1]))
    : [];

const id = (...parts: string[]) =>
  createHash('sha256')
    .update(parts.join('\n').toLowerCase())
    .digest('hex')
    .slice(0, 16);

const NAME = /^[\w.@:/ -]{1,120}$/;

// ---- The reader ------------------------------------------------------------

interface ClaudeHome {
  id: string;
  label: string;
  json: string;
  dir: string;
  plugins: string;
}

export async function readConfigs(input: ReadInput): Promise<ConfigRead> {
  // Git answers are kept for one read only: a timeout, a later `git add` or a
  // new repository is seen on the next refresh.
  clearGitCache();
  const { homeDir, roamingAppData } = input;
  const short = (p: string) =>
    inside(homeDir, p) ? '~' + resolve(p).slice(resolve(homeDir).length) : p;
  const notes: SourceNote[] = [];
  const files: string[] = [];
  const note = (file: string, r: ReadResult): unknown => {
    if (r.kind === 'ok') {
      files.push(file);
      return r.value;
    }
    if (r.kind === 'error') notes.push({ file: short(file), error: r.error });
    return undefined;
  };

  // Claude homes: yours and each Orca profile's.
  const profilesDir = join(roamingAppData, 'orca', 'claude-profiles');
  const profiles = await dirs(profilesDir);
  const homes: ClaudeHome[] = [
    {
      id: 'claude',
      label: 'Claude Code',
      json: join(homeDir, '.claude.json'),
      dir: join(homeDir, '.claude'),
      plugins: join(homeDir, '.claude', 'plugins'),
    },
    ...profiles.map((p) => {
      const home = join(profilesDir, p, 'home');
      return {
        id: `profile:${p}`,
        label: `Orca profile ${p.slice(0, 8)}`,
        json: join(home, '.claude.json'),
        dir: home,
        plugins: join(home, 'plugins'),
      };
    }),
  ];
  // Orca starts Claude bots with its selected profile; without one it is
  // unknown which profile a bot uses, so every profile counts.
  let botHomes = ['claude'];
  if (profiles.length) {
    let selected = '';
    try {
      const text = (
        await readFile(join(profilesDir, 'selected-host'), 'utf8')
      ).slice(0, 4096);
      selected = profiles.find((p) => text.split(/[\\/\s]+/).includes(p)) ?? '';
    } catch {
      // No selected profile.
    }
    botHomes = selected
      ? [`profile:${selected}`]
      : profiles.map((p) => `profile:${p}`);
  }
  const claudeBots = input.bots.filter((b) => b.agent === 'claude');
  const codexBots = input.bots.filter((b) => b.agent === 'codex');
  const botByFolder = new Map(
    input.bots.filter((b) => b.folder).map((b) => [comparable(b.folder), b]),
  );
  const homeLabel = new Map(homes.map((h) => [h.id, h.label]));

  const definitions: Omit<Definition, 'needsSignIn' | 'inGitRepo'>[] = [];
  const homesOf = new Map<string, string[]>();
  const add = (
    d: Omit<
      Definition,
      | 'id'
      | 'needsSignIn'
      | 'inGitRepo'
      | 'usedBy'
      | 'botIds'
      | 'transport'
      | 'target'
      | 'secrets'
      | 'disabled'
    >,
    raw: Tree | null,
    audience: { homes: string[]; usedBy: string[]; botIds: string[] },
    disabled = false,
  ) => {
    if (!NAME.test(d.name)) return;
    const facts = raw
      ? serverFacts(raw)
      : { transport: null, target: '', secrets: [], disabled: false };
    const key = id(d.scope, d.file, d.project, d.fullName);
    homesOf.set(key, audience.homes);
    definitions.push({
      ...d,
      id: key,
      transport: raw ? facts.transport : 'plugin',
      target: facts.target,
      secrets: facts.secrets,
      disabled: disabled || facts.disabled,
      usedBy: [...new Set(audience.usedBy)],
      botIds: [...new Set(audience.botIds)],
    });
  };
  const workspaces: string[] = [...input.workspaces];
  const projectBots = (project: string, homesUsed: string[] | null) => {
    const bot = botByFolder.get(comparable(project));
    if (!bot || bot.agent !== 'claude') return [];
    if (homesUsed && !homesUsed.some((h) => botHomes.includes(h))) return [];
    return [bot.id];
  };

  const enabled = new Map<string, Set<string>>();
  const needsAuth = new Map<string, Set<string>>();
  for (const home of homes) {
    const value = note(
      home.json,
      await readJsonFile(home.json, claudePolicy, CLAUDE_JSON_MAX_BYTES),
    );
    if (isTree(value)) {
      const bots = botHomes.includes(home.id)
        ? claudeBots.map((b) => b.id)
        : [];
      for (const [name, raw] of entries(value.mcpServers))
        add(
          {
            name,
            plugin: '',
            fullName: name,
            scope: 'user',
            where: home.label,
            file: home.json,
            project: '',
          },
          raw,
          { homes: [home.id], usedBy: [home.label], botIds: bots },
        );
      for (const [project, p] of entries(value.projects)) {
        workspaces.push(project);
        for (const [name, raw] of entries(p.mcpServers))
          add(
            {
              name,
              plugin: '',
              fullName: name,
              scope: 'project',
              where: short(project),
              file: home.json,
              project,
            },
            raw,
            {
              homes: [home.id],
              usedBy: [`${home.label} in ${short(project)}`],
              botIds: projectBots(project, [home.id]),
            },
          );
      }
    }
    const settingsFile = join(home.dir, 'settings.json');
    const settings = note(
      settingsFile,
      await readJsonFile(settingsFile, settingsPolicy),
    );
    enabled.set(
      home.id,
      new Set(
        isTree(settings) && isTree(settings.enabledPlugins)
          ? Object.entries(settings.enabledPlugins)
              .filter(([, on]) => on === true)
              .map(([k]) => k)
          : [],
      ),
    );
    const authFile = join(home.dir, 'mcp-needs-auth-cache.json');
    const auth = note(authFile, await readJsonFile(authFile, keysPolicy));
    needsAuth.set(home.id, new Set(isTree(auth) ? Object.keys(auth) : []));
  }

  // Codex: yours and Orca's Codex home; Codex bots use Orca's when it exists.
  const codexHomes = [
    {
      id: 'codex',
      label: 'Codex',
      file: join(homeDir, '.codex', 'config.toml'),
    },
    {
      id: 'orca-codex',
      label: 'Orca Codex home',
      file: join(
        roamingAppData,
        'orca',
        'codex-runtime-home',
        'home',
        'config.toml',
      ),
    },
  ];
  const codexRead = await Promise.all(
    codexHomes.map((c) => readTomlFile(c.file)),
  );
  const codexBotHome =
    codexRead[1]?.kind === 'missing' ? 'codex' : 'orca-codex';
  codexHomes.forEach((c, i) => {
    const value = note(c.file, codexRead[i]!) as
      ReturnType<typeof readCodexToml> | undefined;
    if (!value) return;
    workspaces.push(...value.projects);
    for (const [name, raw] of Object.entries(value.servers))
      add(
        {
          name,
          plugin: '',
          fullName: name,
          scope: 'codex',
          where: c.label,
          file: c.file,
          project: '',
        },
        raw,
        {
          homes: [c.id],
          usedBy: [c.label],
          botIds: c.id === codexBotHome ? codexBots.map((b) => b.id) : [],
        },
      );
  });

  // .mcp.json in known folders: workspaces, Claude and Codex projects, bot folders.
  const seen = new Set<string>();
  const folders: string[] = [];
  for (const w of [...workspaces, ...input.bots.map((b) => b.folder)]) {
    // A network share or device path is never opened: an offline share stalls
    // the refresh, and reading one sends a sign-in attempt to that host.
    if (!w || !isAbsolute(w) || isNetworkOrDevicePath(w)) continue;
    const key = comparable(w);
    if (seen.has(key)) continue;
    seen.add(key);
    folders.push(resolve(w));
    if (folders.length >= MAX_WORKSPACES) break;
  }
  for (const folder of folders) {
    const file = join(folder, '.mcp.json');
    const value = note(file, await readJsonFile(file, claudePolicy));
    if (!isTree(value)) continue;
    const bot = botByFolder.get(comparable(folder));
    for (const [name, raw] of entries(value.mcpServers))
      add(
        {
          name,
          plugin: '',
          fullName: name,
          scope: 'project',
          where: short(folder),
          file,
          project: folder,
        },
        raw,
        {
          homes: homes.map((h) => h.id),
          usedBy: [
            bot
              ? `Bot ${bot.name} folder`
              : `Claude sessions in ${short(folder)}`,
          ],
          botIds: projectBots(folder, null),
        },
      );
  }

  // Plugins, from each distinct plugins folder.
  const pluginRoots: string[] = [];
  for (const home of homes)
    try {
      const real = await realpath(home.plugins);
      if (!pluginRoots.some((r) => comparable(r) === comparable(real)))
        pluginRoots.push(real);
    } catch {
      // No plugins folder.
    }
  const pluginSeen = new Set<string>();
  let pluginCount = 0;
  for (const root of pluginRoots) {
    const listFile = join(root, 'installed_plugins.json');
    const list = note(listFile, await readJsonFile(listFile, installedPolicy));
    if (!isTree(list) || !isTree(list.plugins)) continue;
    for (const [key, installs] of Object.entries(list.plugins)) {
      if (!Array.isArray(installs) || ++pluginCount > MAX_PLUGINS) continue;
      const plugin = key.split('@')[0] ?? key;
      const on = homes
        .filter((h) => enabled.get(h.id)?.has(key))
        .map((h) => h.id);
      const bots = on.some((h) => botHomes.includes(h))
        ? claudeBots.map((b) => b.id)
        : [];
      const audience = {
        homes: on,
        usedBy: on.map((h) => homeLabel.get(h) ?? h),
        botIds: bots,
      };
      for (const install of installs) {
        if (!isTree(install) || typeof install.installPath !== 'string')
          continue;
        let dir: string;
        try {
          dir = await realpath(install.installPath);
        } catch {
          continue;
        }
        // Only plugin folders inside a plugins folder are opened.
        if (!pluginRoots.some((r) => inside(r, dir))) continue;
        if (pluginSeen.has(`${key}\n${comparable(dir)}`)) continue;
        pluginSeen.add(`${key}\n${comparable(dir)}`);
        const servers: [string, Tree, string][] = [];
        const mcpFile = join(dir, '.mcp.json');
        const mcp = note(mcpFile, await readJsonFile(mcpFile, claudePolicy));
        if (isTree(mcp))
          for (const [n, raw] of entries(mcp.mcpServers))
            servers.push([n, raw, mcpFile]);
        const manifestFile = join(dir, '.claude-plugin', 'plugin.json');
        const manifest = note(
          manifestFile,
          await readJsonFile(manifestFile, claudePolicy),
        );
        if (isTree(manifest)) {
          if (typeof manifest.mcpServers === 'string') {
            const linked = resolve(dir, manifest.mcpServers);
            if (inside(dir, linked)) {
              const other = note(
                linked,
                await readJsonFile(linked, claudePolicy),
              );
              if (isTree(other))
                for (const [n, raw] of entries(other.mcpServers))
                  servers.push([n, raw, linked]);
            }
          } else
            for (const [n, raw] of entries(manifest.mcpServers))
              servers.push([n, raw, manifestFile]);
        }
        const file = servers[0]?.[2] ?? manifestFile;
        if (!servers.length)
          add(
            {
              name: plugin,
              plugin,
              fullName: plugin,
              scope: 'plugin',
              where: plugin,
              file,
              project: '',
            },
            null,
            audience,
            on.length === 0,
          );
        for (const [name, raw, from] of servers)
          add(
            {
              name,
              plugin,
              fullName: `plugin:${plugin}:${name}`,
              scope: 'plugin',
              where: plugin,
              file: from,
              project: '',
            },
            raw,
            audience,
            on.length === 0,
          );
      }
    }
  }

  const out: Definition[] = [];
  for (const d of definitions) {
    const used = homesOf.get(d.id) ?? [];
    out.push({
      ...d,
      file: short(d.file),
      project: d.project ? short(d.project) : '',
      needsSignIn: used.some(
        (h) =>
          needsAuth.get(h)?.has(d.fullName) || needsAuth.get(h)?.has(d.name),
      ),
      inGitRepo: d.secrets.length > 0 && (await inGitRepo(d.file, input.git)),
    });
  }
  const order: McpScope[] = ['user', 'project', 'plugin', 'codex'];
  out.sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      order.indexOf(a.scope) - order.indexOf(b.scope) ||
      a.file.localeCompare(b.file),
  );
  return { definitions: out, notes, files: files.map(short) };
}

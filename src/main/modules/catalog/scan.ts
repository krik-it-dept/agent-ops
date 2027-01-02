// Finds every rule and skill file in the source folders paths.ts names. Folder
// links (Orca profiles are junctions to ~/.claude) are followed only to learn
// the real path, so one file found in several places is counted once. Only
// SKILL.md and rule Markdown files are opened, at most 256 KiB of each, and
// only when the file itself is not a link and its real path stays inside a
// catalog root.

import { createHash } from 'node:crypto';
import { promises as nodeFs, type Dirent, type Stats } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  allowedCatalogFile,
  botLinkedDir,
  botsDir,
  claudeRules,
  claudeSkills,
  isReadme,
  profileHome,
  profilesDir,
  SKILL_FILE,
  SYNCED_DIR,
  type CatalogHomes,
  type CatalogRoot,
} from './paths';

export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_FILES = 2000;
const SYNCED_DEPTH = 6;
/** Folders the synced/ walk may visit before it stops. */
export const MAX_SYNCED_DIRS = 2000;
/** Folder names never walked into. */
const SKIPPED_DIRS = new Set(['node_modules']);

/** The file system calls the catalog makes; tests inject a recording copy. */
export interface CatalogFs {
  /** Does not follow a link in the last part of the path. */
  lstat(path: string): Promise<Stats>;
  stat(path: string): Promise<Stats>;
  realpath(path: string): Promise<string>;
  readdir(path: string): Promise<Dirent[]>;
  /**
   * Reads at most `limit` bytes from the start of the file. With `same`, the
   * opened file must be that file (same device and index), else it throws.
   */
  readHead(path: string, limit: number, same?: Stats): Promise<Buffer>;
}

export const nodeCatalogFs: CatalogFs = {
  lstat: (path) => nodeFs.lstat(path),
  stat: (path) => nodeFs.stat(path),
  realpath: (path) => nodeFs.realpath(path),
  readdir: (path) => nodeFs.readdir(path, { withFileTypes: true }),
  async readHead(path, limit, same) {
    const handle = await nodeFs.open(path, 'r');
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        (same && (opened.ino !== same.ino || opened.dev !== same.dev))
      )
        throw new Error('The file changed while it was opened.');
      const buffer = Buffer.alloc(limit);
      const { bytesRead } = await handle.read(buffer, 0, limit, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  },
};

/** One rule or skill file found under a root. */
export interface FoundFile {
  root: CatalogRoot;
  name: string;
  path: string;
  realPath: string;
  hash: string;
  mtime: string;
  front: FrontMatter;
}

export interface FrontMatter {
  name: string;
  description: string;
  version: string;
}

async function entries(fs: CatalogFs, dir: string): Promise<Dirent[]> {
  try {
    return (await fs.readdir(dir)).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** True for a folder or a link to one; links are followed by stat. */
async function isDir(fs: CatalogFs, path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Every source folder that exists on this computer. */
export async function listRoots(
  homes: CatalogHomes,
  fs: CatalogFs = nodeCatalogFs,
  botNames: (folder: string) => string = (f) => f,
): Promise<CatalogRoot[]> {
  const roots: CatalogRoot[] = [
    {
      kind: 'claude-rules',
      holds: 'rule',
      dir: claudeRules(homes),
      label: '~/.claude/rules',
    },
    {
      kind: 'claude-skills',
      holds: 'skill',
      dir: claudeSkills(homes),
      label: '~/.claude/skills',
    },
    {
      kind: 'synced',
      holds: 'skill',
      dir: join(claudeSkills(homes), SYNCED_DIR),
      label: '~/.claude/skills/synced',
    },
  ];
  for (const e of await entries(fs, profilesDir(homes))) {
    if (e.name.startsWith('.')) continue;
    const home = profileHome(homes, e.name);
    const short = e.name.slice(0, 8);
    roots.push(
      {
        kind: 'profile-rules',
        holds: 'rule',
        dir: join(home, 'rules'),
        label: `Orca profile ${short} rules`,
        owner: e.name,
      },
      {
        kind: 'profile-skills',
        holds: 'skill',
        dir: join(home, 'skills'),
        label: `Orca profile ${short} skills`,
        owner: e.name,
      },
    );
  }
  for (const e of await entries(fs, botsDir(homes))) {
    if (e.name.startsWith('.')) continue;
    roots.push({
      kind: 'bot-skills',
      holds: 'skill',
      dir: join(botsDir(homes), e.name, 'skills'),
      label: `Bot ${botNames(e.name)} skills`,
      owner: e.name,
    });
  }
  for (const e of await entries(fs, botLinkedDir(homes))) {
    if (e.name.startsWith('.')) continue;
    roots.push({
      kind: 'bot-linked',
      holds: 'skill',
      dir: join(botLinkedDir(homes), e.name, 'skills'),
      label: `Orca linked skills of ${botNames(e.name)}`,
      owner: e.name,
    });
  }
  if (homes.agentSkillsDir) {
    const repo = homes.agentSkillsDir;
    roots.push(
      {
        kind: 'repo-rules',
        holds: 'rule',
        dir: join(repo, 'rules'),
        label: 'agent-skills/rules',
      },
      {
        kind: 'repo-skills',
        holds: 'skill',
        dir: join(repo, 'skills'),
        label: 'agent-skills/skills',
      },
    );
    for (const e of await entries(fs, join(repo, 'bots'))) {
      if (e.name.startsWith('.')) continue;
      roots.push({
        kind: 'repo-bot-skills',
        holds: 'skill',
        dir: join(repo, 'bots', e.name, 'skills'),
        label: `agent-skills/bots/${e.name}/skills`,
        owner: e.name,
      });
    }
  }
  const out: CatalogRoot[] = [];
  for (const root of roots) if (await isDir(fs, root.dir)) out.push(root);
  return out;
}

/** name, description and version from YAML front matter; nothing else is kept. */
export function frontMatter(text: string): FrontMatter {
  const out: FrontMatter = { name: '', description: '', version: '' };
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return out;
  for (const line of match[1]!.split(/\r?\n/)) {
    const field = /^\s*([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (!field) continue;
    const key = field[1]!.toLowerCase();
    const value = field[2]!.trim().replace(/^(['"])(.*)\1$/, '$2');
    if (key === 'name' && !out.name) out.name = value.slice(0, 200);
    else if (key === 'description' && !out.description)
      out.description = value.slice(0, 600);
    else if (
      (key === 'version' || key === 'agent-ops-skill') &&
      /^v?\d[\w.-]{0,30}$/.test(value)
    )
      out.version ||= value.replace(/^v/, '');
  }
  return out;
}

/** The candidate rule or skill files of one root, before they are opened. */
async function candidates(
  fs: CatalogFs,
  root: CatalogRoot,
  cap: { hit: boolean },
): Promise<{ name: string; path: string }[]> {
  const out: { name: string; path: string }[] = [];
  if (root.holds === 'rule') {
    for (const e of await entries(fs, root.dir))
      if (
        !isReadme(e.name) &&
        allowedCatalogFile(e.name, 'rule') &&
        !e.isDirectory()
      )
        out.push({
          name: e.name.replace(/\.md$/i, ''),
          path: join(root.dir, e.name),
        });
    return out;
  }
  if (root.kind === 'synced') {
    // The Claude app nests synced skills: synced/<id>/<name>/SKILL.md. Its
    // .staging folder is a temporary copy area, so hidden folders are skipped.
    // The walk stops after MAX_SYNCED_DIRS folders and never enters
    // node_modules, so a large unrelated tree cannot stall a read.
    let visited = 0;
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > SYNCED_DEPTH) return;
      if (out.length >= MAX_FILES || ++visited > MAX_SYNCED_DIRS) {
        cap.hit = true;
        return;
      }
      for (const e of await entries(fs, dir)) {
        const path = join(dir, e.name);
        if (e.name === SKILL_FILE && e.isFile())
          out.push({ name: basename(dir), path });
        else if (
          e.isDirectory() &&
          !e.name.startsWith('.') &&
          !SKIPPED_DIRS.has(e.name.toLowerCase())
        )
          await walk(path, depth + 1);
      }
    };
    await walk(root.dir, 0);
    return out;
  }
  for (const e of await entries(fs, root.dir)) {
    if (e.name.startsWith('.') || isReadme(e.name)) continue;
    if (root.kind === 'claude-skills' || root.kind === 'profile-skills')
      if (e.name === SYNCED_DIR) continue;
    const path = join(root.dir, e.name, SKILL_FILE);
    if (await isDir(fs, join(root.dir, e.name)))
      out.push({ name: e.name, path });
  }
  return out;
}

const comparable = (path: string) => {
  const p = resolve(path).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? p.toLowerCase() : p;
};

/** True when `path` is `root` itself or inside it. */
export function inside(root: string, path: string): boolean {
  const r = comparable(root);
  const p = comparable(path);
  return p === r || p.startsWith(r + '/');
}

/** The real folders of the roots: files are opened only inside one of them. */
export async function realRoots(
  roots: CatalogRoot[],
  fs: CatalogFs = nodeCatalogFs,
): Promise<string[]> {
  const out = new Set<string>();
  for (const root of roots)
    try {
      out.add(await fs.realpath(root.dir));
    } catch {
      // A root that vanished since listRoots adds nothing.
    }
  return [...out];
}

/**
 * Decides whether one file may be read, before any byte is read. The name is
 * checked as found and again after links are followed; the file itself must
 * not be a link (a SKILL.md linked to .env or id_rsa is refused) and its real
 * path must sit inside a known catalog root. Folder junctions on the way are
 * allowed: that is how Orca profiles and agent-skills links work.
 *
 * Hard links cannot be detected: a hard link is an ordinary second name for
 * the same file, so one with an allowed name inside a root is read like any
 * other file. Only the name filter guards that case.
 */
async function checked(
  fs: CatalogFs,
  path: string,
  holds: 'rule' | 'skill',
  roots: readonly string[],
): Promise<{ realPath: string; stats: Stats } | null> {
  if (!allowedCatalogFile(basename(path), holds)) return null;
  const link = await fs.lstat(path);
  if (link.isSymbolicLink() || !link.isFile()) return null;
  const realPath = await fs.realpath(path);
  if (!allowedCatalogFile(basename(realPath), holds)) return null;
  if (!roots.some((root) => inside(root, realPath))) return null;
  // lstat, not stat: a file swapped for a link after realpath is refused here,
  // and a swap after this point is caught by the device and index check at open.
  const stats = await fs.lstat(realPath);
  if (stats.isSymbolicLink() || !stats.isFile()) return null;
  return { realPath, stats };
}

/** Opens one candidate: the real path, a hash and the front matter. */
async function open(
  fs: CatalogFs,
  root: CatalogRoot,
  c: { name: string; path: string },
  roots: readonly string[],
): Promise<FoundFile | null> {
  try {
    const ok = await checked(fs, c.path, root.holds, roots);
    if (!ok) return null;
    const { realPath, stats } = ok;
    const bytes = await fs.readHead(realPath, MAX_FILE_BYTES, stats);
    let text = bytes.toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return {
      root,
      name: c.name,
      path: c.path,
      realPath,
      hash: createHash('sha256').update(bytes).digest('hex').slice(0, 12),
      mtime: new Date(stats.mtimeMs).toISOString(),
      front: frontMatter(text),
    };
  } catch {
    return null;
  }
}

const isRepo = (root: CatalogRoot) => root.kind.startsWith('repo-');

/**
 * Every rule and skill file under the given roots, at most maxFiles. The
 * agent-skills roots are read first so the cap never hides them; the result
 * keeps the order of `roots`. `capped` is true when files were left out.
 */
export async function scan(
  roots: CatalogRoot[],
  fs: CatalogFs = nodeCatalogFs,
  allowed?: readonly string[],
  maxFiles = MAX_FILES,
): Promise<{ files: FoundFile[]; capped: boolean }> {
  const inRoots = allowed ?? (await realRoots(roots, fs));
  const perRoot = new Map<CatalogRoot, FoundFile[]>();
  let count = 0;
  const cap = { hit: false };
  const ordered = [...roots.filter(isRepo), ...roots.filter((r) => !isRepo(r))];
  outer: for (const root of ordered) {
    const list: FoundFile[] = [];
    perRoot.set(root, list);
    for (const c of await candidates(fs, root, cap)) {
      if (count >= maxFiles) {
        cap.hit = true;
        break outer;
      }
      const found = await open(fs, root, c, inRoots);
      if (found) {
        list.push(found);
        count++;
      }
    }
  }
  const files = roots.flatMap((r) => perRoot.get(r) ?? []);
  return { files, capped: cap.hit };
}

/**
 * Reads one catalog file for the read-only viewer, with the same checks as
 * the scan: `roots` are the real catalog root folders it must stay inside.
 */
export async function readContent(
  path: string,
  holds: 'rule' | 'skill',
  roots: readonly string[],
  fs: CatalogFs = nodeCatalogFs,
): Promise<{ text: string; truncated: boolean } | null> {
  try {
    const ok = await checked(fs, path, holds, roots);
    if (!ok) return null;
    const bytes = await fs.readHead(ok.realPath, MAX_FILE_BYTES + 1, ok.stats);
    let text = bytes.subarray(0, MAX_FILE_BYTES).toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { text, truncated: bytes.length > MAX_FILE_BYTES };
  } catch {
    return null;
  }
}

/** The folder "Open folder" shows: a skill's folder, or a rule's folder. */
export const folderOf = (path: string) => dirname(path);

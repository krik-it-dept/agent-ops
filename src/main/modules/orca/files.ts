// The allowlist reader for bot folders. It opens only the files paths.ts
// allows, at most 256 KiB of each, and follows no links: every folder on the
// way and the file itself are checked with lstat first.

import { promises as nodeFs, type Dirent, type Stats } from 'node:fs';
import { join } from 'node:path';
import {
  allowedBotFile,
  BOT_FILE,
  JOURNAL_DIR,
  MEMORY_DIR,
  MEMORY_FILE,
  ROLE_FILE,
  SKILL_FILE,
  SKILLS_DIR,
} from './paths';

export const MAX_FILE_BYTES = 256 * 1024;
const MAX_LISTED = 500;

/** The file system calls the reader makes; tests inject a recording copy. */
export interface BotFs {
  lstat(path: string): Promise<Stats>;
  readdir(path: string): Promise<Dirent[]>;
  /** Reads at most `limit` bytes from the start of the file. */
  readHead(path: string, limit: number): Promise<Buffer>;
}

export const nodeBotFs: BotFs = {
  lstat: (path) => nodeFs.lstat(path),
  readdir: (path) => nodeFs.readdir(path, { withFileTypes: true }),
  async readHead(path, limit) {
    const handle = await nodeFs.open(path, 'r');
    try {
      const buffer = Buffer.alloc(limit);
      const { bytesRead } = await handle.read(buffer, 0, limit, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  },
};

export interface ReadFile {
  path: string;
  text: string;
  truncated: boolean;
}

export class BotFiles {
  constructor(private readonly fs: BotFs = nodeBotFs) {}

  /** True when every part of the path is a real folder or file, not a link. */
  private async plain(
    root: string,
    parts: string[],
    folder = false,
  ): Promise<boolean> {
    let current = root;
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      let stats: Stats;
      try {
        stats = await this.fs.lstat(current);
      } catch {
        return false;
      }
      if (stats.isSymbolicLink()) return false;
      const last = index === parts.length - 1;
      if (last && !folder ? !stats.isFile() : !stats.isDirectory())
        return false;
    }
    return true;
  }

  /** Reads one allowlisted file, or returns null when it is missing or not allowed. */
  async read(botDir: string, relative: string): Promise<ReadFile | null> {
    const normal = relative.replace(/\\/g, '/');
    if (!allowedBotFile(normal)) return null;
    const parts = normal.split('/');
    if (!(await this.plain(botDir, parts))) return null;
    let bytes: Buffer;
    try {
      bytes = await this.fs.readHead(
        join(botDir, ...parts),
        MAX_FILE_BYTES + 1,
      );
    } catch {
      return null;
    }
    const truncated = bytes.length > MAX_FILE_BYTES;
    let text = bytes.subarray(0, MAX_FILE_BYTES).toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { path: normal, text, truncated };
  }

  /** Size and change time of an allowlisted file, from lstat only, or '' when missing. */
  async stamp(botDir: string, relative: string): Promise<string> {
    if (!allowedBotFile(relative)) return '';
    try {
      const stats = await this.fs.lstat(join(botDir, ...relative.split('/')));
      return stats.isFile() ? `${stats.size}:${stats.mtimeMs}` : '';
    } catch {
      return '';
    }
  }

  /** Plain sub-folders of a folder, skipping links and hidden names. */
  private async entries(dir: string): Promise<Dirent[]> {
    try {
      return (await this.fs.readdir(dir))
        .filter((e) => !e.isSymbolicLink() && !e.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  }

  /** The folder names under the bots folder that hold a bot.json. */
  async botFolders(botsDir: string): Promise<string[]> {
    if (!(await this.plainDir(botsDir))) return [];
    return (await this.entries(botsDir))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  }

  private async plainDir(dir: string): Promise<boolean> {
    try {
      const stats = await this.fs.lstat(dir);
      return stats.isDirectory();
    } catch {
      return false;
    }
  }

  /** id, name and agent from bot.json; nothing else is kept. */
  async botJson(
    botDir: string,
  ): Promise<{ id: string; name: string; agent: string } | null> {
    const file = await this.read(botDir, BOT_FILE);
    if (!file || file.truncated) return null;
    try {
      const value = JSON.parse(file.text) as Record<string, unknown>;
      const text = (v: unknown) => (typeof v === 'string' ? v : '');
      return {
        id: text(value.id),
        name: text(value.name),
        agent: text(value.agent),
      };
    } catch {
      return null;
    }
  }

  role(botDir: string): Promise<ReadFile | null> {
    return this.read(botDir, ROLE_FILE);
  }

  /** Every allowlisted Markdown path under memory/, journal included. */
  async memoryPaths(botDir: string): Promise<string[]> {
    const found: string[] = [];
    const walk = async (relative: string, depth: number): Promise<void> => {
      if (depth > 5 || found.length >= MAX_LISTED) return;
      if (!(await this.plain(botDir, relative.split('/'), true))) return;
      for (const entry of await this.entries(join(botDir, relative))) {
        const child = `${relative}/${entry.name}`;
        if (entry.isDirectory()) {
          if (allowedBotFile(`${child}/x.md`)) await walk(child, depth + 1);
        } else if (entry.isFile() && allowedBotFile(child)) found.push(child);
      }
    };
    await walk(MEMORY_DIR, 1);
    return found;
  }

  /** MEMORY.md, then memory/**\/*.md outside the journal. */
  async memory(botDir: string): Promise<ReadFile[]> {
    const out: ReadFile[] = [];
    const main = await this.read(botDir, MEMORY_FILE);
    if (main) out.push(main);
    for (const path of await this.memoryPaths(botDir)) {
      if (path.startsWith(`${JOURNAL_DIR}/`)) continue;
      const file = await this.read(botDir, path);
      if (file) out.push(file);
    }
    return out;
  }

  /** Journal month files, newest first. */
  async journalFiles(botDir: string, limit = 24): Promise<ReadFile[]> {
    const paths = (await this.memoryPaths(botDir))
      .filter((p) => p.startsWith(`${JOURNAL_DIR}/`))
      .sort()
      .reverse()
      .slice(0, limit);
    const out: ReadFile[] = [];
    for (const path of paths) {
      const file = await this.read(botDir, path);
      if (file) out.push(file);
    }
    return out;
  }

  /** skills/<name>/SKILL.md files. */
  async skills(botDir: string): Promise<ReadFile[]> {
    if (!(await this.plain(botDir, [SKILLS_DIR], true))) return [];
    const out: ReadFile[] = [];
    for (const entry of await this.entries(join(botDir, SKILLS_DIR))) {
      if (!entry.isDirectory() || out.length >= MAX_LISTED) continue;
      const file = await this.read(
        botDir,
        `${SKILLS_DIR}/${entry.name}/${SKILL_FILE}`,
      );
      if (file) out.push(file);
    }
    return out;
  }
}

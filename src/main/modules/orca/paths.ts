// The only file that names Orca paths. Everything else asks this file where
// Orca keeps things and which bot files may be opened.

import { join } from 'node:path';

/** Where Orca keeps bot folders, under the given home folder. */
export function botsDir(homeDir: string): string {
  return join(homeDir, '.orca', 'bots');
}

/** The Orca command line program of a per-user Orca install. */
export function orcaExecutable(localAppData: string): string {
  return join(localAppData, 'Programs', 'orca', 'resources', 'bin', 'orca.exe');
}

/** The Orca cache inside the Agent Ops data folder. */
export function cacheFile(dataDir: string): string {
  return join(dataDir, 'orca', 'cache.json');
}

export const BOT_FILE = 'bot.json';
export const ROLE_FILE = 'SOUL.md';
export const MEMORY_FILE = 'MEMORY.md';
export const MEMORY_DIR = 'memory';
export const JOURNAL_DIR = 'memory/journal';
export const SKILLS_DIR = 'skills';
export const SKILL_FILE = 'SKILL.md';

/**
 * Folders inside a bot folder that are never listed or opened: they hold
 * webhook payloads, inbox messages, tools and prompts that may carry secrets.
 */
export const DENIED_DIRS = [
  'webhook-calls',
  'lark-inbox',
  'tools',
  'prompts',
] as const;

/**
 * allowedBotFile says whether a path relative to a bot folder may be opened.
 * Only bot.json, SOUL.md, MEMORY.md, memory/**\/*.md and skills/<name>/SKILL.md
 * qualify. Hidden names (such as .env), parent references and anything with a
 * credential, secret, token or key in its name never qualify.
 */
export function allowedBotFile(relative: string): boolean {
  const parts = relative.replace(/\\/g, '/').split('/');
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        part.startsWith('.') ||
        part.includes(':') ||
        /credential|secret|token|password|\.env|(^|[-_.])keys?([-_.]|$)/i.test(
          part,
        ) ||
        (DENIED_DIRS as readonly string[]).includes(part.toLowerCase()),
    )
  )
    return false;
  if (parts.length === 1)
    return [BOT_FILE, ROLE_FILE, MEMORY_FILE].includes(parts[0]!);
  if (parts[0] === MEMORY_DIR)
    return parts.length <= 6 && /\.md$/i.test(parts[parts.length - 1]!);
  if (parts[0] === SKILLS_DIR)
    return parts.length === 3 && parts[2] === SKILL_FILE;
  return false;
}

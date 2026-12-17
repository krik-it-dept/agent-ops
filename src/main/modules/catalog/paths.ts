// The only file that names where rules and skills live. Everything else in
// the catalog asks this file for its source folders and which files it may open.

import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export type CatalogSourceKind =
  | 'claude-rules'
  | 'claude-skills'
  | 'synced'
  | 'profile-rules'
  | 'profile-skills'
  | 'bot-skills'
  | 'bot-linked'
  | 'repo-rules'
  | 'repo-skills'
  | 'repo-bot-skills';

/** A folder the catalog reads, with what kind of items it holds and who loads them. */
export interface CatalogRoot {
  kind: CatalogSourceKind;
  /** 'rule' roots hold <name>.md files; 'skill' roots hold <name>/SKILL.md folders. */
  holds: 'rule' | 'skill';
  dir: string;
  /** A short owner-facing name of the place, e.g. "~/.claude/skills". */
  label: string;
  /** Orca profile id, bot folder name or bot id, when the root belongs to one. */
  owner?: string;
}

export interface CatalogHomes {
  /** The user's profile folder (%USERPROFILE%). */
  homeDir: string;
  /** %APPDATA%, where Orca keeps profiles and bot-linked skills. */
  roamingAppData: string;
  /** The agent-skills folder of the private repo, or '' when there is none. */
  agentSkillsDir: string;
}

export const SKILL_FILE = 'SKILL.md';
export const CLAUDE_DIR = '.claude';
export const SYNCED_DIR = 'synced';

export const claudeRules = (h: CatalogHomes) =>
  join(h.homeDir, CLAUDE_DIR, 'rules');
export const claudeSkills = (h: CatalogHomes) =>
  join(h.homeDir, CLAUDE_DIR, 'skills');
export const profilesDir = (h: CatalogHomes) =>
  join(h.roamingAppData, 'orca', 'claude-profiles');
export const profileHome = (h: CatalogHomes, id: string) =>
  join(profilesDir(h), id, 'home');
export const botsDir = (h: CatalogHomes) => join(h.homeDir, '.orca', 'bots');
export const botLinkedDir = (h: CatalogHomes) =>
  join(h.roamingAppData, 'orca', 'bot-linked-skills');

/**
 * Where the agent-skills folder is: AGENT_OPS_SKILLS_DIR when set, otherwise
 * the `agent-skills` folder next to the Tasks folder (both live in the one
 * private repo). A relative AGENT_OPS_SKILLS_DIR is taken from the home
 * folder, never from the app's working folder. No machine path is built in.
 */
export function agentSkillsFolder(
  tasksDir: string,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir(),
): string {
  const named = env.AGENT_OPS_SKILLS_DIR?.trim();
  if (named) return isAbsolute(named) ? named : resolve(homeDir, named);
  return tasksDir ? join(tasksDir, '..', 'agent-skills') : '';
}

/**
 * allowedCatalogFile says whether a file name may be opened: only SKILL.md
 * and rule Markdown files, never hidden names or names that suggest secrets.
 */
export function allowedCatalogFile(name: string, holds: 'rule' | 'skill') {
  if (
    !name ||
    name.startsWith('.') ||
    /[\\/:]/.test(name) ||
    /credential|secret|token|password|\.env|(^|[-_.])keys?([-_.]|$)/i.test(name)
  )
    return false;
  return holds === 'skill' ? name === SKILL_FILE : /\.md$/i.test(name);
}

/** README files describe a folder; they are not rules or skills. */
export const isReadme = (name: string) => /^readme\.md$/i.test(name);

// The <dataDir>\config.json schema, compatible with the Go baseline (version 1).
// Unknown keys are kept as they are; the legacy keys stateFile and slotsFile
// are dropped on the next save. integrations and integrationsSeeded belong to
// the Skills module and are kept verbatim here.

import { readTaskListSources } from '../plans/repo-task-lists';
import type { TaskListSource } from '../../../shared/contracts';
import {
  cleanPath,
  isAbsolutePath,
  isNetworkOrDevicePath,
  overlaps,
  pathKey,
} from '../../lib/safe-io/paths';
import { stripBom } from '../../lib/safe-io/safe-io';
import { PROJECT_ID_PATTERN, TASKS_PROJECT_ID } from './identity';
import {
  DEFAULT_READINESS,
  readViewLayouts,
  type ViewLayouts,
  type ReadinessThresholds,
} from '../../../shared/contracts/dto';
import {
  NO_TARGET,
  readTarget,
  type BackupTargetSetting,
} from '../backup/target';

export const CONFIG_VERSION = 1;
export const MAX_PROJECT_NAME_BYTES = 120;
/** The time Go writes for a zero time.Time, used when a project has no addedAt. */
export const ZERO_TIME = '0001-01-01T00:00:00Z';

/** Keys of earlier releases that are ignored on load and dropped on save. */
export const LEGACY_KEYS = ['stateFile', 'slotsFile'] as const;

export type ProjectKind = 'repo' | 'folder';
export type Theme = '' | 'system' | 'light' | 'dark';

/** Project is one workspace: a repository, or a folder whose direct children are repositories. */
export interface Project {
  id: string;
  path: string;
  name: string;
  kind: ProjectKind;
  enabled: boolean;
  /** RFC 3339 time the workspace was added. */
  addedAt: string;
}

export interface AppConfig {
  version: number;
  setupComplete: boolean;
  projects: Project[];
  /** The shared Tasks folder, <tasksDir>\<workspace>\<plan>.md; '' until chosen. */
  tasksDir: string;
  /** The Tasks folder before the last change, while it may still hold plans. */
  previousTasksDir: string;
  notifications: boolean;
  /** '' means system. */
  theme: Theme;
  /** Interface scale; '' means default. */
  textSize: TextSize;
  shortcuts: boolean;
  /** Agent Ops keeps its hooks in Claude Code settings (installed app only). */
  claudeHooks: boolean;
  /** The Agent data folder (the agent-skills folder) holding logs\mistakes and logs\proofs; '' means the data folder. */
  agentDataDir: string;
  /** Thresholds of the scorecard's readiness badge; defaults are not saved. */
  readiness: ReadinessThresholds;
  viewLayouts: ViewLayouts;
  readOnlyTaskSources?: TaskListSource[];
  /** Where the daily backup pushes; an empty repo means nothing is backed up. */
  backupTarget: BackupTargetSetting;
  pickerDirectory: string;
  /** Owned by the Skills module; kept verbatim (undefined when absent). */
  integrations?: unknown;
  integrationsSeeded?: unknown;
  /** Top-level keys this release does not know, kept for a newer release or another module. */
  extra: Record<string, unknown>;
}

export function defaultConfig(): AppConfig {
  return {
    version: CONFIG_VERSION,
    setupComplete: false,
    projects: [],
    tasksDir: '',
    previousTasksDir: '',
    notifications: true,
    theme: '',
    textSize: '',
    shortcuts: true,
    claudeHooks: true,
    agentDataDir: '',
    readiness: { ...DEFAULT_READINESS },
    viewLayouts: {},
    backupTarget: { ...NO_TARGET },
    pickerDirectory: '',
    extra: {},
  };
}

export function cloneConfig(c: AppConfig): AppConfig {
  return structuredClone(c);
}

export const TEXT_SIZES = ['small', 'default', 'large', 'larger'] as const;
export type TextSize = (typeof TEXT_SIZES)[number] | '';
export function validTextSize(size: unknown): size is TextSize {
  return size === '' || (TEXT_SIZES as readonly unknown[]).includes(size);
}

/** The highest allowed value of each readiness threshold. */
export const READINESS_LIMITS: Record<keyof ReadinessThresholds, number> = {
  minDonePerWeek: 100,
  rightFirstTime: 100,
  proofRate: 100,
  maxHighSeverity: 100,
};
/** A whole number from 0 to the limit of that threshold. */
export function validThreshold(
  key: keyof ReadinessThresholds,
  value: unknown,
): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= READINESS_LIMITS[key]
  );
}
/**
 * parseReadiness keeps every valid saved threshold and uses the default for
 * the rest, so one bad value never makes the settings unreadable.
 */
export function parseReadiness(raw: unknown): ReadinessThresholds {
  const out = { ...DEFAULT_READINESS };
  if (!isRecord(raw)) return out;
  for (const key of Object.keys(out) as (keyof ReadinessThresholds)[])
    if (validThreshold(key, raw[key])) out[key] = raw[key];
  return out;
}

/** validAgentDataDir accepts '' or an absolute folder path on this computer. */
export function validAgentDataDir(dir: unknown): dir is string {
  return (
    typeof dir === 'string' &&
    (dir === '' ||
      (dir.length <= 1024 &&
        isAbsolutePath(dir) &&
        !isNetworkOrDevicePath(dir) &&
        !/\p{Cc}/u.test(dir)))
  );
}

export function validTheme(theme: unknown): theme is Theme {
  return (
    theme === '' || theme === 'system' || theme === 'light' || theme === 'dark'
  );
}

/** ConfigContentError is a config.json that was read but is not valid settings; only this kind is moved aside. */
export class ConfigContentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigContentError';
  }
}

/** NewerConfigError marks a file written by a newer release; it is kept as it is, never moved aside or migrated. */
export class NewerConfigError extends Error {
  constructor(readonly fileVersion: number) {
    super(
      `settings were saved by a newer Agent Ops (settings version ${fileVersion})`,
    );
    this.name = 'NewerConfigError';
  }
}

const KNOWN_KEYS = new Set([
  'version',
  'setupComplete',
  'projects',
  'tasksDir',
  'previousTasksDir',
  'notifications',
  'theme',
  'textSize',
  'shortcuts',
  'claudeHooks',
  'agentDataDir',
  'readiness',
  'viewLayouts',
  'readOnlyTaskSources',
  'backupTarget',
  'pickerDirectory',
  'integrations',
  'integrationsSeeded',
  ...LEGACY_KEYS,
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function field<T>(
  obj: Record<string, unknown>,
  key: string,
  kind: 'string' | 'boolean' | 'number',
  fallback: T,
  where = '',
): T {
  const v = obj[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== kind)
    throw new ConfigContentError(
      `invalid JSON: ${where}${key} must be a ${kind}`,
    );
  return v as T;
}

function parseProject(raw: unknown, index: number): Project {
  if (!isRecord(raw))
    throw new ConfigContentError(
      `invalid JSON: project ${index + 1} must be an object`,
    );
  const where = `project ${index + 1} `;
  return {
    id: field(raw, 'id', 'string', '', where),
    path: field(raw, 'path', 'string', '', where),
    name: field(raw, 'name', 'string', '', where),
    kind: field(raw, 'kind', 'string', '' as ProjectKind, where),
    enabled: field(raw, 'enabled', 'boolean', false, where),
    addedAt: field(raw, 'addedAt', 'string', ZERO_TIME, where),
  };
}

/**
 * parseConfig turns config.json text into settings without validating them.
 * notifications and shortcuts default to on when absent, as in the baseline.
 */
export function parseConfig(text: string): AppConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(stripBom(text));
  } catch (err) {
    throw new ConfigContentError(`invalid JSON: ${(err as Error).message}`);
  }
  if (!isRecord(raw))
    throw new ConfigContentError(
      'invalid JSON: the settings must be an object',
    );
  const projectsRaw = raw.projects;
  if (
    projectsRaw !== undefined &&
    projectsRaw !== null &&
    !Array.isArray(projectsRaw)
  ) {
    throw new ConfigContentError('invalid JSON: projects must be a list');
  }
  const version = field(raw, 'version', 'number', 0);
  if (!Number.isInteger(version))
    throw new ConfigContentError(
      'invalid JSON: version must be a whole number',
    );
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw))
    if (!KNOWN_KEYS.has(k)) extra[k] = v;
  const config: AppConfig = {
    version,
    setupComplete: field(raw, 'setupComplete', 'boolean', false),
    projects: (projectsRaw ?? []).map(parseProject),
    tasksDir: field(raw, 'tasksDir', 'string', ''),
    previousTasksDir: field(raw, 'previousTasksDir', 'string', ''),
    notifications: field(raw, 'notifications', 'boolean', true),
    theme: field(raw, 'theme', 'string', '' as Theme),
    textSize: field(raw, 'textSize', 'string', '' as TextSize),
    shortcuts: field(raw, 'shortcuts', 'boolean', true),
    claudeHooks: field(raw, 'claudeHooks', 'boolean', true),
    agentDataDir: field(raw, 'agentDataDir', 'string', ''),
    readiness: parseReadiness(raw.readiness),
    viewLayouts: readViewLayouts(raw.viewLayouts),
    // A bad saved value means no backup repository, never unreadable settings.
    backupTarget: readTarget(raw.backupTarget),
    pickerDirectory: field(raw, 'pickerDirectory', 'string', ''),
    extra,
  };
  if (raw.readOnlyTaskSources !== undefined)
    // Skip only bad or repeated entries: one bad line must not wipe the list.
    config.readOnlyTaskSources = readTaskListSources(raw.readOnlyTaskSources);
  if (raw.integrations !== undefined && raw.integrations !== null)
    config.integrations = raw.integrations;
  if (raw.integrationsSeeded !== undefined && raw.integrationsSeeded !== null)
    config.integrationsSeeded = raw.integrationsSeeded;
  return config;
}

/**
 * validateConfig returns why the settings are invalid, in a sentence for the
 * owner, or '' when they are valid. A newer version throws NewerConfigError.
 */
export function validateConfig(c: AppConfig): string {
  if (c.version > CONFIG_VERSION) throw new NewerConfigError(c.version);
  if (c.version !== CONFIG_VERSION)
    return `unsupported settings version ${c.version}`;
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const [i, p] of c.projects.entries()) {
    if (!PROJECT_ID_PATTERN.test(p.id) || p.id === TASKS_PROJECT_ID)
      return `project ${i + 1} has an invalid id`;
    if (ids.has(p.id)) return `duplicate project id "${p.id}"`;
    ids.add(p.id);
    if (!isAbsolutePath(p.path))
      return `project "${p.id}" path must be absolute`;
    const key = pathKey(p.path);
    if (paths.has(key)) return `project path "${p.path}" is listed twice`;
    paths.add(key);
    if (p.kind !== 'repo' && p.kind !== 'folder')
      return `project "${p.id}" kind must be repo or folder`;
    if (
      p.name.trim() === '' ||
      Buffer.byteLength(p.name, 'utf8') > MAX_PROJECT_NAME_BYTES
    ) {
      return `project "${p.id}" needs a name of at most ${MAX_PROJECT_NAME_BYTES} characters`;
    }
  }
  // A folder inside another project would be collected twice under two keys.
  for (let i = 0; i < c.projects.length; i++) {
    for (let j = i + 1; j < c.projects.length; j++) {
      const a = c.projects[i]!;
      const b = c.projects[j]!;
      if (overlaps(pathKey(a.path), pathKey(b.path))) {
        return `projects "${a.path}" and "${b.path}" overlap: one folder contains the other`;
      }
    }
  }
  if (!validTheme(c.theme)) return 'theme must be system, light or dark';
  if (!validTextSize(c.textSize))
    return 'text size must be small, default, large or larger';
  for (const dir of [c.tasksDir, c.previousTasksDir]) {
    if (dir !== '' && (!isAbsolutePath(dir) || isNetworkOrDevicePath(dir))) {
      return 'the Tasks folder must be an absolute path on this computer';
    }
  }
  if (!validAgentDataDir(c.agentDataDir))
    return 'the Agent data folder must be an absolute path on this computer';
  const target = readTarget(c.backupTarget);
  if (
    target.repo !== c.backupTarget.repo ||
    target.branch !== c.backupTarget.branch ||
    target.signInAs !== c.backupTarget.signInAs
  )
    return 'the backup repository must be a GitHub owner/name';
  return '';
}

/** serializeConfig writes the baseline's key order and omissions, then unknown keys, with a final newline. */
export function serializeConfig(c: AppConfig): string {
  const out: Record<string, unknown> = {
    version: c.version,
    setupComplete: c.setupComplete,
    projects: c.projects.map((p) => ({
      id: p.id,
      path: p.path,
      name: p.name,
      kind: p.kind,
      enabled: p.enabled,
      addedAt: p.addedAt,
    })),
  };
  if (c.tasksDir !== '') out.tasksDir = c.tasksDir;
  if (c.previousTasksDir !== '') out.previousTasksDir = c.previousTasksDir;
  out.notifications = c.notifications;
  if (c.theme !== '') out.theme = c.theme;
  if (c.textSize !== '') out.textSize = c.textSize;
  out.shortcuts = c.shortcuts;
  if (!c.claudeHooks) out.claudeHooks = false;
  if (c.agentDataDir !== '') out.agentDataDir = c.agentDataDir;
  if (
    (Object.keys(DEFAULT_READINESS) as (keyof ReadinessThresholds)[]).some(
      (k) => c.readiness[k] !== DEFAULT_READINESS[k],
    )
  )
    out.readiness = { ...c.readiness };
  if (c.readOnlyTaskSources !== undefined)
    out.readOnlyTaskSources = c.readOnlyTaskSources;
  if (Object.keys(c.viewLayouts).length) out.viewLayouts = c.viewLayouts;
  if (c.backupTarget.repo !== '')
    out.backupTarget = {
      repo: c.backupTarget.repo,
      ...(c.backupTarget.branch ? { branch: c.backupTarget.branch } : {}),
      ...(c.backupTarget.signInAs ? { signInAs: c.backupTarget.signInAs } : {}),
    };
  if (c.pickerDirectory !== '') out.pickerDirectory = c.pickerDirectory;
  if (c.integrations !== undefined) out.integrations = c.integrations;
  if (c.integrationsSeeded !== undefined)
    out.integrationsSeeded = c.integrationsSeeded;
  for (const [k, v] of Object.entries(c.extra)) {
    if (!KNOWN_KEYS.has(k)) out[k] = v;
  }
  return JSON.stringify(out, null, 2) + '\n';
}

/** cleanProjectPath is the stored form of a workspace folder. */
export function cleanProjectPath(p: string): string {
  return cleanPath(p);
}

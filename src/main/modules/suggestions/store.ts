// The files suggestions keep in the Agent Ops data folder:
//   <data folder>/suggestions/dismissed.json  topics the owner dismissed (90 days)
//   <data folder>/drafts/skills/<name>/SKILL.md  skill drafts from Make a skill
// Nothing is written anywhere else. Folder names are checked by
// validSkillName before they are joined to a path, links are refused, and
// an existing draft is never replaced.

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
} from 'node:fs/promises';
import { join } from 'node:path';
import {
  pathKey,
  pathWithin,
  realPath,
  timestamp,
  writeFileAtomic,
} from '../../lib/safe-io';
import { activeDismissals, validSkillName, type Dismissal } from './group';

export const SUGGESTIONS_DIR = 'suggestions';
export const DISMISSED_FILE = 'dismissed.json';
export const DRAFTS_DIR = 'drafts';
export const SKILL_DRAFTS_DIR = 'skills';
export const SKILL_FILE = 'SKILL.md';
/** Dismissals kept at most; the oldest go first. */
export const MAX_DISMISSALS = 500;
const MAX_FILE_BYTES = 1024 * 1024;

export class SuggestionError extends Error {}

export const dismissedFile = (dataDir: string) =>
  join(dataDir, SUGGESTIONS_DIR, DISMISSED_FILE);
export const skillDraftsDir = (dataDir: string) =>
  join(dataDir, DRAFTS_DIR, SKILL_DRAFTS_DIR);

const KEY = /^[a-z][a-z ]{2,199}$/;

function isDismissal(value: unknown): value is Dismissal {
  const d = value as Dismissal;
  return (
    !!d &&
    typeof d === 'object' &&
    typeof d.key === 'string' &&
    KEY.test(d.key) &&
    typeof d.topic === 'string' &&
    d.topic.length <= 200 &&
    typeof d.at === 'string' &&
    Number.isFinite(Date.parse(d.at))
  );
}

export interface DismissalsFile {
  topics: Dismissal[];
  /** The file exists but could not be read as a dismissal list. */
  corrupt: boolean;
}

/** The dismissals on file; a missing file is no dismissals, an unreadable one is marked corrupt. */
export async function readDismissals(dataDir: string): Promise<DismissalsFile> {
  const file = dismissedFile(dataDir);
  let text: string;
  try {
    const info = await lstat(file);
    // A link or folder is never read; writing replaces it with a plain file.
    if (!info.isFile()) return { topics: [], corrupt: false };
    if (info.size > MAX_FILE_BYTES) return { topics: [], corrupt: true };
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT')
      return { topics: [], corrupt: false };
    throw e;
  }
  try {
    const value = JSON.parse(text) as { v?: unknown; topics?: unknown };
    if (value?.v === 1 && Array.isArray(value.topics))
      return { topics: value.topics.filter(isDismissal), corrupt: false };
  } catch {
    /* Falls through: not JSON. */
  }
  return { topics: [], corrupt: true };
}

/** Before a corrupt dismissal file is replaced, a copy is kept next to it as <name>.<time>.bad. */
async function keepBadCopy(dataDir: string, now: Date): Promise<void> {
  const file = dismissedFile(dataDir);
  const bad = `${file}.${timestamp(now)}.bad`;
  try {
    await copyFile(file, bad, constants.COPYFILE_EXCL);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
}
/** Refuses a link at any folder Agent Ops writes into below the data folder. */
async function refuseLinks(dataDir: string, parts: string[]): Promise<void> {
  let dir = dataDir;
  for (const part of parts) {
    dir = join(dir, part);
    try {
      const info = await lstat(dir);
      if (info.isSymbolicLink() || !info.isDirectory())
        throw new SuggestionError(
          `${dir} is a link or not a folder, so Agent Ops does not write there.`,
        );
    } catch (e) {
      if (e instanceof SuggestionError) throw e;
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      return;
    }
  }
}

/** dismiss adds a topic (or renews it) and drops dismissals older than 90 days. */
export async function dismiss(
  dataDir: string,
  topic: { key: string; topic: string },
  now: Date,
): Promise<void> {
  if (!KEY.test(topic.key)) throw new SuggestionError('Not a suggestion.');
  await refuseLinks(dataDir, [SUGGESTIONS_DIR]);
  const before = await readDismissals(dataDir);
  if (before.corrupt) await keepBadCopy(dataDir, now);
  const kept = activeDismissals(before.topics, now).filter(
    (d) => d.key !== topic.key,
  );
  kept.push({
    key: topic.key,
    topic: topic.topic.slice(0, 200),
    at: now.toISOString(),
  });
  await writeFileAtomic(
    dismissedFile(dataDir),
    JSON.stringify({ v: 1, topics: kept.slice(-MAX_DISMISSALS) }, null, 2),
  );
}

/** restore shows a dismissed topic again. */
export async function restore(
  dataDir: string,
  key: string,
  now: Date,
): Promise<void> {
  if (!KEY.test(key)) throw new SuggestionError('Not a suggestion.');
  const before = (await readDismissals(dataDir)).topics;
  // A corrupt file holds no dismissal to remove, so it is left alone.
  if (!before.some((d) => d.key === key)) return;
  await refuseLinks(dataDir, [SUGGESTIONS_DIR]);
  await writeFileAtomic(
    dismissedFile(dataDir),
    JSON.stringify(
      {
        v: 1,
        topics: activeDismissals(before, now).filter((d) => d.key !== key),
      },
      null,
      2,
    ),
  );
}

/** Skill names that already have a draft, with the draft's path. */
export async function readDrafts(
  dataDir: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const root = skillDraftsDir(dataDir);
  try {
    for (const entry of await readdir(root, { withFileTypes: true }))
      if (entry.isDirectory() && validSkillName(entry.name)) {
        const file = join(root, entry.name, SKILL_FILE);
        try {
          if ((await lstat(file)).isFile()) out.set(entry.name, file);
        } catch {
          /* A folder without SKILL.md has no draft. */
        }
      }
  } catch {
    /* No drafts folder yet. */
  }
  return out;
}

/**
 * writeDraft creates <data folder>/drafts/skills/<name>/SKILL.md. It returns
 * created: false and writes nothing when that file already exists. The
 * folder must stay inside the data folder after links are resolved.
 */
export async function writeDraft(
  dataDir: string,
  name: string,
  text: string,
): Promise<{ path: string; created: boolean }> {
  if (!validSkillName(name))
    throw new SuggestionError(
      'A skill name uses only a-z, 0-9 and single dashes, at most 64 characters.',
    );
  const folder = join(skillDraftsDir(dataDir), name);
  const file = join(folder, SKILL_FILE);
  await refuseLinks(dataDir, [DRAFTS_DIR, SKILL_DRAFTS_DIR, name]);
  const inside = async () =>
    pathWithin(
      pathKey(await realPath(folder)),
      pathKey(await realPath(dataDir)),
    );
  if (!(await inside()))
    throw new SuggestionError('The draft would land outside the data folder.');
  await mkdir(folder, { recursive: true });
  // Checked again now the folders exist: none of them may have become a link.
  await refuseLinks(dataDir, [DRAFTS_DIR, SKILL_DRAFTS_DIR, name]);
  if (!(await inside()))
    throw new SuggestionError('The draft would land outside the data folder.');
  try {
    await lstat(file);
    return { path: file, created: false };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  // Written whole to a temporary file, then linked into place: the draft
  // appears complete or not at all, and link fails if one appeared meanwhile.
  const tmp = join(
    folder,
    `.${SKILL_FILE}.${randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    const handle = await open(tmp, 'wx', 0o644);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(tmp, file);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return { path: file, created: false };
      // Some drives (FAT, network) have no hard links: create with wx instead.
      if (
        !['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV', 'EINVAL'].includes(code ?? '')
      )
        throw e;
      try {
        await copyFile(tmp, file, constants.COPYFILE_EXCL);
      } catch (copyError) {
        if ((copyError as NodeJS.ErrnoException).code === 'EEXIST')
          return { path: file, created: false };
        throw copyError;
      }
    }
    return { path: file, created: true };
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}

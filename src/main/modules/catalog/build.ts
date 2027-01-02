// Turns the found files into catalog items: one per real path, with who can
// load it, its newest change and the flags the owner reads in the table.

import { createHash } from 'node:crypto';
import type {
  CatalogItem,
  CatalogLocation,
} from '../../../shared/contracts/dto';
import type { FoundFile } from './scan';
import {
  changelogReason,
  repoRelative,
  type ChangelogLine,
  type GitState,
} from './git';

export interface BuildContext {
  /** The real path of agent-skills, or '' when it is missing. */
  repoReal: string;
  git: GitState | null;
  changelog: ChangelogLine[];
  /** Bot name by bot folder name or bot id. */
  botName(owner: string): string;
  /** Versions the app itself ships, e.g. { 'task-plan': '6' }. */
  shipped: Record<string, string>;
}

const REPO_SOURCES = ['repo-rules', 'repo-skills', 'repo-bot-skills'];

export const itemId = (realPath: string) =>
  createHash('sha256')
    .update(realPath.replace(/\\/g, '/').toLowerCase())
    .digest('hex')
    .slice(0, 16);

const under = (root: string, path: string) => {
  if (!root) return false;
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return path
    .replace(/\\/g, '/')
    .toLowerCase()
    .startsWith(r + '/');
};

function user(file: FoundFile, ctx: BuildContext): string | null {
  const { kind, owner = '' } = file.root;
  if (kind === 'claude-rules' || kind === 'claude-skills' || kind === 'synced')
    return 'Claude Code';
  if (kind === 'profile-rules' || kind === 'profile-skills')
    return `Orca profile ${owner.slice(0, 8)}`;
  if (kind === 'bot-skills' || kind === 'bot-linked')
    return `Bot ${ctx.botName(owner)}`;
  return null;
}

/** Numeric compare of dotted versions: "6" > "5.2". */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export function buildItems(
  files: FoundFile[],
  ctx: BuildContext,
): CatalogItem[] {
  const groups = new Map<string, FoundFile[]>();
  for (const f of files) {
    // Identical copies of one skill inside synced/ are one row with a copy count.
    const key =
      f.root.kind === 'synced'
        ? `synced:${f.name.toLowerCase()}:${f.hash}`
        : f.realPath.replace(/\\/g, '/').toLowerCase();
    const list = groups.get(key) ?? [];
    list.push(f);
    groups.set(key, list);
  }
  const items: CatalogItem[] = [];
  for (const list of groups.values()) {
    // Prefer a live location's name over the repo copy's.
    const first =
      list.find((f) => !REPO_SOURCES.includes(f.root.kind)) ?? list[0]!;
    const locations: CatalogLocation[] = list.map((f) => ({
      source: f.root.kind,
      label: f.root.label,
      path: f.path,
    }));
    const usedBy = [
      ...new Set(list.map((f) => user(f, ctx)).filter((u): u is string => !!u)),
    ];
    const live = list.some((f) => !REPO_SOURCES.includes(f.root.kind));
    const liveManaged = list.some(
      (f) => !REPO_SOURCES.includes(f.root.kind) && f.root.kind !== 'synced',
    );
    const inRepo =
      under(ctx.repoReal, first.realPath) ||
      list.some((f) => REPO_SOURCES.includes(f.root.kind));
    const rel =
      inRepo && ctx.git ? repoRelative(ctx.git.root, first.realPath) : null;
    const commit = rel ? ctx.git?.commits.get(rel) : undefined;
    const dirty = rel ? !!ctx.git?.dirty.has(rel) : false;
    const reason = inRepo ? changelogReason(ctx.changelog, first.name) : '';
    items.push({
      id: itemId(first.realPath),
      name: first.name,
      kind: first.root.holds,
      copies: new Set(list.map((f) => f.realPath.toLowerCase())).size,
      description: first.front.description,
      version: first.front.version,
      hash: first.hash,
      realPath: first.realPath,
      locations,
      usedBy,
      lastChanged: commit && !dirty ? commit.at : first.mtime,
      lastReason: dirty ? '' : reason || commit?.subject || '',
      inRepo,
      flags: {
        duplicate: null,
        outdated: null,
        changedOutsideGit: dirty,
        notInRepo: !!ctx.repoReal && liveManaged && !inRepo,
        notLinked: inRepo && !live,
      },
    });
  }
  const byName = new Map<string, CatalogItem[]>();
  for (const item of items) {
    const key = `${item.kind}:${item.name.toLowerCase()}`;
    byName.set(key, [...(byName.get(key) ?? []), item]);
  }
  for (const [key, same] of byName) {
    // Only real duplicates count: copies in more than one non-synced place, or
    // a synced copy next to one from another source.
    const synced = (i: CatalogItem) =>
      i.locations.every((l) => l.source === 'synced');
    const others = same.filter((i) => !synced(i)).length;
    if (same.length > 1 && others >= 1) {
      const equal = same.every((i) => i.hash === same[0]!.hash);
      for (const i of same) i.flags.duplicate = equal ? 'same' : 'differs';
    }
    const name = key.slice(key.indexOf(':') + 1);
    const versions = same.map((i) => i.version).filter(Boolean);
    const shipped = key.startsWith('skill:') ? ctx.shipped[name] : undefined;
    if (shipped) versions.push(shipped);
    if (!versions.length) continue;
    const newest = versions.reduce((a, b) =>
      compareVersions(a, b) >= 0 ? a : b,
    );
    for (const i of same)
      if (i.version && compareVersions(i.version, newest) < 0)
        i.flags.outdated = `v${i.version}; newest is v${newest}`;
  }
  return items.sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === 'rule' ? -1 : 1) ||
      a.name.localeCompare(b.name) ||
      a.realPath.localeCompare(b.realPath),
  );
}

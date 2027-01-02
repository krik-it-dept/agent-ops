// Builds the bots:list and bots:get responses from the Orca cache, the bot
// folders (through the allowlist reader) and the recorded AI sessions.

import { join, relative, isAbsolute } from 'node:path';
import type {
  BotDetail,
  BotItem,
  BotItemLink,
  BotReadState,
  BotSkill,
  BotSummary,
  BotsResponse,
  OrcaStatus,
  OrphanBotFolder,
  SessionSummary,
} from '../../../shared/contracts';
import type { OrcaCache } from './cache';
import type { CliItem } from './cli';
import type { BotFiles } from './files';
import { parseJournal } from './journal';
import { botsDir } from './paths';

export const CLOSED_STATUSES = ['done', 'canceled', 'cancelled'];
const STATUS_ORDER = ['needs_you', 'in_progress', 'waiting', 'planned'];

export interface ReadContext {
  homeDir: string;
  files: BotFiles;
  cache: OrcaCache;
  status: OrcaStatus;
  sessions: SessionSummary[];
}
interface Folder {
  folder: string;
  dir: string;
  id: string;
  name: string;
  agent: string;
}

const iso = (ms: number): string => (ms > 0 ? new Date(ms).toISOString() : '');

async function folders(ctx: ReadContext): Promise<Folder[]> {
  const root = botsDir(ctx.homeDir);
  const out: Folder[] = [];
  for (const folder of await ctx.files.botFolders(root)) {
    const dir = join(root, folder);
    const json = await ctx.files.botJson(dir);
    if (!json) continue;
    out.push({ folder, dir, ...json });
  }
  return out;
}

/** Where a bot's data comes from: another server, or an older read. */
export function readState(
  cache: Pick<OrcaCache, 'bots' | 'unread'>,
  id: string,
): BotReadState {
  const key = id.toLowerCase();
  const bot = cache.bots.find((b) => b.id.toLowerCase() === key);
  return {
    server: bot?.server ?? '',
    unread: (bot && cache.unread[bot.id]) || null,
  };
}

export function isOpen(status: string): boolean {
  return !CLOSED_STATUSES.includes(status);
}

function inside(dir: string, cwd: string): boolean {
  if (!cwd) return false;
  const rel = relative(dir.toLowerCase(), cwd.toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function summary(
  ctx: ReadContext,
  base: { id: string; name: string; agent: string; paused: boolean },
  folder: Folder | undefined,
): Promise<BotSummary> {
  const openItems: Record<string, number> = {};
  for (const item of ctx.cache.items[base.id] ?? [])
    if (isOpen(item.status))
      openItems[item.status] = (openItems[item.status] ?? 0) + 1;
  let newestJournal = null;
  if (folder)
    for (const file of await ctx.files.journalFiles(folder.dir, 3)) {
      newestJournal = parseJournal([file.text], 1)[0] ?? null;
      if (newestJournal) break;
    }
  return {
    id: base.id,
    name: base.name,
    agent: base.agent,
    paused: base.paused,
    ...readState(ctx.cache, base.id),
    folder: folder?.folder ?? '',
    openItems,
    newestJournal,
    liveSessions: folder
      ? ctx.sessions.filter(
          (s) =>
            !['ended', 'quiet'].includes(s.state) && inside(folder.dir, s.cwd),
        ).length
      : 0,
    lastActivityAt: iso(ctx.cache.chats[base.id] ?? 0),
  };
}

export async function readBots(ctx: ReadContext): Promise<BotsResponse> {
  const found = await folders(ctx);
  const byId = new Map(found.map((f) => [f.id.toLowerCase(), f]));
  // Before Orca has ever answered, every folder is shown and none is called an orphan.
  if (!ctx.cache.checkedAt)
    return {
      bots: await Promise.all(
        found.map((f) =>
          summary(
            ctx,
            { id: f.id, name: f.name, agent: f.agent, paused: false },
            f,
          ),
        ),
      ),
      orphans: [],
      orca: ctx.status,
    };
  const live = new Set(ctx.cache.bots.map((b) => b.id.toLowerCase()));
  const bots = await Promise.all(
    ctx.cache.bots.map((b) => summary(ctx, b, byId.get(b.id.toLowerCase()))),
  );
  const orphans: OrphanBotFolder[] = found
    .filter((f) => !live.has(f.id.toLowerCase()))
    .map((f) => ({ folder: f.folder, name: f.name, id: f.id }));
  return { bots, orphans, orca: ctx.status };
}

function questionOf(value: unknown): { text: string; at: number } {
  if (typeof value === 'string') return { text: value, at: 0 };
  if (value && typeof value === 'object') {
    const q = value as Record<string, unknown>;
    const text = [q.text, q.question, q.title].find(
      (v): v is string => typeof v === 'string',
    );
    return { text: text ?? '', at: typeof q.at === 'number' ? q.at : 0 };
  }
  return { text: '', at: 0 };
}

function link(raw: CliItem['links'][number]): BotItemLink {
  return {
    kind: raw.kind,
    ref: raw.ref,
    title: raw.title || raw.name || '',
    state: raw.state ?? '',
    agent: raw.agent ?? '',
  };
}

export function toBotItem(
  item: CliItem,
  ctx: Pick<ReadContext, 'cache'>,
): BotItem {
  const question = questionOf(item.question);
  const events = ctx.cache.history[item.uid]?.events ?? [];
  const statusEvent = [...events]
    .reverse()
    .find((e) => e.kind === 'status' && e.data?.to === item.status);
  const since =
    question.at ||
    item.wait?.at ||
    statusEvent?.at ||
    item.updatedAt ||
    item.createdAt;
  return {
    uid: item.uid,
    number: item.number,
    title: item.title,
    status: item.status,
    doneMeans: item.doneMeans ?? '',
    question: question.text,
    waitingOn: item.wait?.text ?? '',
    since: iso(since),
    updatedAt: iso(item.updatedAt),
    links: item.links.map(link),
  };
}

function skillOf(text: string, path: string): BotSkill {
  const name = path.split('/')[1] ?? path;
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const field = (key: string) =>
    new RegExp(`^${key}:\\s*(.+)$`, 'm')
      .exec(front)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, '') ?? '';
  return {
    name: field('name') || name,
    description: field('description').slice(0, 1000),
  };
}

export async function readBot(
  ctx: ReadContext,
  id: string,
): Promise<BotDetail | null> {
  const key = id.toLowerCase();
  const found = await folders(ctx);
  const folder = found.find((f) => f.id.toLowerCase() === key);
  const orca = ctx.cache.bots.find((b) => b.id.toLowerCase() === key);
  if (!folder && !orca) return null;
  const bot = await summary(
    ctx,
    orca ?? {
      id: folder!.id,
      name: folder!.name,
      agent: folder!.agent,
      paused: false,
    },
    folder,
  );
  const items = (ctx.cache.items[orca?.id ?? ''] ?? [])
    .filter((i) => isOpen(i.status))
    .map((i) => toBotItem(i, ctx))
    .sort((a, b) => {
      const rank = (s: string) =>
        STATUS_ORDER.includes(s)
          ? STATUS_ORDER.indexOf(s)
          : STATUS_ORDER.length;
      return (
        rank(a.status) - rank(b.status) ||
        b.updatedAt.localeCompare(a.updatedAt)
      );
    });
  return {
    bot,
    role: folder ? await ctx.files.role(folder.dir) : null,
    memory: folder ? await ctx.files.memory(folder.dir) : [],
    journal: folder
      ? parseJournal(
          (await ctx.files.journalFiles(folder.dir)).map((f) => f.text),
        )
      : [],
    skills: folder
      ? (await ctx.files.skills(folder.dir)).map((f) => skillOf(f.text, f.path))
      : [],
    items,
    orca: ctx.status,
  };
}

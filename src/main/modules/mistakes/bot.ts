// Works out which bot a log record belongs to: the --bot value (an Orca bot
// ID or name, matched against the Orca cache), or the bot.json of the bot
// folder the command runs in. Only bot.json is opened, through the orca
// module's allowlist reader.

import path from 'node:path';
import { canonicalAgent } from '../plans/agents';
import { loadCache } from '../orca/cache';
import { BotFiles } from '../orca/files';
import { BOT_FILE, botsDir } from '../orca/paths';
import { BOT_ID, MAX_NAME, type BotRef } from './schema';

export interface BotLookup {
  dataDir: string;
  /** The home folder holding .orca\bots; without it, folders are not looked at. */
  homeDir?: string;
  cwd: string;
  files?: BotFiles;
}
export interface FoundBot {
  bot: BotRef;
  agent: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** validBotArg says whether --bot is a usable ID or name. */
export function validBotArg(value: string): boolean {
  const v = value.trim();
  return (
    v !== '' && Array.from(v).length <= MAX_NAME && !/[\p{Cc}"<>|]/u.test(v)
  );
}

async function fromFolder(o: BotLookup): Promise<FoundBot | null> {
  if (!o.homeDir) return null;
  const root = botsDir(o.homeDir);
  const rel = path.relative(root, path.resolve(o.cwd));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const folder = rel.split(path.sep)[0]!;
  const file = await (o.files ?? new BotFiles()).read(
    path.join(root, folder),
    BOT_FILE,
  );
  if (!file) return null;
  try {
    const raw = JSON.parse(file.text) as Record<string, unknown>;
    const id = typeof raw.id === 'string' ? raw.id.toLowerCase() : '';
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!BOT_ID.test(id) || !validBotArg(name || 'x')) return null;
    return {
      bot: { id, name: name || folder },
      agent:
        canonicalAgent(typeof raw.agent === 'string' ? raw.agent : '') ?? '',
    };
  } catch {
    return null;
  }
}

/** findBot never throws; an unknown bot is { id: '', name: '' }. */
export async function findBot(
  arg: string | undefined,
  o: BotLookup,
): Promise<FoundBot> {
  if (arg !== undefined) {
    const v = arg.trim();
    let cached: { id: string; name: string; agent: string }[] = [];
    try {
      cached = (await loadCache(o.dataDir)).bots;
    } catch {
      /* No cache: keep the value as given. */
    }
    const lower = v.toLowerCase();
    const hit = cached.find((b) =>
      UUID.test(lower) ? b.id === lower : b.name.toLowerCase() === lower,
    );
    if (hit && BOT_ID.test(hit.id))
      return {
        bot: { id: hit.id, name: hit.name.slice(0, MAX_NAME) },
        agent: canonicalAgent(hit.agent) ?? '',
      };
    return UUID.test(lower)
      ? { bot: { id: lower, name: '' }, agent: '' }
      : { bot: { id: '', name: v }, agent: '' };
  }
  return (await fromFolder(o)) ?? { bot: { id: '', name: '' }, agent: '' };
}

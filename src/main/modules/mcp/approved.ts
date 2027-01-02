// Reads the approved MCP list, agent-skills/mcp/servers.json. That file holds
// names and intended users only; any other field is dropped here, so even a
// wrongly added env, header or token value never leaves this function.

import { lstat, readFile } from 'node:fs/promises';
import type { McpApprovedServer } from '../../../shared/contracts';

export const APPROVED_MAX_BYTES = 256 * 1024;
/** The same characters tool names use, so `plugin:vercel:vercel` can be listed. */
const NAME = /^[A-Za-z0-9][\w.@:/-]{0,79}$/;

export interface ApprovedList {
  servers: McpApprovedServer[];
  /** A plain sentence when the list could not be read, or ''. */
  error: string;
}

const text = (v: unknown, max = 500): string =>
  typeof v === 'string' ? v.slice(0, max) : '';

/** Keeps name, type, scope, purpose and who should have it; nothing else. */
export function narrowApproved(value: unknown): McpApprovedServer[] {
  const servers = (value as { servers?: unknown } | null)?.servers;
  if (!Array.isArray(servers)) throw new Error('No servers list.');
  const seen = new Set<string>();
  const out: McpApprovedServer[] = [];
  for (const raw of servers) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Record<string, unknown>;
    const name = text(s.name, 80);
    if (!NAME.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      type: s.type === 'command' || s.type === 'url' ? s.type : null,
      scope: s.scope === 'user' ? 'user' : 'plugin',
      purpose: text(s.purpose),
      whoShouldHaveIt: Array.isArray(s.whoShouldHaveIt)
        ? s.whoShouldHaveIt.map((w) => text(w, 200)).filter(Boolean)
        : [],
    });
  }
  return out;
}

export async function readApproved(file: string | null): Promise<ApprovedList> {
  if (!file) return { servers: [], error: 'No approved MCP list is set up.' };
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > APPROVED_MAX_BYTES)
      return {
        servers: [],
        error: 'The approved MCP list is not a small file.',
      };
    const body = await readFile(file, 'utf8');
    return { servers: narrowApproved(JSON.parse(body)), error: '' };
  } catch (e) {
    return {
      servers: [],
      error:
        (e as NodeJS.ErrnoException)?.code === 'ENOENT'
          ? 'The approved MCP list was not found.'
          : 'The approved MCP list could not be read.',
    };
  }
}

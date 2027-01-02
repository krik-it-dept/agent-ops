// Where the approved MCP list lives: mcp/servers.json inside the same
// agent-skills folder the Rules & skills catalog reads (AGENT_OPS_SKILLS_DIR,
// or the agent-skills folder next to the Tasks folder). No machine path is
// built in; without an agent-skills folder there is no approved list.

import { join } from 'node:path';

export function approvedMcpFile(agentSkillsDir: string): string | null {
  return agentSkillsDir ? join(agentSkillsDir, 'mcp', 'servers.json') : null;
}

export function mcpCacheFile(dataDir: string): string {
  return join(dataDir, 'mcp', 'cache.json');
}

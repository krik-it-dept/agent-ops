import { describe, expect, it } from 'vitest';
import type { McpServer } from '../shared/contracts';
import { serverFlags, tokenNote } from './views/Mcp';

const server = (over: Partial<McpServer>): McpServer => ({
  id: 'a',
  name: 'db',
  plugin: '',
  fullName: 'db',
  scope: 'project',
  where: '~/sample-app',
  file: '~/sample-app/.mcp.json',
  project: '',
  transport: 'command',
  target: 'npx',
  usedBy: [],
  bots: [],
  approved: true,
  disabled: false,
  needsSignIn: false,
  secrets: ['env API_TOKEN'],
  inGitRepo: false,
  ...over,
});

describe('MCP token flags', () => {
  it('warns about a token only when git tracks the file', () => {
    const tracked = server({ inGitRepo: true });
    expect(serverFlags(tracked, false)).toEqual([
      { label: 'Token in git repo', tone: 'danger' },
    ]);
    expect(tokenNote(tracked)).toContain(
      'anyone who can read the repo can read it',
    );
  });

  it('shows a softer note for a local file kept out of git', () => {
    const local = server({});
    expect(serverFlags(local, false)).toEqual([
      { label: 'Token in file', tone: 'warn' },
    ]);
    const note = tokenNote(local);
    expect(note).toContain('Inline token in a local file, kept out of git');
    expect(note).toContain('env API_TOKEN');
    expect(note).not.toContain('read the repo');
  });
});

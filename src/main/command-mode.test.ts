import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { commandOf, couldNotStart, LABELS, runCommand } from './command-mode';
import { startFile } from './program';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function environment() {
  const root = mkdtempSync(join(tmpdir(), 'agent-ops-command-mode-test-'));
  roots.push(root);
  return {
    packaged: false,
    repoDir: root,
    outDir: join(root, 'out'),
    resourcesDir: join(root, 'resources'),
    env: { AGENT_OPS_DATA_DIR: root },
    cwd: root,
  };
}

describe('commandOf', () => {
  it('takes the first command flag and keeps everything after it', () => {
    expect(commandOf(['--', '--proof', '--ref', '--mistake'])).toEqual({
      flag: '--proof',
      label: 'proof',
      args: ['--ref', '--mistake'],
    });
    expect(commandOf(['--item', '7', '--proof', '--show'])?.args).toEqual([
      '--item',
      '7',
      '--show',
    ]);
    expect(commandOf(['--background'])).toBeNull();
    expect(commandOf(['toString'])).toBeNull();
  });
});

describe('runCommand', () => {
  it('saves a proof with a link in any place', async () => {
    const o = environment();
    const options = [
      ['--ref', 'https://example.com/a?b=c&d=e'],
      ['--item', '7'],
      ['--note', 'Lỗi: fixed'],
      ['--kind', 'live-url'],
    ];
    for (let turn = 0; turn < options.length; turn++) {
      const args = [...options.slice(turn), ...options.slice(0, turn)].flat();
      const outcome = await runCommand(commandOf(['--proof', ...args])!, o);
      expect(outcome).toMatchObject({ code: 0, stderr: '' });
      expect(outcome.stdout).toMatch(/^p-[0-9a-f-]{36}\n$/);
    }
    const shown = await runCommand(
      commandOf(['--proof', '--show', '--item', '7'])!,
      o,
    );
    expect(shown.stdout.match(/https:\/\/example\.com/g)).toHaveLength(4);
  });
  it('answers with a message when there is no data folder', async () => {
    const o = { ...environment(), env: { AGENT_OPS_DATA_DIR: 'relative' } };
    for (const flag of ['--proof', '--report', '--handoff', '--suggestions'])
      expect(await runCommand(commandOf([flag])!, o)).toEqual({
        code: 1,
        stdout: '',
        stderr: expect.stringContaining('data folder could not be found'),
      });
  });
});

describe('couldNotStart', () => {
  it('says so for every command, and never fails a hook', () => {
    expect(couldNotStart(commandOf(['--proof'])!)).toEqual({
      code: 1,
      stdout: '',
      stderr: 'Agent Ops proof: The proof command could not start safely.\n',
    });
    expect(couldNotStart(commandOf(['--hook'])!).code).toBe(0);
  });
});

it('command mode never loads Electron', () => {
  for (const file of ['cli.ts', 'command-mode.ts'])
    expect(readFileSync(join(import.meta.dirname, file), 'utf8')).not.toMatch(
      /from 'electron'/,
    );
});

it('the start file knows the same commands', () => {
  const source = readFileSync(
    join(import.meta.dirname, '../../build/launcher/agent-ops.cs'),
    'utf8',
  );
  const list = /Commands = \{([^}]+)\}/.exec(source)![1]!;
  expect([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(
    Object.keys(LABELS).sort(),
  );
});

it('others are given the start file, not the program behind it', () => {
  expect(startFile('C:\\Programs\\AgentOps\\agent-ops-app.exe')).toBe(
    'C:\\Programs\\AgentOps\\agent-ops.exe',
  );
  expect(startFile('C:\\dev\\electron.exe')).toBe('C:\\dev\\electron.exe');
});

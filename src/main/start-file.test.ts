// The start file (build/launcher/agent-ops.cs), built with the C# compiler of
// Windows. Node stands in for agent-ops-app.exe, with a small command script.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
let folder: string;

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'agent-ops-start-file-'));
  const builder = join(root, 'scripts', 'release', 'launcher.mjs');
  const { buildLauncher } = (await import(
    /* @vite-ignore */ `file://${builder.replaceAll('\\', '/')}`
  )) as { buildLauncher(root: string, folder: string): string };
  buildLauncher(root, folder);
  const app = join(folder, 'agent-ops-app.exe');
  try {
    linkSync(process.execPath, app);
  } catch {
    copyFileSync(process.execPath, app);
  }
  const main = join(folder, 'resources', 'app.asar', 'out', 'main');
  mkdirSync(main, { recursive: true });
  writeFileSync(
    join(main, 'cli.cjs'),
    `const fs = require('fs');
const args = process.argv.slice(2);
fs.writeSync(1, JSON.stringify(args));
if (args.includes('dies')) process.exit(7);
fs.writeFileSync('\\\\\\\\.\\\\pipe\\\\' + process.env.AGENT_OPS_DONE_PIPE, Buffer.from([3]));
setTimeout(() => {}, 12000); // Windows is slow to end the process
`,
  );
}, 60_000);
afterAll(
  () =>
    rmSync(folder, {
      recursive: true,
      force: true,
      maxRetries: 80,
      retryDelay: 200,
    }),
  30_000,
);

const run = (...args: string[]) => {
  const started = Date.now();
  const result = spawnSync(join(folder, 'agent-ops.exe'), args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  });
  return { ...result, ms: Date.now() - started };
};

describe('start file', () => {
  it('passes every argument on unchanged and returns the exit code', () => {
    const args = [
      '--proof',
      '--ref',
      'https://example.com/a?b=c&d=e',
      '--note',
      'Lỗi: "đã sửa" 100% & xong',
      '',
      'C:\\folder with space\\',
      'dies',
    ];
    const result = run(...args);
    expect(JSON.parse(result.stdout)).toEqual(args);
    expect(result.status).toBe(7);
  });

  it('answers when the command is done, not when Windows has ended it', () => {
    const result = run('--mistake', '--causes');
    expect(result.stdout).toBe('["--mistake","--causes"]');
    expect(result.status).toBe(3);
    expect(result.ms).toBeLessThan(9000);
  });

  it('never runs a command that comes with a link', () => {
    for (const first of ['agent-ops://open', '--activate']) {
      const result = run(first, '--mistake', '--causes');
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain('--causes'); // the script prints its arguments
    }
  });
});

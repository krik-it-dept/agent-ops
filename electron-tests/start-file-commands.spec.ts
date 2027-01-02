import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const executable = createRequire(resolve('package.json'))('electron') as string;

// The start file agent-ops.exe runs commands this way: the built command part
// in the program file as plain Node. The packaged smoke test covers the start
// file itself.
test('commands run without the browser part, a usable Temp folder or a fixed option order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-ops-start-file-e2e-'));
  const data = join(root, 'data');
  const temp = join(root, 'temp');
  await mkdir(data);
  await mkdir(temp);
  const run = (temporary: string, ...args: string[]) =>
    spawnSync(executable, [resolve('out/main/cli.cjs'), ...args], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        AGENT_OPS_DATA_DIR: data,
        TEMP: temporary,
        TMP: temporary,
      },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
    });
  try {
    const link = ['--ref', 'https://example.com/a?b=c&d=e'];
    const rest = ['--item', '7', '--kind', 'live-url', '--note', 'Lỗi: fixed'];
    for (const folder of [temp, join(root, 'missing-temp')]) {
      const saved = run(folder, '--proof', ...link, ...rest);
      expect(saved.stderr).toBe('');
      expect(saved.stdout).toMatch(/^p-[0-9a-f-]{36}\n$/);
      expect(saved.status).toBe(0);
    }
    const shown = run(temp, '--proof', '--show', '--item', '7');
    expect(
      shown.stdout.match(/https:\/\/example\.com\/a\?b=c&d=e \(Lỗi: fixed\)/g),
    ).toHaveLength(2);
    expect(await readdir(temp)).toEqual([]);
    const none = run(temp, '--unknown');
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('nothing was saved');
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

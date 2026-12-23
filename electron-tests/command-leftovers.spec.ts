import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const executable = createRequire(resolve('package.json'))('electron') as string;

function hook(env: Record<string, string | undefined>, session: string) {
  return new Promise<{ code: number | null; stderr: string }>(
    (done, reject) => {
      const child = spawn(executable, [resolve('.'), '--hook'], {
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
      child.stdin.end(
        JSON.stringify({
          hook_event_name: 'SessionStart',
          session_id: session,
          cwd: resolve('.'),
        }),
      );
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('The hook command did not exit.'));
      }, 60_000);
      child.once('error', reject);
      child.once('close', (code) => {
        clearTimeout(timer);
        done({ code, stderr });
      });
    },
  );
}

test('command mode leaves no new folders in the temporary folder', async () => {
  test.setTimeout(300_000);
  const root = await mkdtemp(join(tmpdir(), 'agent-ops-leftover-e2e-'));
  const temp = join(root, 'temp');
  const data = join(root, 'data');
  await mkdir(temp);
  await mkdir(data);
  await writeFile(
    join(data, 'config.json'),
    JSON.stringify({ version: 1, setupComplete: true, projects: [] }),
  );
  const env: Record<string, string | undefined> = {
    ...process.env,
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    AGENT_OPS_DATA_DIR: data,
    AGENT_OPS_UI_FIXTURES: '0',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await hook(env, `seq-${i}`));
    const parallel = 4;
    for (let round = 0; round < 2; round++)
      results.push(
        ...(await Promise.all(
          Array.from({ length: parallel }, (_, i) =>
            hook(env, `par-${round}-${i}`),
          ),
        )),
      );
    for (const result of results) expect(result.code).toBe(0);
    // Everything lives under one parent folder, bounded by the parallelism.
    // Without the fix every call leaves its own agent-ops-report-* folder.
    expect(await readdir(temp)).toEqual(['agent-ops-command']);
    const slots = (await readdir(join(temp, 'agent-ops-command'))).filter(
      (name) => !name.endsWith('.lock'),
    );
    expect(slots.length).toBeLessThanOrEqual(parallel);
    // Another batch adds nothing new.
    const before = await readdir(join(temp, 'agent-ops-command'));
    await Promise.all(
      Array.from({ length: parallel }, (_, i) => hook(env, `again-${i}`)),
    );
    expect(await readdir(join(temp, 'agent-ops-command'))).toEqual(before);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

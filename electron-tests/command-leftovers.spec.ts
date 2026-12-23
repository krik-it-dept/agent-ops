import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const executable = createRequire(resolve('package.json'))('electron') as string;

function hook(
  env: Record<string, string | undefined>,
  session: string,
  flag = '--hook',
) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (done, reject) => {
      const child = spawn(executable, [resolve('.'), flag], {
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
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
        done({ code, stdout, stderr });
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
    // Same exit code, output and (empty) error output for every call.
    for (const result of results) {
      expect(result.code).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.stdout).toBe(results[0]?.stdout);
    }
    // One parent folder, bounded by the parallelism. Without the fix every
    // call leaves its own agent-ops-report-* folder.
    expect(await readdir(temp)).toEqual(['agent-ops-command']);
    const slots = (await readdir(join(temp, 'agent-ops-command'))).filter(
      (name) => /^slot-\d+$/.test(name),
    );
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.length).toBeLessThanOrEqual(parallel);
    // Another parallel batch reuses the slots; it cannot need more than before.
    await Promise.all(
      Array.from({ length: parallel }, (_, i) => hook(env, `again-${i}`)),
    );
    expect(await readdir(temp)).toEqual(['agent-ops-command']);
    const after = (await readdir(join(temp, 'agent-ops-command'))).filter(
      (name) => /^slot-\d+$/.test(name),
    );
    expect(after.length).toBeLessThanOrEqual(parallel);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('an unusable temporary folder never opens a dialog or hangs a hook or handoff', async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), 'agent-ops-leftover-e2e-'));
  const data = join(root, 'data');
  await mkdir(data);
  const env: Record<string, string | undefined> = {
    ...process.env,
    TEMP: join(root, 'missing-temp'),
    TMP: join(root, 'missing-temp'),
    TMPDIR: join(root, 'missing-temp'),
    AGENT_OPS_DATA_DIR: data,
    AGENT_OPS_UI_FIXTURES: '0',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const hooked = await hook(env, 'no-temp');
    expect(hooked.code).toBe(0); // A hook always exits 0.
    expect(hooked.stdout.trim()).toBe('');
    expect(hooked.stderr).toBe(
      'Agent Ops hook: The hook command could not start safely.\n',
    );
    const handoff = await hook(env, 'no-temp', '--handoff');
    expect(handoff.code).toBe(1);
    expect(handoff.stderr).toBe(
      'Agent Ops handoff: The handoff command could not start safely.\n',
    );
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

import { _electron as electron, expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchFixture, navigate } from './helpers';

const executable = createRequire(resolve('package.json'))('electron') as string;
const shots = process.env.AGENT_OPS_SCREENSHOTS;
const shot = (name: string) =>
  shots ? join(shots, name) : test.info().outputPath(name);

/** Runs the built app in a log command mode with piped output, as an agent does. */
function command(
  env: Record<string, string | undefined>,
  cwd: string,
  args: string[],
) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (done, reject) => {
      const child = spawn(executable, [resolve('.'), ...args], {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('The command did not exit.'));
      }, 30_000);
      child.once('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        done({ code, stdout, stderr });
      });
    },
  );
}

test('Mistakes tab: groups by cause, recurring badges, proofs, logging and triage', async () => {
  const fixture = await launchFixture('demo', 'light');
  const { page } = fixture;
  try {
    await page.getByRole('button', { name: 'Dismiss update' }).click();
    await page.getByRole('link', { name: 'Mistakes', exact: true }).click();
    await expect(page.locator('.mistake-card')).toHaveCount(5);
    const summary = page.locator('.mistake-summary');
    await expect(
      summary.locator('tr[data-cause="skipped-verification"]'),
    ).toContainText('Recurring');
    await expect(
      page.locator('[data-group="skipped-verification"] .mistake-card'),
    ).toHaveCount(3);
    await expect(page.locator('.proof-table tbody tr')).toHaveCount(2);
    await page.screenshot({ path: shot('mistakes-tab.png'), fullPage: true });
    await page.getByRole('button', { name: 'Log a mistake' }).click();
    const form = page.getByRole('form', { name: 'Log a mistake' });
    await form
      .getByLabel('What went wrong')
      .fill('Sent the draft to the wrong channel.');
    await form.getByRole('combobox').first().selectOption('tool-misuse');
    await form.getByPlaceholder('42').fill('22');
    await page.screenshot({
      path: shot('mistakes-log-form.png'),
      fullPage: true,
    });
    await form.getByRole('button', { name: 'Log mistake' }).click();
    await expect(
      page.locator('[data-group="tool-misuse"] .mistake-card'),
    ).toContainText('Sent the draft to the wrong channel.');
    const card = page.locator('.mistake-card', { hasText: 'Sent the draft' });
    await card.getByRole('button', { name: 'Triage' }).click();
    await card.getByLabel('Note').fill('Checked with the owner.');
    await page.screenshot({
      path: shot('mistakes-triage.png'),
      fullPage: true,
    });
    await card.getByRole('button', { name: 'Save triage' }).click();
    await expect(card).toContainText('Checked with the owner.');
    expect(fixture.errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test('Mistakes tab in dark mode', async () => {
  const fixture = await launchFixture('error', 'dark');
  try {
    await navigate(fixture.page, '/mistakes');
    await expect(fixture.page.locator('.mistake-card')).toHaveCount(5);
    await fixture.page.screenshot({
      path: shot('mistakes-tab-dark.png'),
      fullPage: true,
    });
  } finally {
    await fixture.close();
  }
});

test('--mistake from a bot folder prints an ID, the window shows it within 2 s, three of a cause get Recurring', async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), 'agent-ops-mistake-e2e-'));
  const data = join(root, 'data');
  const agentData = join(root, 'agent-skills');
  const home = join(root, 'home');
  const botDir = join(home, '.orca', 'bots', 'sample-folder');
  await mkdir(data, { recursive: true });
  await mkdir(agentData, { recursive: true });
  await mkdir(botDir, { recursive: true });
  await writeFile(
    join(botDir, 'bot.json'),
    JSON.stringify({
      id: '0a0a0a0a-0000-4000-8000-000000000009',
      name: 'Sample Logger',
      agent: 'claude',
    }),
  );
  await writeFile(
    join(data, 'config.json'),
    JSON.stringify({
      version: 1,
      setupComplete: true,
      projects: [],
      agentDataDir: agentData,
    }),
  );
  const env: Record<string, string | undefined> = {
    ...process.env,
    AGENT_OPS_DATA_DIR: data,
    AGENT_OPS_ORCA_HOME: home,
    AGENT_OPS_UI_FIXTURES: '0',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  delete env.FORCE_COLOR;
  delete env.NO_COLOR;
  const log = (what: string, item: string) =>
    command(env, botDir, [
      '--mistake',
      '--severity',
      'medium',
      '--cause',
      'skipped-verification',
      '--what',
      what,
      '--why',
      'Did not run the check',
      '--rule',
      'Run the check before saying done',
      '--item',
      item,
    ]);
  const app = await electron.launch({
    args: [resolve('.')],
    env: Object.fromEntries(
      Object.entries(env).filter(
        (e): e is [string, string] => e[1] !== undefined,
      ),
    ),
  });
  try {
    const page = await app.firstWindow();
    await page.locator('.app').waitFor();
    await navigate(page, '/mistakes');
    await expect(page.getByText('No mistakes logged')).toBeVisible();
    const first = await log('First sample mistake', '1');
    expect(first.stderr).toBe('');
    expect(first.code).toBe(0);
    const id = first.stdout.trim();
    expect(id).toMatch(/^m-[0-9a-f-]{36}$/);
    await expect(page.locator(`[data-mistake="${id}"]`)).toContainText(
      'Sample Logger',
      { timeout: 2_000 },
    );
    expect((await log('Second sample mistake', '2')).code).toBe(0);
    expect((await log('Third sample mistake', '3')).code).toBe(0);
    await expect(page.locator('.mistake-card .mistake-recurring')).toHaveCount(
      3,
    );
    const secret = await log('key sk-ant-api03-abcdefghijklmnopqrstuv', '4');
    expect(secret.code).toBe(1);
    expect(secret.stderr).toContain('password, key or token');
    const proof = await command(env, botDir, [
      '--proof',
      '--item',
      '1',
      '--kind',
      'test',
      '--ref',
      join(root, 'test-output.txt'),
    ]);
    expect(proof.stderr).toBe('');
    expect(proof.stdout.trim()).toMatch(/^p-[0-9a-f-]{36}$/);
    await expect(page.locator('.proof-table tbody tr')).toHaveCount(1);
    expect((await readdir(agentData)).sort()).toEqual(['logs']);
    expect((await readdir(join(agentData, 'logs'))).sort()).toEqual([
      'mistakes',
      'proofs',
    ]);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

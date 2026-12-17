import { _electron as electron, expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchFixture, navigate } from './helpers';

const executable = createRequire(resolve('package.json'))('electron') as string;
const shots = process.env.AGENT_OPS_SCREENSHOTS;
const shot = (name: string) =>
  shots ? join(shots, name) : test.info().outputPath(name);

/** Runs the built app in a command mode with piped output, as the Monday automation does. */
function command(env: Record<string, string | undefined>, args: string[]) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (done, reject) => {
      const child = spawn(executable, [resolve('.'), ...args], {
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

for (const theme of ['light', 'dark'] as const)
  test(`Suggestions tab: repeated work, Make a skill, copy message and Dismiss (${theme})`, async () => {
    const fixture = await launchFixture('demo', theme);
    const { page, app } = fixture;
    try {
      await page.getByRole('button', { name: 'Dismiss update' }).click();
      await page
        .getByRole('link', { name: 'Suggestions', exact: true })
        .click();
      await expect(
        page.getByRole('link', { name: 'Suggestions', exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      const cards = page.locator('.suggestion-card');
      await expect(cards).toHaveCount(2);
      const sales = page.locator('[data-suggestion="weekly sales report"]');
      await expect(sales).toContainText(
        'Make a skill for: weekly sales report (seen 4 times: #120, #115, #108, #101)',
      );
      await expect(sales.locator('.suggestion-sources li')).toHaveCount(4);
      await expect(
        sales.locator('[data-variant="weekly sales report store"]'),
      ).toContainText('Weekly sales report for store');
      await expect(
        page.locator('[data-suggestion="build installer smoke test"]'),
      ).toContainText('Draft written');
      await expect(page.locator('.suggestion-stats .summary-stat')).toHaveCount(
        4,
      );
      await sales
        .getByRole('button', { name: 'Show done-means and proofs' })
        .click();
      await expect(sales.locator('.suggestion-details')).toContainText(
        'C:\\proofs\\sales-report.png',
      );
      await page.screenshot({
        path: shot(`suggestions-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      await sales.screenshot({
        path: shot(`suggestion-card-${theme}.png`),
        animations: 'disabled',
      });
      // A name that is a path is refused in the window too.
      const name = sales.getByLabel('Skill name');
      await name.fill('../evil');
      await expect(
        sales.getByRole('button', { name: 'Make a skill' }),
      ).toBeDisabled();
      await name.fill('weekly-sales-report');
      await sales.getByRole('button', { name: 'Make a skill' }).click();
      const made = page.getByRole('status', { name: 'Skill draft' });
      await expect(made).toContainText('Draft written: weekly-sales-report');
      await expect(made.getByLabel('Message for bot')).toHaveValue(
        /agent-skills\/skills\/weekly-sales-report\/SKILL\.md/,
      );
      await made.getByRole('button', { name: 'Copy message for bot' }).click();
      await expect(made).toContainText('Copied.');
      expect(
        await app.evaluate(({ clipboard }) => clipboard.readText()),
      ).toContain('Make a skill for: weekly sales report');
      await expect(sales).toContainText('Draft written');
      await page.screenshot({
        path: shot(`suggestions-made-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      // Making it again never overwrites the draft.
      await sales.getByRole('button', { name: 'Make a skill' }).click();
      await expect(made).toContainText(
        'A draft named weekly-sales-report already exists. Nothing was written.',
      );
      await made.getByRole('button', { name: 'Close' }).click();
      await sales.getByRole('button', { name: 'Dismiss' }).click();
      await expect(cards).toHaveCount(1);
      const dismissed = page.locator('.suggestion-dismissed');
      await dismissed.locator('summary').click();
      await expect(
        dismissed.locator('[data-dismissed="weekly sales report"]'),
      ).toContainText('Hidden until');
      await dismissed
        .locator('[data-dismissed="weekly sales report"]')
        .getByRole('button', { name: 'Show again' })
        .click();
      await expect(cards).toHaveCount(2);
      expect(fixture.errors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

test('Suggestions tab with nothing to suggest', async () => {
  const fixture = await launchFixture('empty', 'light');
  try {
    await navigate(fixture.page, '/suggestions');
    await expect(fixture.page.getByText('No suggestions')).toBeVisible();
    await fixture.page.screenshot({
      path: shot('suggestions-empty.png'),
      fullPage: true,
    });
  } finally {
    await fixture.close();
  }
});

test('the real app suggests from the Orca cache, writes the draft only in the data folder, and --suggestions lists it', async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), 'agent-ops-suggestions-e2e-'));
  const data = join(root, 'data');
  await mkdir(join(data, 'orca'), { recursive: true });
  await writeFile(
    join(data, 'config.json'),
    JSON.stringify({ version: 1, setupComplete: true, projects: [] }),
  );
  const now = Date.now();
  const item = (n: number, title: string) => ({
    uid: `0a0a0a0a-0000-4000-8000-00000000000${n}`,
    number: 100 + n,
    title,
    status: 'done',
    doneMeans: 'Report sent to the team',
    question: null,
    wait: null,
    links: [],
    lastEventId: null,
    createdAt: now - (n + 1) * 86_400_000,
    updatedAt: now - n * 86_400_000,
    closedAt: now - n * 86_400_000,
  });
  const bot = '0a0a0a0a-0000-4000-8000-0000000000b1';
  await writeFile(
    join(data, 'orca', 'cache.json'),
    JSON.stringify({
      v: 1,
      checkedAt: new Date(now).toISOString(),
      bots: [
        { id: bot, name: 'Sample Reporter', agent: 'claude', paused: false },
      ],
      items: {
        [bot]: [
          item(1, 'Báo cáo kiểm thử tuần'),
          item(2, 'Bao cao kiem thu tuan 50'),
          item(3, 'Làm báo cáo kiểm thử tuần cho nhóm'),
          item(4, 'Fix the login page'),
        ],
      },
      chats: {},
      history: {},
    }),
  );
  const env: Record<string, string | undefined> = {
    ...process.env,
    AGENT_OPS_DATA_DIR: data,
    AGENT_OPS_UI_FIXTURES: '0',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  delete env.AGENT_OPS_ORCA_HOME;
  delete env.FORCE_COLOR;
  delete env.NO_COLOR;
  const before = await command(env, ['--suggestions']);
  expect(before.code).toBe(0);
  expect(before.stdout).toContain(
    'Make a skill for: Báo cáo kiểm thử tuần (seen 3 times: #101, #102, #103)',
  );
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
    await navigate(page, '/suggestions');
    const card = page.locator('[data-suggestion="bao cao kiem thu tuan"]');
    await expect(card).toContainText('seen 3 times: #101, #102, #103');
    await expect(page.locator('.suggestion-card')).toHaveCount(1);
    await card.getByRole('button', { name: 'Make a skill' }).click();
    const made = page.getByRole('status', { name: 'Skill draft' });
    await expect(made).toContainText('Draft written: bao-cao-kiem-thu-tuan');
    const file = join(
      data,
      'drafts',
      'skills',
      'bao-cao-kiem-thu-tuan',
      'SKILL.md',
    );
    const text = await readFile(file, 'utf8');
    expect(text).toContain('# Báo cáo kiểm thử tuần');
    expect(text).toContain('- #103: Làm báo cáo kiểm thử tuần cho nhóm');
    expect(text).toContain('- #101: Report sent to the team');
    expect(await readdir(root)).toEqual(['data']);
    await card.getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.locator('.suggestion-card')).toHaveCount(0);
    const stored = JSON.parse(
      await readFile(join(data, 'suggestions', 'dismissed.json'), 'utf8'),
    ) as { topics: { key: string }[] };
    expect(stored.topics.map((t) => t.key)).toEqual(['bao cao kiem thu tuan']);
  } finally {
    await app.close();
  }
  try {
    const json = await command(env, ['--suggestions', '--format', 'json']);
    expect(json.code).toBe(0);
    const listed = JSON.parse(json.stdout) as {
      suggestions: unknown[];
      dismissed: { key: string }[];
    };
    expect(listed.suggestions).toEqual([]);
    expect(listed.dismissed.map((d) => d.key)).toEqual([
      'bao cao kiem thu tuan',
    ]);
    const bad = await command(env, ['--suggestions', '--format', 'xml']);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('--format must be text or json');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

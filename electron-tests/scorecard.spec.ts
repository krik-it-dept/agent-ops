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

for (const theme of ['light', 'dark'] as const)
  test(`Scorecard tab: bots this week vs last, readiness, causes and approve a fix (${theme})`, async () => {
    const fixture = await launchFixture('demo', theme);
    const { page } = fixture;
    try {
      await page.getByRole('button', { name: 'Dismiss update' }).click();
      await page.getByRole('link', { name: 'Scorecard', exact: true }).click();
      await expect(
        page.getByRole('link', { name: 'Scorecard', exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      const rows = page.locator('.scorecard-table tbody tr');
      await expect(rows).toHaveCount(3);
      const director = rows.filter({ hasText: 'Sample Director' });
      await expect(director.locator('.readiness-badge')).toHaveText(
        'Ready for more',
      );
      const developer = rows.filter({ hasText: 'Sample Developer' });
      await expect(developer.locator('.readiness-badge')).toHaveText(
        'Stabilize first',
      );
      await expect(developer.locator('.readiness-reason')).toContainText(
        'needs at least 5 a week',
      );
      // "Mistakes logged" sits next to every rate.
      await expect(
        developer.locator('[data-metric="Right first time"]'),
      ).toContainText('50%');
      await expect(
        developer.locator('[data-metric="Right first time"]'),
      ).toContainText('3 mistakes logged');
      await expect(developer.locator('[data-metric="Proof"]')).toContainText(
        'no proof: #22, #24',
      );
      await expect(
        rows
          .filter({ hasText: 'Sample Coach' })
          .locator('[data-metric="Right first time"]'),
      ).toContainText('0 mistakes logged');
      await expect(page.locator('.scorecard-stats .summary-stat')).toHaveCount(
        4,
      );
      await expect(page.locator('.scorecard-fixes tbody tr')).toHaveCount(1);
      await page.screenshot({
        path: shot(`scorecard-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      await page.locator('.scorecard-causes').scrollIntoViewIfNeeded();
      await page.screenshot({
        path: shot(`scorecard-causes-${theme}.png`),
        animations: 'disabled',
      });
      const example = page.locator('[data-mistake$="000000000002"]');
      await example.getByRole('button', { name: 'Approve a fix' }).click();
      const dialog = page.getByRole('form', { name: 'Approve a fix' });
      await expect(dialog.getByLabel('Rule or skill')).toHaveValue(
        'rules/verify-before-done.md',
      );
      await expect(dialog.getByLabel('Rule the bot should follow')).toHaveValue(
        'Run the tests before saying done.',
      );
      await page.screenshot({
        path: shot(`scorecard-approve-${theme}.png`),
        animations: 'disabled',
      });
      await dialog.getByRole('button', { name: 'Approve fix' }).click();
      await expect(page.locator('.result-banner')).toContainText(
        'Fix approved',
      );
      await expect(page.locator('.scorecard-fixes tbody tr')).toHaveCount(2);
      await expect(example.locator('.fix-state')).toHaveText('Fix approved');
      const waiting = page
        .locator('.scorecard-fixes tbody tr')
        .filter({ hasText: 'verify-before-done' });
      await expect(waiting).toContainText('Waiting for the bot');
      await waiting
        .getByRole('button', { name: 'Copy message for bot' })
        .click();
      await expect(page.locator('.result-banner')).toContainText(
        'Agent Ops sends nothing',
      );
      await expect(
        page
          .locator('.scorecard-fixes tbody tr')
          .filter({ hasText: 'confirm-scope' }),
      ).toContainText('Applied');
      await page.getByLabel('Week').selectOption('2026-W50');
      await expect(page).toHaveURL(/#\/scorecard\/2026-W50/);
      await expect(page.locator('.scorecard-view')).toContainText('2026-W50');
      expect(fixture.errors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

test('Settings: the owner changes the readiness thresholds', async () => {
  const fixture = await launchFixture('demo', 'light');
  const { page } = fixture;
  try {
    await navigate(page, '/settings/general');
    const card = page.locator('.readiness-settings');
    await expect(card.getByRole('heading')).toHaveText('Scorecard readiness');
    await card.getByLabel('Done tasks in each week').fill('3');
    await card.getByLabel('Done tasks with proof').fill('101');
    await expect(card.getByRole('alert')).toContainText('0 to 100');
    await expect(
      card.getByRole('button', { name: 'Save thresholds' }),
    ).toBeDisabled();
    await card.getByLabel('Done tasks with proof').fill('75');
    await card.getByRole('button', { name: 'Save thresholds' }).click();
    await expect(
      card.getByRole('button', { name: 'Use defaults' }),
    ).toBeEnabled();
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: shot('scorecard-settings-light.png'),
      animations: 'disabled',
    });
    // The saved settings come back with the new thresholds.
    await expect(
      page.getByRole('status').filter({ hasText: 'Saved' }),
    ).toBeVisible();
    await expect(card.getByLabel('Done tasks in each week')).toHaveValue('3');
    await expect(card.getByLabel('Done tasks with proof')).toHaveValue('75');
    await expect(
      card.getByRole('button', { name: 'Save thresholds' }),
    ).toBeDisabled();
    await card.getByRole('button', { name: 'Use defaults' }).click();
    await expect(card.getByLabel('Done tasks in each week')).toHaveValue('5');
    expect(fixture.errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});

/** Runs the built app in command mode with piped output, as an automation does. */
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

test('--scorecard prints a finished week from a synthetic cache and freezes it after the grace period; the app approves a fix into drafts', async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), 'agent-ops-scorecard-e2e-'));
  const data = join(root, 'data');
  const agentData = join(root, 'agent-skills');
  await mkdir(join(data, 'orca'), { recursive: true });
  await mkdir(agentData, { recursive: true });
  await writeFile(
    join(data, 'config.json'),
    JSON.stringify({
      version: 1,
      setupComplete: true,
      projects: [],
      agentDataDir: agentData,
    }),
  );
  // The week before last (Monday start, local time): its 7-day grace period is over.
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7) - 14);
  const thursday = new Date(
    monday.getFullYear(),
    monday.getMonth(),
    monday.getDate() + 3,
  );
  const firstThursday = new Date(thursday.getFullYear(), 0, 4);
  firstThursday.setDate(
    firstThursday.getDate() - ((firstThursday.getDay() + 6) % 7) + 3,
  );
  const weekId = `${thursday.getFullYear()}-W${String(Math.round((thursday.getTime() - firstThursday.getTime()) / 604_800_000) + 1).padStart(2, '0')}`;
  const day = (n: number, h = 10) =>
    new Date(
      monday.getFullYear(),
      monday.getMonth(),
      monday.getDate() + n,
      h,
    ).getTime();
  const bot = '0a0a0a0a-0000-4000-8000-00000000000a';
  const item = (n: number, closedAt: number) => ({
    uid: `0b0b0b0b-0000-4000-8000-${String(n).padStart(12, '0')}`,
    number: n,
    title: `Sample task ${n}`,
    status: 'done',
    doneMeans: '',
    question: null,
    wait: null,
    links: [],
    lastEventId: `e${n}`,
    createdAt: day(0, 8),
    updatedAt: closedAt,
    closedAt,
  });
  const items = [item(101, day(1)), item(102, day(2)), item(103, day(4))];
  await writeFile(
    join(data, 'orca', 'cache.json'),
    JSON.stringify({
      v: 1,
      checkedAt: now.toISOString(),
      bots: [
        { id: bot, name: 'Sample Runner', agent: 'claude', paused: false },
      ],
      items: { [bot]: items },
      chats: {},
      history: Object.fromEntries(
        items.map((i) => [
          i.uid,
          {
            lastEventId: i.lastEventId,
            events: [
              {
                id: i.lastEventId,
                kind: 'status',
                at: i.closedAt,
                data: { from: 'in_progress', to: 'done' },
              },
            ],
          },
        ]),
      ),
    }),
  );
  const env: Record<string, string | undefined> = {
    ...process.env,
    AGENT_OPS_DATA_DIR: data,
    AGENT_OPS_UI_FIXTURES: '0',
  };
  // No Orca home: the app must not call the real Orca and replace the cache.
  delete env.AGENT_OPS_ORCA_HOME;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  delete env.FORCE_COLOR;
  delete env.NO_COLOR;
  try {
    const mistake = await command(env, [
      '--mistake',
      '--severity',
      'medium',
      '--cause',
      'skipped-verification',
      '--what',
      'Closed a sample task before the check ran',
      '--why',
      'Skipped the check',
      '--rule',
      'Run the check before closing',
      '--bot',
      'Sample Runner',
      '--item',
      '102',
    ]);
    expect(mistake.stderr).toBe('');
    const mistakeId = mistake.stdout.trim();
    expect(mistakeId).toMatch(/^m-[0-9a-f-]{36}$/);
    const proof = await command(env, [
      '--proof',
      '--item',
      '101',
      '--kind',
      'test',
      '--ref',
      join(root, 'out.txt'),
      '--bot',
      'Sample Runner',
    ]);
    expect(proof.code).toBe(0);
    const json = await command(env, [
      '--scorecard',
      '--week',
      weekId,
      '--format',
      'json',
    ]);
    expect(json.stderr).toBe('');
    expect(json.code).toBe(0);
    const card = JSON.parse(json.stdout) as {
      week: { id: string; frozen: boolean };
      rows: {
        bot: { name: string };
        week: {
          done: number;
          doneItems: number[];
          rightFirstTime: number;
          proofRate: number;
          mistakesLogged: number;
        };
      }[];
    };
    expect(card.week.frozen).toBe(true);
    expect(card.rows).toHaveLength(1);
    expect(card.rows[0]!.week).toMatchObject({
      done: 3,
      doneItems: [101, 102, 103],
      rightFirstTime: 66.7,
      proofRate: 33.3,
    });
    expect(card.week.id).toBe(weekId);
    // The mistake was logged this week, after that week was over, and still counts.
    expect(await readdir(join(agentData, 'logs', 'scorecards'))).toContain(
      `${card.week.id}.json`,
    );
    const text = await command(env, ['--scorecard', '--week', weekId]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain(`Agent Ops scorecard ${card.week.id}`);
    expect(text.stdout).toContain('Sample Runner: Stabilize first.');
    expect(text.stdout).toContain('Frozen snapshot.');
    const bad = await command(env, ['--scorecard', '--week', 'soon']);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('Agent Ops scorecard:');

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
      await navigate(page, `/scorecard/${weekId}`);
      const row = page.locator('.scorecard-table tbody tr', {
        hasText: 'Sample Runner',
      });
      await expect(row.locator('[data-metric="Done"]')).toContainText('3');
      // The mistake was logged this week, so its cause shows on this week.
      await navigate(page, '/scorecard');
      const example = page.locator(`[data-mistake="${mistakeId}"]`);
      await example.getByRole('button', { name: 'Approve a fix' }).click();
      const form = page.getByRole('form', { name: 'Approve a fix' });
      await expect(form.getByLabel('Rule or skill')).toHaveValue(
        'rules/skipped-verification.md',
      );
      await form.getByLabel('Rule or skill').fill('rules/check-first.md');
      await form.getByRole('button', { name: 'Approve fix' }).click();
      await expect(page.locator('.scorecard-fixes tbody tr')).toHaveCount(1);
      await expect(page.locator('.scorecard-fixes')).toContainText(
        'Waiting for the bot',
      );
    } finally {
      await app.close();
    }
    const drafts = await readdir(join(agentData, 'drafts'));
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatch(/^fix-\d{4}-\d{2}-\d{2}-rule-check-first-/);
    expect(
      await readFile(join(agentData, 'drafts', drafts[0]!), 'utf8'),
    ).toContain('Run the check before closing');
    const logs = await readdir(join(agentData, 'logs', 'mistakes'));
    const log = await readFile(
      join(agentData, 'logs', 'mistakes', logs[0]!),
      'utf8',
    );
    expect(log).toContain('"kind":"fix-approved"');
    expect(log).toContain('"ruleRef":"rules/check-first.md"');
    // Nothing but the data folders was written.
    expect((await readdir(root)).sort()).toEqual(['agent-skills', 'data']);
  } finally {
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
});

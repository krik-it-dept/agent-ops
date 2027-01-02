import { expect, test, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { launchFixture, navigate } from './helpers';

const shots = process.env.AGENT_OPS_SCREENSHOTS;
const shot = (name: string) =>
  shots ? join(shots, name) : test.info().outputPath(name);

/** The card stays inside a narrow window; long lines wrap or scroll in it. */
async function fitsNarrow(page: Page, card: Locator, file: string) {
  const size = page.viewportSize() ?? { width: 1120, height: 760 };
  await page.setViewportSize({ width: 320, height: 700 });
  await card.scrollIntoViewIfNeeded();
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(
    await card.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(0);
  await page.screenshot({ path: shot(file), animations: 'disabled' });
  await page.setViewportSize(size);
}

for (const theme of ['light', 'dark'] as const)
  test(`Settings > Backup: last run, skipped files and Back up now (${theme})`, async () => {
    const fixture = await launchFixture('demo', theme);
    const { page } = fixture;
    try {
      await page.getByRole('button', { name: 'Dismiss update' }).click();
      await navigate(page, '/settings/backup');
      await expect(
        page.getByRole('link', { name: 'Backup', exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      await expect(
        page.getByRole('heading', { name: 'Backup', exact: true }),
      ).toBeVisible();
      // How to commit: here. The calm reminder: on Today, nowhere else.
      const commit = page.locator('.backup-commit');
      await expect(commit.locator('.backup-commands')).toContainText(
        "'rules/sample-rule.md'",
      );
      await expect(commit.locator('.backup-commands')).not.toContainText(
        'settings.json',
      );
      await expect(commit.getByRole('listitem')).toHaveText([
        /rules\/api-notes\.md\s*Possible secret/,
        /settings\.json\s*Excluded name/,
      ]);
      await commit.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: shot(`settings-backup-commit-${theme}.png`),
        animations: 'disabled',
      });
      await fitsNarrow(
        page,
        commit,
        `settings-backup-commit-narrow-${theme}.png`,
      );
      const reminder = page.locator('.backup-reminder');
      await expect(reminder).toHaveCount(0);
      await navigate(page, '/bots');
      await expect(reminder).toHaveCount(0);
      await navigate(page, '/');
      await expect(reminder).toContainText('3 changes waiting');
      await expect(reminder).not.toContainText(/git/i);
      await page.screenshot({
        path: shot(`today-commit-reminder-${theme}.png`),
        animations: 'disabled',
      });
      await reminder.getByRole('link', { name: 'See how' }).click();
      const last = page.locator('.backup-last');
      await expect(last.locator('.summary-stat')).toHaveCount(4);
      await expect(last.locator('.summary-stat').first()).toContainText(
        'Copied4',
      );
      await expect(last).toContainText('3f9c2a71d0b8');
      await expect(last.locator('.backup-push-pushed')).toHaveText('Pushed');
      await expect(last).toContainText(
        'Pushed to sample-owner/private-backup branch agent-ops-backup (private)',
      );
      const skipped = last.locator('.backup-table tbody tr');
      await expect(skipped).toHaveCount(5);
      await expect(
        skipped.filter({ hasText: 'api-notes.md' }).locator('.catalog-flag'),
      ).toHaveText('Possible secret');
      await expect(page.locator('.backup-folders')).toContainText(
        'C:\\Sample\\private-repo\\agent-skills',
      );
      await page.screenshot({
        path: shot(`settings-backup-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      await last.locator('.backup-skipped').scrollIntoViewIfNeeded();
      await page.screenshot({
        path: shot(`settings-backup-skipped-${theme}.png`),
        animations: 'disabled',
      });

      const button = page.getByRole('button', { name: 'Back up now' });
      await button.click();
      await expect(
        page.getByRole('button', { name: 'Backing up…' }),
      ).toBeDisabled();
      await expect(button).toBeEnabled();
      await expect(last.locator('.backup-push')).toHaveText('Nothing to push');
      await expect(last).toContainText('No commit: nothing changed');
      await expect(last.locator('.pill').first()).toHaveText('Back up now');

      // Settings search finds the section.
      await page.getByPlaceholder('Search settings').fill('push private');
      await expect(
        page.getByRole('heading', { name: 'Backup', exact: true }),
      ).toBeVisible();
      expect(fixture.errors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

for (const theme of ['light', 'dark'] as const)
  test(`Settings > Backup error states: refused push, failed run, unavailable (${theme})`, async () => {
    const fixture = await launchFixture('error', theme);
    const { page } = fixture;
    try {
      await navigate(page, '/settings/backup');
      const last = page.locator('.backup-last');
      await expect(last.locator('.backup-push-refused')).toHaveText('Refused');
      await expect(last).toContainText('is not private');
      const problem = page.locator('.backup-problem');
      await expect(problem).toHaveCount(1);
      await expect(problem).toContainText('The backup did not reach GitHub.');
      await expect(problem).toContainText('Last good backup:');
      await expect(problem).toContainText('Agent Ops tries again');
      await page.screenshot({
        path: shot(`settings-backup-refused-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      // Every other page says it too, with a way here.
      await navigate(page, '/bots');
      await expect(problem).toContainText('is not private');
      await problem.getByRole('link', { name: 'Open Backup' }).click();
      await page.getByRole('button', { name: 'Back up now' }).click();
      await expect(last.getByRole('alert')).toContainText(
        'in the middle of a rebase',
      );
      await expect(last).toContainText('No commit: the run stopped first.');
      await expect(last.locator('.backup-push')).toHaveText('Not pushed');
      await expect(page.locator('.backup-confirm')).toHaveCount(0);
      await page.screenshot({
        path: shot(`settings-backup-run-error-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });

      // A run that would remove saved files asks first, and lists them.
      await page.getByRole('button', { name: 'Back up now' }).click();
      const ask = page.locator('.backup-confirm');
      await expect(ask.getByRole('listitem')).toHaveCount(4);
      await expect(ask).toContainText('m-sample-2');
      await expect(ask).toContainText('logs/scorecards/2026-W50.json');
      await page.screenshot({
        path: shot(`settings-backup-remove-${theme}.png`),
        animations: 'disabled',
      });
      await fitsNarrow(page, ask, `settings-backup-remove-narrow-${theme}.png`);
      await ask.getByRole('button', { name: 'Remove from the backup' }).click();
      // So does one that would start a deleted branch again.
      await page.screenshot({
        path: shot(`settings-backup-restart-${theme}.png`),
        animations: 'disabled',
      });
      await ask
        .getByRole('button', { name: 'Start a new backup branch' })
        .click();
      await expect(ask).toHaveCount(0);
      await expect(problem).toHaveCount(0);
      expect(fixture.errors).toEqual([]);
    } finally {
      await fixture.close();
    }
    const empty = await launchFixture('empty', theme);
    try {
      await navigate(empty.page, '/settings/backup');
      await expect(empty.page.locator('.warning-banner')).toContainText(
        'Set the Agent data folder',
      );
      await expect(
        empty.page.getByRole('button', { name: 'Back up now' }),
      ).toBeDisabled();
      await expect(empty.page.getByText('No backup yet')).toBeVisible();
      await empty.page.screenshot({
        path: shot(`settings-backup-unavailable-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      expect(empty.errors).toEqual([]);
    } finally {
      await empty.close();
    }
  });

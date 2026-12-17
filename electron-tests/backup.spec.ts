import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launchFixture, navigate } from './helpers';

const shots = process.env.AGENT_OPS_SCREENSHOTS;
const shot = (name: string) =>
  shots ? join(shots, name) : test.info().outputPath(name);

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
      const last = page.locator('.backup-last');
      await expect(last.locator('.summary-stat')).toHaveCount(4);
      await expect(last.locator('.summary-stat').first()).toContainText(
        'Copied4',
      );
      await expect(last).toContainText('3f9c2a71d0b8');
      await expect(last.locator('.backup-push-pushed')).toHaveText('Pushed');
      await expect(last).toContainText(
        'Pushed branch main to sample-owner/private-repo (private).',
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
      await expect(last).toContainText('is PUBLIC');
      await page.screenshot({
        path: shot(`settings-backup-refused-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      await page.getByRole('button', { name: 'Back up now' }).click();
      await expect(last.getByRole('alert')).toContainText(
        'in the middle of a rebase',
      );
      await expect(last).toContainText('No commit: the run stopped first.');
      await expect(last.locator('.backup-push')).toHaveText('Not pushed');
      await page.screenshot({
        path: shot(`settings-backup-run-error-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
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

import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launchFixture } from './helpers';

const shots = process.env.AGENT_OPS_SCREENSHOTS;

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: Today is the default tab with needs you, stuck and current work`, async () => {
    const fixture = await launchFixture('demo', theme);
    const { page } = fixture;
    try {
      const tabs = page.getByRole('navigation', { name: 'Views' });
      await expect(
        tabs.getByRole('link', { name: 'Today', exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      await expect(
        page.getByRole('heading', { name: 'Today', exact: true }),
      ).toBeVisible();
      const needs = page.getByRole('region', { name: 'Needs you today' });
      await expect(needs.locator('.today-question')).toHaveCount(1);
      await expect(needs).toContainText('Release on Monday or Thursday?');
      await expect(
        needs.getByRole('list', { name: 'Waiting sessions' }),
      ).toBeVisible();
      const stuck = page.getByRole('region', { name: 'Stuck' });
      await expect(stuck.locator('[data-stuck="waiting"]')).toContainText(
        'Sample vendor reply',
      );
      await expect(stuck.locator('[data-stuck="worker"]')).toContainText(
        'Worker failed',
      );
      const current = page.getByRole('region', { name: 'Current work' });
      await expect(current.locator('.today-bot')).toHaveCount(1);
      await expect(current).toContainText('Build the sample report');
      await expect(current).toContainText('Draft the sample report');
      await page.getByRole('button', { name: 'Dismiss update' }).click();
      await page.screenshot({
        scale: 'css',
        path: shots
          ? join(shots, `today-${theme}.png`)
          : test.info().outputPath(`today-${theme}.png`),
      });
      // The plan summary stays one click away.
      await tabs.getByRole('link', { name: 'Summary', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: 'Summary', exact: true }),
      ).toBeVisible();
      expect(fixture.errors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });
}

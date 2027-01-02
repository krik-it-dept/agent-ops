import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launchFixture, navigate } from './helpers';

const shots = process.env.AGENT_OPS_SCREENSHOTS;
const shot = (name: string) =>
  shots ? join(shots, name) : test.info().outputPath(name);

for (const theme of ['light', 'dark'] as const)
  test(`Rules & skills tab: table, flags and read-only content (${theme})`, async () => {
    const fixture = await launchFixture('demo', theme);
    const { page } = fixture;
    try {
      await page.getByRole('button', { name: 'Dismiss update' }).click();
      await navigate(page, '/catalog');
      const rows = page.locator('.catalog-table tbody tr');
      await expect(rows).toHaveCount(7);
      const taskPlan = rows.filter({ hasText: 'task-plan' });
      await expect(taskPlan).toContainText('Outdated (v5; newest is v6)');
      await expect(taskPlan).toContainText('Not in repo');
      await expect(
        rows.filter({ hasText: 'review-before-merge' }),
      ).toContainText('Changed outside git');
      await expect(
        rows.filter({ hasText: 'release-notes' }).first(),
      ).toContainText('Duplicate (differs)');
      await expect(rows.filter({ hasText: 'weekly-summary' })).toContainText(
        'Not linked',
      );
      await expect(
        page.getByRole('link', { name: 'Rules & skills' }),
      ).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('.catalog-table thead')).toContainText(
        'Reason',
      );
      await expect(page.locator('.catalog-stats .summary-stat')).toHaveCount(4);
      await page.screenshot({
        path: shot(`catalog-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      await page.getByLabel('Flagged only').check();
      await expect(rows).toHaveCount(5);
      await page.getByLabel('Flagged only').uncheck();
      await page.getByLabel('Kind').selectOption('rule');
      await expect(rows).toHaveCount(2);
      await page.getByLabel('Kind').selectOption('');
      await page.getByRole('link', { name: 'task-plan' }).click();
      const detail = page.locator('.catalog-detail');
      await expect(detail.getByRole('heading')).toHaveText('task-plan');
      await expect(detail.getByLabel('File content')).toContainText(
        'Sample content.',
      );
      await detail.getByRole('button', { name: 'Open folder' }).click();
      await page.screenshot({
        path: shot(`catalog-detail-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      expect(fixture.errors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

for (const theme of ['light', 'dark'] as const)
  test(`Rules & skills > MCP servers: config servers, flags, approved list and bots (${theme})`, async () => {
    const fixture = await launchFixture('demo', theme);
    const { page } = fixture;
    try {
      await page.getByRole('button', { name: 'Dismiss update' }).click();
      await navigate(page, '/catalog');
      await page
        .getByRole('link', { name: 'MCP servers', exact: true })
        .click();
      await expect(
        page.getByRole('link', { name: 'MCP servers', exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      await expect(
        page.getByRole('link', { name: 'Rules & skills' }),
      ).toHaveAttribute('aria-current', 'page');
      const rows = page.locator('.mcp-list tbody tr');
      await expect(rows).toHaveCount(5);
      const database = rows.filter({ hasText: 'sample-database' });
      await expect(database).toContainText('Token in git repo');
      await expect(database).toContainText('Not approved');
      await expect(database).toContainText('Project · C:\\Sample\\app');
      await expect(rows.filter({ hasText: 'sample-deploy' })).toContainText(
        'Needs sign-in',
      );
      await expect(rows.filter({ hasText: 'sample-deploy' })).toContainText(
        'mcp.deploy.example.test',
      );
      await expect(rows.filter({ hasText: 'sample-notes' })).toContainText(
        'Off',
      );
      await expect(page.locator('.mcp-token-warning')).toContainText(
        'sample-database env SAMPLE_ACCESS_TOKEN',
      );
      await expect(page.locator('.mcp-approved tbody tr')).toHaveCount(2);
      const bots = page.locator('.mcp-bots tbody tr');
      await expect(bots).toHaveCount(3);
      await expect(
        bots.filter({ hasText: 'Sample Developer' }).locator('.mcp-missing'),
      ).toHaveText('sample-deploy');
      await expect(
        bots.filter({ hasText: 'Sample Director' }).locator('.mcp-problem'),
      ).toContainText('needs sign-in');
      await expect(page.locator('.mcp-check-note')).toContainText(
        'about 40 seconds',
      );
      await expect(page.locator('.mcp-stats .summary-stat')).toHaveCount(4);
      await page.getByLabel('Flagged only').check();
      await expect(rows).toHaveCount(3);
      await page.getByLabel('Flagged only').uncheck();
      await page.screenshot({
        path: shot(`mcp-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      await page.locator('.mcp-bots').scrollIntoViewIfNeeded();
      await page.screenshot({
        path: shot(`mcp-bots-${theme}.png`),
        animations: 'disabled',
      });
      await page.getByRole('link', { name: 'Rules and skills' }).click();
      await expect(page.locator('.catalog-table tbody tr')).toHaveCount(7);
      expect(fixture.errors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

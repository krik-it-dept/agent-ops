import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launchFixture, navigate } from './helpers';

const shots = process.env.AGENT_OPS_SCREENSHOTS;
const shot = (name: string) =>
  shots ? join(shots, name) : test.info().outputPath(name);

test('Bots tab: live bots, orphans and a bot page with its open items', async () => {
  const fixture = await launchFixture('demo', 'light');
  const { page } = fixture;
  try {
    await page.getByRole('button', { name: 'Dismiss update' }).click();
    await page.getByRole('link', { name: 'Bots', exact: true }).click();
    await expect(page.locator('.bot-card')).toHaveCount(3);
    await expect(page.getByText('Sample Director')).toBeVisible();
    await expect(page.locator('.bots-stale')).toHaveCount(0);
    const orphans = page.locator('details.bots-orphans');
    await expect(orphans).not.toHaveAttribute('open');
    await expect(orphans.locator('summary')).toContainText('Not in Orca');
    await orphans.locator('summary').click();
    await expect(orphans.getByText('Old Sample')).toBeVisible();
    await page.screenshot({ path: shot('bots-tab.png'), fullPage: true });
    await page.locator('.bot-card', { hasText: 'Sample Director' }).click();
    await expect(
      page.getByRole('heading', { name: 'Sample Director' }),
    ).toBeVisible();
    await expect(page.getByRole('tab', { name: /Items/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.locator('.bot-item')).toHaveCount(3);
    await expect(
      page.getByText('Release on Monday or Thursday?'),
    ).toBeVisible();
    await expect(
      page.getByText('A reply from the sample vendor'),
    ).toBeVisible();
    await expect(
      page.getByText('Worker Draft the sample report'),
    ).toBeVisible();
    await page.screenshot({ path: shot('bot-page-items.png'), fullPage: true });
    for (const [tab, text] of [
      ['Role', 'A sample role'],
      ['Memory', 'The owner prefers short reports.'],
      ['Journal', 'Weekly summary for the owner'],
      ['Skills', 'sample-skill'],
    ] as const) {
      await page.getByRole('tab', { name: tab }).click();
      await expect(page.locator('#bot-panel')).toContainText(text);
    }
    expect(fixture.errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test('Bots tab shows the stale banner, not an error, when Orca is down', async () => {
  const fixture = await launchFixture('error', 'light');
  const { page } = fixture;
  try {
    await navigate(page, '/bots');
    await expect(page.locator('.bots-stale')).toContainText(
      'Showing data from',
    );
    await expect(page.locator('.bot-card')).toHaveCount(3);
    await expect(page.locator('.bots-view [role="alert"]')).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

for (const theme of ['light', 'dark'] as const) {
  test(`Bots layout, sorting and sidebar groups in ${theme}`, async () => {
    const fixture = await launchFixture('demo', theme);
    const { page, app } = fixture;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: 'Dismiss update' }).click();
      await page.getByRole('link', { name: 'Bots', exact: true }).click();
      await expect(page.locator('.bot-card')).toHaveCount(3);
      const capture = async (name: string) => {
        if (shots) await page.screenshot({ path: join(shots, name) });
      };
      await capture(`bots-cards-${theme}.png`);
      const layout = page.getByRole('group', { name: 'View layout' });
      await layout.getByRole('button', { name: 'Table', exact: true }).click();
      const table = page.getByRole('table', { name: 'Bots', exact: true });
      await expect(table.getByRole('row')).toHaveCount(4);
      const name = table.getByRole('columnheader', { name: 'Bot' });
      await name.getByRole('button').click();
      await expect(name).toHaveAttribute('aria-sort', 'ascending');
      await capture(`bots-table-${theme}.png`);
      await navigate(page, '/suggestions');
      await expect(
        layout.getByRole('button', { name: 'Cards' }),
      ).toHaveAttribute('aria-pressed', 'true');
      await navigate(page, '/bots');
      await expect(table).toBeVisible();
      await app.evaluate(({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0]!.webContents;
        return new Promise<void>((resolve) => {
          contents.once('did-finish-load', () => resolve());
          contents.reload();
        });
      });
      await expect(table).toBeVisible();
      const sidebar = page.getByRole('complementary', {
        name: 'Plans navigation',
      });
      await capture(`sidebar-expanded-${theme}.png`);
      await sidebar
        .getByRole('button', { name: 'Collapse all workspace folders' })
        .click();
      await expect(
        sidebar.locator('[data-folder][aria-expanded="true"]'),
      ).toHaveCount(0);
      await capture(`sidebar-collapsed-${theme}.png`);
      await sidebar
        .getByRole('button', { name: 'Expand all workspace folders' })
        .click();
      await expect(
        sidebar.locator('[data-folder][aria-expanded="false"]'),
      ).toHaveCount(0);
      await page.setViewportSize({ width: 760, height: 640 });
      expect(
        await table
          .locator('..')
          .evaluate((el) => el.scrollWidth > el.clientWidth),
      ).toBe(true);
      expect(fixture.errors).toEqual([]);
    } finally {
      await fixture.close();
    }
  });
}

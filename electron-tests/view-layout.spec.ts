import { expect, test } from '@playwright/test';
import { launchFixture, navigate } from './helpers';

test('card views keep their records and actions when switched to a table', async () => {
  const fixture = await launchFixture();
  const { page } = fixture;
  try {
    await page.getByRole('button', { name: 'Dismiss update' }).click();
    await navigate(page, '/archive');
    await expect(page).toHaveURL(/#\/board$/);
    const layout = page.getByRole('group', { name: 'View layout' });
    for (const [route, label] of [
      ['/', 'Current bot work'],
      ['/summary', 'Current plans'],
      ['/board', 'Board plans'],
      ['/attention', 'Plans needing attention'],
      ['/sessions', / sessions$/],
      ['/mistakes', / mistakes$/],
      ['/scorecard', 'Mistake causes'],
      ['/suggestions', 'Suggestions'],
    ] as const) {
      await navigate(page, route);
      await expect(
        layout.getByRole('button', { name: 'Cards' }),
      ).toHaveAttribute('aria-pressed', 'true');
      await layout.getByRole('button', { name: 'Table' }).click();
      const table = page.getByRole('table', { name: label }).first();
      await expect(table.locator('tbody tr').first()).toBeVisible();
      if (route === '/board') {
        const done = table.getByRole('row', { name: /Finish the sample/ });
        await expect(done.getByRole('combobox')).toHaveValue('Done');
        await done.getByLabel('Actions for Finish the sample').click();
        await expect(
          done.getByRole('button', { name: /Delete/ }),
        ).toBeVisible();
      }
    }
    await navigate(page, '/catalog');
    await layout.getByRole('button', { name: 'Cards' }).click();
    await expect(
      page.getByRole('link', { name: 'task-plan', exact: true }),
    ).toBeVisible();
    await navigate(page, '/catalog/mcp');
    await expect(layout.getByRole('button', { name: 'Table' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await layout.getByRole('button', { name: 'Cards' }).click();
    await expect(
      page.getByText('sample-database', { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Check with Orca' }).first(),
    ).toBeEnabled();
    expect(fixture.errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});

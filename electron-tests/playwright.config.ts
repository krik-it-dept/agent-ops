import { defineConfig } from '@playwright/test';

// Every launched app window is transparent and click-through (development builds only).
process.env.AGENT_OPS_TEST_HIDDEN_WINDOW ??= '1';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: { headless: true },
});

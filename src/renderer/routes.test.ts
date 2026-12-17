import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openingHash, viewTitle } from './routes';

describe('viewTitle', () => {
  it('names Today as the home view and Summary at /summary', () => {
    expect(viewTitle('/')).toBe('Today');
    expect(viewTitle('/summary')).toBe('Summary');
    expect(viewTitle('/attention')).toBe('Needs attention');
    expect(viewTitle('/board')).toBe('Board');
    expect(viewTitle('/bots/0f0e0d0c-0b0a-0908-0706-050403020100')).toBe(
      'Bots',
    );
    expect(viewTitle('/scorecard/2026-W51')).toBe('Scorecard');
    expect(viewTitle('/catalog/mcp')).toBe('Rules & skills');
  });
  it('opens a fresh install, with no saved route, on Today', () => {
    expect(viewTitle(openingHash('', {}).slice(1))).toBe('Today');
  });
});

// The packaged smoke test (npm run smoke:packaged) only runs after a full
// package build, so a renamed or moved view used to break it unnoticed. These
// checks read the script and hold its awaited headings to the app's titles.
describe('packaged smoke script', () => {
  const smoke = readFileSync(
    resolve('scripts/release/smoke-packaged.mjs'),
    'utf8',
  ).replaceAll('\r\n', '\n');
  const heading = (text: string) =>
    /getByRole\('heading', \{ name: '([^']+)', exact: true \}\)\.waitFor\(/.exec(
      text,
    )?.[1];

  it('waits for the home view heading after setup is skipped', () => {
    const skip = smoke.indexOf(
      "getByRole('button', { name: 'Skip', exact: true }).click()",
    );
    expect(skip).toBeGreaterThan(-1);
    expect(heading(smoke.slice(skip))).toBe(viewTitle('/'));
  });

  it('waits for the heading of every route it loads', () => {
    const loads = [...smoke.matchAll(/'#(\/[^?']*)(?:\?[^']*)?'\)/g)];
    expect(loads.length).toBeGreaterThan(0);
    for (const load of loads)
      expect(heading(smoke.slice(load.index)), load[1]).toBe(
        viewTitle(load[1]!),
      );
  });
});

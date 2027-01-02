import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { sweepCommandProfiles } from './temp-sweep';

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'agent-ops-sweep-test-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));
const later = () => Date.now() + 61 * 60 * 1000;

it('removes only folders of old commands, and only after an hour', async () => {
  const old = ['agent-ops-report-aB3xYz', 'agent-ops-health-profile-000000'];
  const others = [
    'agent-ops-report-e2e-abcdef',
    'agent-ops-report-abcdefg',
    'agent-ops-backup-abcdef',
    'scoped_dir13372_1',
  ];
  for (const name of [...old, ...others]) {
    mkdirSync(join(temp, name, 'chromium'), { recursive: true });
    writeFileSync(join(temp, name, 'chromium', 'Local State'), '{}');
  }
  writeFileSync(join(temp, 'agent-ops-report-afile0'), 'a file');
  expect(await sweepCommandProfiles(temp)).toBe(0);
  expect(await sweepCommandProfiles(temp, later())).toBe(2);
  for (const name of old) expect(existsSync(join(temp, name))).toBe(false);
  for (const name of [...others, 'agent-ops-report-afile0'])
    expect(existsSync(join(temp, name))).toBe(true);
});

it('never follows a link', async () => {
  const target = join(temp, 'keep');
  mkdirSync(target);
  writeFileSync(join(target, 'file.txt'), 'x');
  symlinkSync(target, join(temp, 'agent-ops-report-link00'), 'junction');
  expect(await sweepCommandProfiles(temp, later())).toBe(0);
  expect(existsSync(join(target, 'file.txt'))).toBe(true);
});

it('answers 0 when the folder cannot be read', async () => {
  expect(await sweepCommandProfiles(join(temp, 'missing'))).toBe(0);
});

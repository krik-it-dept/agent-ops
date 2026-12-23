import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claimCommandProfile, COMMAND_PROFILE_PARENT } from './command-profile';

let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'agent-ops-profile-test-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const slots = () =>
  readdirSync(join(temp, COMMAND_PROFILE_PARENT)).filter(
    (name) => !name.endsWith('.lock'),
  );

describe('claimCommandProfile', () => {
  it('reuses one folder for sequential calls', () => {
    const alive = new Set<number>();
    const folders = new Set<string>();
    for (let pid = 100; pid < 200; pid++) {
      alive.add(pid);
      folders.add(
        claimCommandProfile({
          tempDir: temp,
          pid,
          isAlive: (p) => alive.has(p),
        }),
      );
      alive.delete(pid);
    }
    expect(folders.size).toBe(1);
    expect(slots()).toEqual(['slot-0']);
    expect(readdirSync(temp)).toEqual([COMMAND_PROFILE_PARENT]);
  });

  it('gives simultaneous calls separate folders and reuses them afterwards', () => {
    const alive = new Set<number>();
    const run = (first: number, count: number) => {
      const claimed = [];
      for (let pid = first; pid < first + count; pid++) {
        alive.add(pid);
        claimed.push(
          claimCommandProfile({
            tempDir: temp,
            pid,
            isAlive: (p) => alive.has(p),
          }),
        );
      }
      for (let pid = first; pid < first + count; pid++) alive.delete(pid);
      return claimed;
    };
    const first = run(1000, 5);
    expect(new Set(first).size).toBe(5);
    const second = run(2000, 5);
    expect(new Set(second)).toEqual(new Set(first));
    expect(slots()).toHaveLength(5);
  });
});

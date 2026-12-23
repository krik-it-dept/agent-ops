import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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

  it('does not take a slot whose lock is still being written', () => {
    const parent = join(temp, COMMAND_PROFILE_PARENT);
    mkdirSync(parent);
    writeFileSync(join(parent, 'slot-0.lock'), '');
    const folder = claimCommandProfile({
      tempDir: temp,
      pid: 7,
      isAlive: () => false,
    });
    expect(folder).toBe(join(parent, 'slot-1'));
  });

  it('fails when the temporary folder is missing', () => {
    expect(() =>
      claimCommandProfile({ tempDir: join(temp, 'missing'), pid: 1 }),
    ).toThrow();
  });

  it('never gives two calls racing for one stale lock the same folder', () => {
    const parent = join(temp, COMMAND_PROFILE_PARENT);
    mkdirSync(parent);
    writeFileSync(join(parent, 'slot-0.lock'), '1'); // owner 1 has ended
    let second = '';
    let racing = false;
    // The first call has read the stale lock and is checking the owner when
    // the second call runs through the whole takeover.
    const isAlive = (pid: number) => {
      if (pid === 2) return true;
      if (!racing) {
        racing = true;
        second = claimCommandProfile({ tempDir: temp, pid: 2, isAlive });
      }
      return false;
    };
    const first = claimCommandProfile({ tempDir: temp, pid: 3, isAlive });
    expect(second).toBe(join(parent, 'slot-0'));
    expect(first).toBe(join(parent, 'slot-1'));
  });

  it('uses the next slot while another call is taking a lock over', () => {
    const parent = join(temp, COMMAND_PROFILE_PARENT);
    mkdirSync(parent);
    writeFileSync(join(parent, 'slot-0.lock'), '1');
    writeFileSync(join(parent, 'slot-0.lock.takeover'), '2');
    const folder = claimCommandProfile({
      tempDir: temp,
      pid: 3,
      isAlive: () => false,
    });
    expect(folder).toBe(join(parent, 'slot-1'));
  });
});

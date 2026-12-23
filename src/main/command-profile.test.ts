import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  claimCommandProfile,
  COMMAND_PROFILE_PARENT,
  type CommandProfile,
} from './command-profile';

let temp: string;
let held: CommandProfile[];
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'agent-ops-profile-test-'));
  held = [];
});
afterEach(() => {
  for (const claim of held) claim.release();
  rmSync(temp, { recursive: true, force: true });
});

const parent = () => join(temp, COMMAND_PROFILE_PARENT);
const claim = (options: { maxSlots?: number } = {}) => {
  const result = claimCommandProfile({ tempDir: temp, ...options });
  held.push(result);
  return result;
};
const slots = () =>
  readdirSync(parent()).filter((name) => /^slot-\d+$/.test(name));

// The locking is Windows behaviour: the app and its CI are Windows-only.
describe.runIf(process.platform === 'win32')('claimCommandProfile', () => {
  it('reuses one folder for sequential calls', () => {
    const folders = new Set<string>();
    for (let call = 0; call < 100; call++) {
      const claimed = claim();
      folders.add(claimed.folder);
      claimed.release();
    }
    expect(folders.size).toBe(1);
    expect(slots()).toEqual(['slot-0']);
    expect(readdirSync(temp)).toEqual([COMMAND_PROFILE_PARENT]);
  });

  it('gives simultaneous calls separate folders and reuses them afterwards', () => {
    const first = Array.from({ length: 5 }, () => claim());
    expect(new Set(first.map((c) => c.folder)).size).toBe(5);
    for (const claimed of first) claimed.release();
    const second = Array.from({ length: 5 }, () => claim());
    expect(new Set(second.map((c) => c.folder))).toEqual(
      new Set(first.map((c) => c.folder)),
    );
    expect(slots()).toHaveLength(5);
  });

  it('never reads an old lock file: any content, any age, is free', () => {
    mkdirSync(parent());
    // Contents a process-id check would trip over: zero, junk, a live pid.
    writeFileSync(join(parent(), 'slot-0.lock'), '0');
    writeFileSync(join(parent(), 'slot-1.lock'), '123junk');
    writeFileSync(join(parent(), 'slot-2.lock'), String(process.pid));
    expect(claim().folder).toBe(join(parent(), 'slot-0'));
    expect(claim().folder).toBe(join(parent(), 'slot-1'));
    expect(claim().folder).toBe(join(parent(), 'slot-2'));
  });

  it('frees a slot when its process ends, however it ends', async () => {
    mkdirSync(parent());
    const child = spawn(
      process.execPath,
      [
        '-e',
        `const fs=require('fs');fs.openSync(process.argv[1],fs.constants.O_CREAT|fs.constants.O_RDWR|0x10000000);console.log('held');setInterval(()=>{},1000)`,
        join(parent(), 'slot-0.lock'),
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    try {
      await new Promise<void>((done, fail) => {
        child.stdout.once('data', () => done());
        child.once('error', fail);
      });
      expect(claim().folder).toBe(join(parent(), 'slot-1'));
      const ended = new Promise((done) => child.once('exit', done));
      child.kill();
      await ended;
      expect(claim().folder).toBe(join(parent(), 'slot-0'));
    } finally {
      child.kill();
    }
  });

  it('skips a slot that is a plain file or a link', () => {
    mkdirSync(parent());
    writeFileSync(join(parent(), 'slot-0'), 'not a folder');
    mkdirSync(join(temp, 'elsewhere'));
    let linked = true;
    try {
      symlinkSync(
        join(temp, 'elsewhere'),
        join(parent(), 'slot-1'),
        'junction',
      );
    } catch {
      linked = false; // A link cannot be made here; the plain file still applies.
    }
    expect(claim().folder).toBe(join(parent(), linked ? 'slot-2' : 'slot-1'));
  });

  it('gives one call its own folder when the parent is a plain file', () => {
    writeFileSync(parent(), 'not a folder');
    const claimed = claim();
    expect(claimed.folder.startsWith(join(temp, 'agent-ops-report-'))).toBe(
      true,
    );
    expect(existsSync(claimed.folder)).toBe(true);
  });

  it('stops after the slot limit and falls back to its own folder', () => {
    const taken = [
      claim({ maxSlots: 3 }),
      claim({ maxSlots: 3 }),
      claim({ maxSlots: 3 }),
    ];
    expect(slots()).toHaveLength(3);
    const extra = claim({ maxSlots: 3 });
    expect(taken.map((c) => c.folder)).not.toContain(extra.folder);
    expect(extra.folder.startsWith(join(temp, 'agent-ops-report-'))).toBe(true);
    expect(slots()).toHaveLength(3);
  });

  it('fails only when the temporary folder itself is missing', () => {
    expect(() =>
      claimCommandProfile({ tempDir: join(temp, 'missing') }),
    ).toThrow();
  });
});

describe('claimCommandProfile elsewhere', () => {
  it('uses a folder of its own where the exclusive lock is not available', () => {
    const claimed = claimCommandProfile({ tempDir: temp, platform: 'linux' });
    expect(claimed.folder.startsWith(join(temp, 'agent-ops-report-'))).toBe(
      true,
    );
  });
});

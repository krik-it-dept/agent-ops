// What a backup never does without the owner: take saved files off the branch,
// start a deleted branch again, or follow a link out of agent-skills. Also the
// memory mirror, exact bytes, the restore steps and the reminder to commit.

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAY_MS } from './service';
import { DEFAULT_BRANCH } from './target';
import {
  git,
  gitTestTimeout,
  hasGit,
  mirror,
  owners,
  put,
  read,
  REF,
  saved,
  service,
  subjects,
  tip,
  world,
  type World,
} from './world.test-support';

/** A second PC: a clone of main, its own data folder, the same bots. */
function secondPc(w: World): World {
  const top = path.join(w.base, 'pc2', 'repo');
  git(w.base, 'clone', '-q', '-b', 'main', w.origin, top);
  git(top, 'config', 'user.name', 'Backup Test');
  git(top, 'config', 'user.email', 'backup@example.invalid');
  return {
    ...w,
    top,
    skills: path.join(top, 'agent-skills'),
    data: path.join(w.base, 'pc2', 'data'),
    head: () => git(top, 'rev-parse', 'HEAD').trim(),
  };
}

describe('removals from the backup', { timeout: gitTestTimeout }, () => {
  it.skipIf(!hasGit)(
    'a new PC that has not restored agent-skills stops, and after the restore step goes on',
    async () => {
      const w = world();
      put(path.join(w.skills, 'logs', 'scorecards', '2026-W50.json'), '{}\n');
      put(path.join(w.skills, 'drafts', 'rule.md'), '# Draft\n');
      await service(w).run('manual');
      const before = tip(w);
      const files = saved(w);
      const pc2 = secondPc(w);
      const run = await service(pc2).run('daily');
      expect(run.push).toBe('skipped');
      expect(run.confirm?.kind).toBe('remove');
      expect(run.confirm?.files).toEqual([
        'drafts/rule.md',
        'logs/mistakes/2026-12.jsonl',
        'logs/scorecards/2026-W50.json',
        'skills/token-usage/SKILL.md',
      ]);
      expect(run.error).toContain('was not made by this PC');
      expect(run.error).toContain('click Remove from the backup.');
      expect(tip(w)).toBe(before);
      const status = await service(pc2).status();
      expect(status.problem).toBe(run.error);
      expect(status.lastRun?.confirm).toEqual(run.confirm);

      if (process.platform !== 'win32') return;
      // The restore step in the README.
      const restore = path.join(w.base, 'restore');
      git(
        w.base,
        'clone',
        '-q',
        '-c',
        'core.autocrlf=false',
        '--single-branch',
        '--branch',
        DEFAULT_BRANCH,
        w.backup,
        restore,
      );
      try {
        execFileSync('robocopy', [
          path.join(restore, 'agent-skills'),
          pc2.skills,
          '/S',
          '/XD',
          'memory-copy',
        ]);
      } catch (e) {
        // robocopy says 1 when it copied files.
        expect((e as { status: number }).status).toBeLessThan(8);
      }
      expect(existsSync(path.join(pc2.skills, 'bots/alpha/memory-copy'))).toBe(
        false,
      );
      const next = await service(pc2).run('manual');
      expect(next.error).toBe('');
      expect(next.confirm).toBeUndefined();
      expect(saved(w)).toEqual(files);
    },
  );

  it.skipIf(!hasGit)(
    'a deleted log or rule leaves the backup only after one confirmation, for exactly that',
    async () => {
      const w = world();
      put(path.join(w.skills, 'rules', 'old.md'), 'old\n');
      await service(w).run('manual');
      const before = tip(w);
      unlinkSync(path.join(w.skills, 'rules', 'old.md'));
      const backup = service(w);
      const asked = await backup.run('daily');
      expect(asked.confirm?.files).toEqual(['rules/old.md']);
      expect(asked.error).not.toContain('was not made by this PC');
      expect(tip(w)).toBe(before);
      await expect(backup.confirm('f'.repeat(64))).rejects.toThrow(/changed/);

      // More went in the meantime: that is a new question.
      unlinkSync(path.join(w.skills, 'rules', 'review.md'));
      const more = await backup.confirm(asked.confirm!.id);
      expect(more.confirm?.files).toEqual(['rules/old.md', 'rules/review.md']);
      expect(tip(w)).toBe(before);

      // Also after a restart of the app.
      const owner = owners(w);
      const done = await service(w).confirm(more.confirm!.id);
      expect(done.push).toBe('pushed');
      expect(done.confirm).toBeUndefined();
      expect(saved(w).filter((f) => f.startsWith('rules/'))).toEqual([]);
      expect(git(w.backup, 'show', `${before}:agent-skills/rules/old.md`)).toBe(
        'old\n',
      );
      expect(owners(w)).toEqual(owner);
    },
  );

  it.skipIf(!hasGit)(
    'keeps the confirmation while GitHub cannot be reached',
    async () => {
      const w = world();
      await service(w).run('manual');
      unlinkSync(path.join(w.skills, 'rules', 'review.md'));
      const asked = await service(w).run('manual');
      const hidden = `${w.backup}.off`;
      const backup = service(w);
      renameSync(w.backup, hidden);
      const failed = await backup.confirm(asked.confirm!.id);
      expect(failed.push).toBe('failed');
      renameSync(hidden, w.backup);
      expect((await backup.run('daily')).push).toBe('pushed');
      expect(saved(w)).not.toContain('rules/review.md');
    },
  );

  it.skipIf(!hasGit)(
    'stops when a log lost lines, as after going to an older branch',
    async () => {
      const w = world();
      const log = path.join(w.skills, 'logs', 'mistakes', '2026-12.jsonl');
      const first = readFileSync(log, 'utf8');
      put(log, `${first}{"v":1,"id":"m-2"}\n{"v":1,"id":"m-3"}\n`);
      await service(w).run('manual');
      const before = tip(w);
      put(log, first);
      const run = await service(w).run('manual');
      expect(run.confirm?.files).toEqual([
        'logs/mistakes/2026-12.jsonl (2 lines)',
      ]);
      expect(tip(w)).toBe(before);
      // Added lines and other line endings are normal.
      put(
        log,
        `${first}{"v":1,"id":"m-2"}\n{"v":1,"id":"m-3"}\n{"v":1,"id":"m-4"}\n`.replaceAll(
          '\n',
          '\r\n',
        ),
      );
      expect((await service(w).run('manual')).push).toBe('pushed');
    },
  );

  it.skipIf(!hasGit)(
    'removes a few skill files unasked, but asks for many',
    async () => {
      const w = world();
      const file = (n: number) =>
        path.join(w.skills, 'skills', 'big', `f${n}.md`);
      for (let n = 0; n < 14; n++) put(file(n), `${n}\n`);
      await service(w).run('manual');
      for (let n = 0; n < 3; n++) unlinkSync(file(n));
      expect((await service(w).run('manual')).push).toBe('pushed');
      expect(saved(w)).not.toContain('skills/big/f0.md');
      rmSync(path.join(w.skills, 'skills', 'big'), { recursive: true });
      const run = await service(w).run('manual');
      expect(run.confirm?.total).toBe(11);
      expect(run.error).toContain('and 6 more');
      expect(saved(w)).toContain('skills/big/f13.md');
    },
  );
});

describe('the memory mirror', { timeout: gitTestTimeout }, () => {
  it.skipIf(!hasGit)(
    'on a new PC, deleting the copies the app names works the first time',
    async () => {
      const w = world();
      await service(w).run('manual');
      const before = tip(w);
      // A new PC without beta: no data folder, no hidden ref.
      git(
        w.top,
        'update-ref',
        '-d',
        `refs/agent-ops/backup-pushed/${path.basename(path.dirname(mirror(w)))}`,
      );
      rmSync(w.data, { recursive: true });
      rmSync(path.join(w.bots, 'beta'), { recursive: true });
      const run = await service(w).run('daily');
      const named = path.join(mirror(w), 'beta');
      expect(run.error).toContain(`delete the folder ${named} yourself`);
      expect(tip(w)).toBe(before);
      rmSync(named, { recursive: true });
      const next = await service(w).run('manual');
      expect(next.error).toBe('');
      expect(next.push).toBe('pushed');
      expect(saved(w).some((f) => f.startsWith('bots/beta/'))).toBe(false);
      expect(saved(w)).toContain('bots/alpha/memory-copy/SOUL.md');
      expect(
        readFileSync(path.join(mirror(w), '..', 'built-from'), 'utf8'),
      ).toBe(tip(w));
    },
  );

  it.skipIf(!hasGit)(
    'is built again when another PC moved the branch, so its bots are guarded',
    async () => {
      const w = world();
      await service(w).run('manual');
      const other = path.join(w.base, 'other');
      git(w.base, 'clone', '-q', '-b', DEFAULT_BRANCH, w.backup, other);
      put(
        path.join(other, 'agent-skills/bots/gamma/memory-copy/SOUL.md'),
        '# Gamma\n',
      );
      git(other, 'add', '.');
      git(other, 'commit', '-q', '-m', 'Back up agent-skills 2026-12-20');
      git(other, 'push', '-q', 'origin', 'HEAD');
      const run = await service(w).run('manual');
      expect(run.error).toContain('would delete the saved memory of bot gamma');
      expect(saved(w)).toContain('bots/gamma/memory-copy/SOUL.md');
    },
  );
});

describe(
  'links, bytes and a deleted branch',
  { timeout: gitTestTimeout },
  () => {
    it.skipIf(!hasGit)(
      'never follows a junction in a parent folder, and keeps the saved copy behind it',
      async () => {
        const w = world();
        put(path.join(w.skills, 'skills', 'mine', 'SKILL.md'), '# Mine\n');
        git(w.top, 'add', 'agent-skills/skills/mine');
        await service(w).run('manual');
        const outside = path.join(w.base, 'outside');
        put(path.join(outside, 'diary.md'), 'private\n');
        put(path.join(outside, 'sub', 'deep.md'), 'private\n');
        put(path.join(outside, 'SKILL.md'), 'private\n');
        symlinkSync(
          outside,
          path.join(w.skills, 'skills', 'linked'),
          'junction',
        );
        rmSync(path.join(w.skills, 'skills', 'mine'), { recursive: true });
        symlinkSync(outside, path.join(w.skills, 'skills', 'mine'), 'junction');
        put(path.join(w.skills, 'rules', 'new.md'), 'new\n');
        const run = await service(w).run('manual');
        expect(run.push).toBe('pushed');
        expect(git(w.backup, 'log', '-p', REF)).not.toContain('private');
        expect(read(w, 'skills/mine/SKILL.md')).toBe('# Mine\n');
        expect(saved(w).some((f) => f.includes('linked'))).toBe(false);
        expect(run.skipped).toContainEqual({
          path: 'skills/mine',
          reason: 'link',
          keptCopy: true,
        });
        expect(
          run.skipped.filter((s) => s.path.startsWith('skills/linked')),
        ).toEqual([{ path: 'skills/linked', reason: 'link' }]);
      },
    );

    it.skipIf(!hasGit)(
      'keeps exact bytes whatever the git attributes say, also through the restore',
      async () => {
        const w = world();
        put(
          path.join(w.top, '.git', 'info', 'attributes'),
          '*.md text eol=crlf\n*.txt ident\n',
        );
        put(path.join(w.skills, 'skills', '.gitattributes'), '* text=auto\n');
        put(path.join(w.skills, 'skills', 'crlf.md'), 'a\r\nb\r\n');
        put(path.join(w.skills, 'rules', 'crlf.md'), 'a\r\nb\r\n');
        put(path.join(w.skills, 'rules', 'lf.md'), 'a\nb\n');
        put(path.join(w.skills, 'rules', 'id.txt'), '$Id: kept $\n');
        await service(w).run('manual');
        expect(read(w, 'rules/crlf.md')).toBe('a\r\nb\r\n');
        expect(read(w, 'skills/crlf.md')).toBe('a\r\nb\r\n');
        expect(read(w, 'rules/lf.md')).toBe('a\nb\n');
        expect(read(w, 'rules/id.txt')).toBe('$Id: kept $\n');
        // The README clone, on a PC that converts line endings.
        const restore = path.join(w.base, 'restore');
        const settings = path.join(w.base, 'gitconfig');
        put(settings, '[core]\n\tautocrlf = true\n');
        execFileSync(
          'git',
          [
            'clone',
            '-q',
            '-c',
            'core.autocrlf=false',
            '--branch',
            DEFAULT_BRANCH,
            w.backup,
            restore,
          ],
          { env: { ...process.env, GIT_CONFIG_GLOBAL: settings } },
        );
        expect(
          readFileSync(path.join(restore, 'agent-skills/rules/lf.md'), 'utf8'),
        ).toBe('a\nb\n');
      },
    );

    it.skipIf(!hasGit)(
      'warns and stops when the branch was deleted, and starts again only when the owner says so',
      async () => {
        const w = world();
        await service(w).run('manual');
        const old = tip(w);
        git(w.backup, 'update-ref', '-d', REF);
        const before = owners(w);
        const backup = service(w);
        const run = await backup.run('daily');
        expect(run.push).toBe('skipped');
        expect(run.error).toContain('is gone from backup-owner/backup-repo');
        expect(run.confirm).toMatchObject({
          kind: 'restart',
          files: [],
          total: 0,
        });
        expect(tip(w)).toBe('');
        const done = await backup.confirm(run.confirm!.id);
        expect(done.push).toBe('pushed');
        expect(subjects(w)).toHaveLength(1);
        expect(saved(w)).toContain('bots/alpha/memory-copy/SOUL.md');
        expect(owners(w)).toEqual(before);
        // The older days stay in this PC's repository.
        expect(
          git(w.top, 'rev-parse', `refs/agent-ops/backup-old/${old}`).trim(),
        ).toBe(old);
      },
    );

    it.skipIf(!hasGit)(
      'goes on when the owner puts a deleted branch back',
      async () => {
        const w = world();
        await service(w).run('manual');
        const old = tip(w);
        git(w.backup, 'update-ref', '-d', REF);
        await service(w).run('daily');
        git(w.top, 'push', '-q', w.backup, `${old}:${REF}`);
        const run = await service(w).run('manual');
        expect(run.push).toBe('nothing');
        expect(tip(w)).toBe(old);
      },
    );
  },
);

describe('the reminder to commit', { timeout: gitTestTimeout }, () => {
  it.skipIf(!hasGit)(
    'shows after more than 7 days of uncommitted changes, and never commits',
    async () => {
      const w = world();
      let now = new Date();
      const at = (days: number) =>
        (now = new Date(now.getTime() + days * DAY_MS));
      const events: boolean[] = [];
      const waiting = async () =>
        (await service(w, { now: () => now }).status()).uncommitted;
      const since = now.toISOString();
      const before = owners(w);
      expect(await waiting()).toMatchObject({ since, overdue: false });
      at(6.9);
      expect(await waiting()).toMatchObject({ since, overdue: false });
      at(0.2);
      expect(await waiting()).toMatchObject({ since, overdue: true });
      // The timer tells the window when it appears, also when no run is due.
      const timed = service(w, {
        now: () => now,
        changed: () => events.push(true),
      });
      await timed.pause();
      timed.resume();
      await timed.tick();
      expect(events.length).toBeGreaterThan(0);
      expect(owners(w)).toEqual(before);

      // A commit settles it (guard2.test.ts runs the commands it shows).
      git(w.skills, 'add', '.');
      git(w.skills, 'commit', '-q', '-m', 'Update agent-skills', '--', '.');
      expect(await waiting()).toBeNull();
      // app/wip.ts is outside agent-skills and stays the owner's business.
      expect(git(w.top, 'status', '--porcelain')).toContain('app/wip.ts');
      // New changes start a new week.
      put(path.join(w.skills, 'rules', 'later.md'), 'later\n');
      at(3);
      expect(await waiting()).toMatchObject({ files: 1, overdue: false });
      at(5);
      expect(await waiting()).toMatchObject({ files: 1, overdue: false });
      at(3);
      expect(await waiting()).toMatchObject({ files: 1, overdue: true });
    },
  );
});

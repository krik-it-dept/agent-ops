// Second round of guards: bot memory another PC saved, moved files, the exact
// log lines a confirmation covers, and commit commands without risky files.

import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAY_MS } from './service';
import {
  CANARY,
  git,
  gitTestTimeout,
  hasGit,
  mirror,
  owners,
  put,
  read,
  saved,
  service,
  tip,
  world,
  type World,
} from './world.test-support';

/** This PC becomes one that never backed up here: no hidden ref, no data folder. */
function forget(w: World) {
  git(
    w.top,
    'update-ref',
    '-d',
    `refs/agent-ops/backup-pushed/${path.basename(path.dirname(mirror(w)))}`,
  );
  rmSync(w.data, { recursive: true });
}

describe('bot memory another PC saved', { timeout: gitTestTimeout }, () => {
  it.skipIf(!hasGit)(
    'asks before removing any of it, also 10 of 13 files or just one',
    async () => {
      const w = world();
      const note = (n: number) =>
        path.join(w.bots, 'beta', 'memory', `n${n}.md`);
      for (let n = 0; n < 8; n++) put(note(n), `Note ${n}.\n`);
      await service(w).run('manual');
      const memory = () => saved(w).filter((f) => f.includes('/memory-copy/'));
      expect(memory()).toHaveLength(13);
      const before = tip(w);
      forget(w);
      // The same two bots, with 3 of the 13 files.
      for (let n = 0; n < 8; n++) unlinkSync(note(n));
      rmSync(path.join(w.bots, 'alpha', 'memory', 'sub'), { recursive: true });
      unlinkSync(path.join(w.bots, 'alpha', 'MEMORY.md'));
      const asked = await service(w).run('daily');
      expect(asked.push).toBe('skipped');
      expect(asked.removed).toBe(0);
      expect(asked.confirm).toMatchObject({ kind: 'remove', total: 10 });
      expect(asked.confirm?.files).toContain(
        'bots/alpha/memory-copy/MEMORY.md',
      );
      expect(asked.error).toContain('was not made by this PC');
      expect(asked.error).toContain('click Remove from the backup');
      expect(tip(w)).toBe(before);

      // One file came back, so the old yes does not hold.
      put(note(0), 'Note 0.\n');
      const again = await service(w).confirm(asked.confirm!.id);
      expect(again.confirm?.total).toBe(9);
      expect(tip(w)).toBe(before);
      const done = await service(w).confirm(again.confirm!.id);
      expect(done.push).toBe('pushed');
      expect(done.removed).toBe(9);
      expect(memory()).toHaveLength(4);

      // From here the newest backup is this PC's own: one file goes unasked.
      unlinkSync(note(0));
      expect((await service(w).run('manual')).push).toBe('pushed');
      put(note(1), 'Note 1.\n');
      await service(w).run('manual');
      forget(w);
      unlinkSync(note(1));
      expect((await service(w).run('manual')).confirm?.files).toEqual([
        'bots/beta/memory-copy/memory/n1.md',
      ]);
    },
  );

  it.skipIf(!hasGit)(
    'asks about memory first and about the other files after that',
    async () => {
      const w = world();
      await service(w).run('manual');
      const before = tip(w);
      forget(w);
      unlinkSync(path.join(w.bots, 'alpha', 'MEMORY.md'));
      unlinkSync(path.join(w.skills, 'rules', 'review.md'));
      const memory = await service(w).run('daily');
      expect(memory.confirm?.files).toEqual([
        'bots/alpha/memory-copy/MEMORY.md',
      ]);
      const rules = await service(w).confirm(memory.confirm!.id);
      expect(rules.push).toBe('skipped');
      expect(rules.confirm?.files).toEqual(['rules/review.md']);
      expect(tip(w)).toBe(before);
      const done = await service(w).confirm(rules.confirm!.id);
      expect(done.push).toBe('pushed');
      expect(saved(w)).not.toContain('rules/review.md');
      expect(saved(w)).not.toContain('bots/alpha/memory-copy/MEMORY.md');
    },
  );
});

describe('moved files', { timeout: gitTestTimeout }, () => {
  it.skipIf(!hasGit)(
    'a renamed skill and a moved draft do not stop the backup, a changed one does',
    async () => {
      const w = world();
      const skills = path.join(w.skills, 'skills');
      for (let n = 0; n < 12; n++)
        put(path.join(skills, 'old-name', `f${n}.md`), `Part ${n}\n`);
      put(path.join(w.skills, 'drafts', 'a.md'), '# Draft A\n');
      put(path.join(w.skills, 'drafts', 'b.md'), '# Draft B\n');
      await service(w).run('manual');
      renameSync(path.join(skills, 'old-name'), path.join(skills, 'new-name'));
      renameSync(
        path.join(w.skills, 'drafts', 'a.md'),
        path.join(w.skills, 'rules', 'a.md'),
      );
      put(path.join(w.bots, 'beta', 'MEMORY.md'), 'More.\n');
      const run = await service(w).run('daily');
      expect(run.error).toBe('');
      expect(run.push).toBe('pushed');
      expect(saved(w)).toContain('skills/new-name/f11.md');
      expect(saved(w)).not.toContain('skills/old-name/f11.md');
      expect(read(w, 'rules/a.md')).toBe('# Draft A\n');
      expect(read(w, 'bots/beta/memory-copy/MEMORY.md')).toBe('More.\n');

      // Moved and changed: the saved text is nowhere else, so it asks.
      unlinkSync(path.join(w.skills, 'drafts', 'b.md'));
      put(path.join(w.skills, 'rules', 'b.md'), '# Draft B, new\n');
      const asked = await service(w).run('manual');
      expect(asked.confirm?.files).toEqual(['drafts/b.md']);
    },
  );
});

describe('lost log lines', { timeout: gitTestTimeout }, () => {
  it.skipIf(!hasGit)(
    'shows them, and a confirmation covers exactly those lines',
    async () => {
      const w = world();
      const log = path.join(w.skills, 'logs', 'mistakes', '2026-12.jsonl');
      const line = (id: string) => `{"v":1,"id":"${id}"}`;
      put(log, `${line('A')}\n${line('B')}\n${line('C')}\n`);
      await service(w).run('manual');
      const before = tip(w);
      put(log, `${line('A')}\n${line('B')}\n`);
      const asked = await service(w).run('manual');
      expect(asked.confirm?.lines).toEqual([
        { file: 'logs/mistakes/2026-12.jsonl', lines: [line('C')], total: 1 },
      ]);
      // The lines are for the owner's page, not for messages and logs.
      expect(asked.error).not.toContain(line('C'));

      // C is back and A is gone: one line again, but another one.
      put(log, `${line('B')}\n${line('C')}\n`);
      const other = await service(w).confirm(asked.confirm!.id);
      expect(other.push).toBe('skipped');
      expect(other.confirm?.lines?.[0]?.lines).toEqual([line('A')]);
      expect(tip(w)).toBe(before);
      const done = await service(w).confirm(other.confirm!.id);
      expect(done.push).toBe('pushed');
      expect(read(w, 'logs/mistakes/2026-12.jsonl')).toBe(
        `${line('B')}\n${line('C')}\n`,
      );
    },
  );
});

describe('the commit commands', { timeout: gitTestTimeout }, () => {
  it.skipIf(!hasGit || process.platform !== 'win32')(
    'take tracked and new safe files, and leave out what the backup refuses',
    async () => {
      const w = world();
      const rule = (name: string) => path.join(w.skills, 'rules', name);
      const log = path.join(w.skills, 'logs', 'mistakes', '2026-12.jsonl');
      // A tracked log and rule with changes, a tracked file that is deleted,
      // names PowerShell or git would read as something else.
      put(rule('gone.md'), 'gone\n');
      put(rule('tracked-key.md'), 'fine\n');
      git(w.skills, 'add', 'logs', 'rules/gone.md', 'rules/tracked-key.md');
      git(w.skills, 'commit', '-q', '-m', 'Logs', '--', 'logs', 'rules');
      put(log, readFileSync(log, 'utf8') + '{"v":1,"id":"m-2"}\n');
      put(rule('review.md'), '# Review, changed\n');
      unlinkSync(rule('gone.md'));
      put(rule('tracked-key.md'), `password: ${CANARY}\n`);
      put(rule("it's $(throw 1) [x].md"), 'odd name\n');
      put(rule('curly ’; throw 2.md'), 'odd name\n');
      // Staged by the owner, and still not taken.
      git(w.skills, 'add', 'settings.json');
      mkdirSync(path.join(w.skills, 'skills', 'repo'), { recursive: true });
      git(path.join(w.skills, 'skills', 'repo'), 'init', '-q');

      let now = new Date();
      const view = async () =>
        (await service(w, { now: () => now }).status()).uncommitted;
      const before = owners(w);
      const first = (await view())!;
      expect(first.overdue).toBe(false);
      now = new Date(now.getTime() + 8 * DAY_MS);
      const found = (await view())!;
      expect(found.overdue).toBe(true);
      expect(owners(w)).toEqual(before);
      expect(
        Object.fromEntries(found.leftOut.map((s) => [s.path, s.reason])),
      ).toEqual({
        'mcp/.env': 'excluded name',
        'rules/leak.md': 'possible secret',
        'rules/tracked-key.md': 'possible secret',
        'settings.json': 'excluded name',
        'skills/repo': 'nested repository',
        'skills/x/credentials.json': 'excluded name',
      });
      expect(found.leftOutTotal).toBe(6);
      const text = found.commands.join('\n');
      for (const { path: file } of found.leftOut)
        expect(text).not.toContain(`'${file}'`);
      expect(text).not.toMatch(/ add (?:-- )?'?\.'?$/m);

      // Run them just as the owner would.
      const start = w.head();
      execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          Buffer.from(
            `$OutputEncoding=[Text.Encoding]::UTF8\n${text}`,
          ).toString() + '\nexit $LASTEXITCODE',
        ],
        { stdio: 'pipe' },
      );
      const changed = git(
        w.top,
        '-c',
        'core.quotePath=false',
        'diff',
        '--name-status',
        '--no-renames',
        start,
        'HEAD',
      )
        .trim()
        .split('\n')
        .sort();
      expect(changed).toEqual(
        [
          'M\tagent-skills/logs/mistakes/2026-12.jsonl',
          'M\tagent-skills/rules/review.md',
          'D\tagent-skills/rules/gone.md',
          "A\tagent-skills/rules/it's $(throw 1) [x].md",
          'A\tagent-skills/rules/curly ’; throw 2.md',
          'A\tagent-skills/skills/token-usage/SKILL.md',
        ].sort(),
      );
      expect(git(w.top, 'log', '-p', `${start}..HEAD`)).not.toContain('CANARY');
      // Only refused files are left: they are listed, and no reminder nags.
      now = new Date(now.getTime() + 30 * DAY_MS);
      await view();
      now = new Date(now.getTime() + 30 * DAY_MS);
      expect(await view()).toMatchObject({
        files: 0,
        overdue: false,
        commands: [],
        leftOutTotal: 6,
      });
    },
  );

  it.skipIf(!hasGit)(
    'stay short enough for a console however many files wait',
    async () => {
      const w = world();
      for (let n = 0; n < 150; n++)
        put(
          path.join(
            w.skills,
            'skills',
            'big',
            `${'long-name-'.repeat(5)}${n}.md`,
          ),
          `${n}\n`,
        );
      const found = (await service(w).status()).uncommitted!;
      expect(found.files).toBeGreaterThan(150);
      expect(found.commands.length).toBeGreaterThan(2);
      for (const c of found.commands) expect(c.length).toBeLessThan(8_000);
      expect(found.commands.join('\n').split('149.md').length).toBe(3);
    },
  );
});

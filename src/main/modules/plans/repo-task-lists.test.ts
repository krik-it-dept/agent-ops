import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { collectOverview } from './collect';
import { planActionPath } from '../tasks/plan-actions';
import { defaultConfig } from '../settings/config';
import { SettingsStore } from '../settings/config-store';
import { parseConfig } from '../settings/config';
import { checkTaskList } from './repo-task-lists';

it('reads dated repository checklists without granting plan edits or deletion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ao-repo-task-list-'));
  try {
    const file = join(root, 'Task list.md');
    const source =
      '# Task list\n## 2026-12-16\n- ✅ Shipped\n- ⚠️ Review result\n- ⏸️ Paused item\n- [ ] Next task\n  - An indented note\n- Not started yet\n```md\n- ✅ Example only\n```\n';
    await writeFile(file, source);
    const entry = { path: file, label: 'Sample repo' };
    const missing = {
      path: join(root, 'missing', 'Task list.md'),
      label: 'Missing repo',
    };
    const store = new SettingsStore({ dataDir: root });
    await store.load();
    const saved = await store.update({ readOnlyTaskSources: [entry, missing] });
    expect(saved.ok).toBe(true);
    await store.load();
    expect(store.get().readOnlyTaskSources).toEqual([entry, missing]);
    const overview = await collectOverview({
      readOnlyTaskSources: store.get().readOnlyTaskSources ?? [],
    });
    expect(overview.diagnostics).toEqual([]);
    expect(overview.plans).toHaveLength(1);
    const plan = overview.plans[0]!;
    expect(plan).toMatchObject({
      source: 'repo-task-list',
      workspace: entry.label,
      file,
    });
    expect(plan.milestones.map((m) => m.title)).toEqual(['2026-12-16']);
    expect(plan.steps.map(({ status, line }) => ({ status, line }))).toEqual([
      { status: 'done', line: 3 },
      { status: 'partial', line: 4 },
      { status: 'waiting', line: 5 },
      { status: 'todo', line: 6 },
      { status: 'todo', line: 8 },
    ]);
    await expect(planActionPath(plan, defaultConfig())).rejects.toMatchObject({
      code: 'READ_ONLY',
    });
    expect(await readFile(file, 'utf8')).toBe(source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('refuses a task list through a directory link and a file over 4 MiB, and names why', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ao-task-list-safety-'));
  try {
    const real = join(root, 'actual');
    const link = join(root, 'link');
    await mkdir(real);
    await writeFile(join(real, 'Task list.md'), '- [x] One');
    await symlink(real, link, 'junction');
    await writeFile(join(root, 'Task list.md'), Buffer.alloc((4 << 20) + 1));
    await mkdir(join(root, 'mid'));
    const mid = join(root, 'mid', 'Task list.md');
    await writeFile(mid, `## 2026-12-17\n- ✅ Fits\n${' '.repeat(600 << 10)}`);
    const result = await collectOverview({
      readOnlyTaskSources: [
        { path: join(link, 'Task list.md'), label: 'Redirected' },
        { path: join(root, 'Task list.md'), label: 'Large' },
        { path: mid, label: 'Over the old 512 KiB cap' },
      ],
    });
    expect(result.plans.map((p) => p.workspace)).toEqual([
      'Over the old 512 KiB cap',
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(await checkTaskList(join(root, 'Task list.md'))).toEqual({
      problem: 'too-large',
    });
    expect(await checkTaskList(join(link, 'Task list.md'))).toEqual({
      problem: 'link',
    });
    expect(await checkTaskList(join(root, 'gone', 'Task list.md'))).toEqual({
      problem: 'missing',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('takes the plan state from the newest section, not from old blocked lines', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ao-repo-task-state-'));
  try {
    const file = join(root, 'Task list.md');
    await writeFile(
      file,
      '# Task list\n## 2026-12-16 New\n- ✅ Shipped\n- Next up\n## 2026-11-01 Old\n- ❌ Dropped long ago\n',
    );
    const overview = await collectOverview({
      readOnlyTaskSources: [{ path: file, label: 'Repo' }],
    });
    const plan = overview.plans[0]!;
    // Partly done newest section (one done, one not started): In progress.
    expect(plan.status).toBe('In progress');
    expect(plan.tone).toBe('doing');
    expect(plan.steps.map((s) => s.status)).toEqual([
      'done',
      'todo',
      'blocked',
    ]);
    await writeFile(file, '## 2026-12-16 New\n- ✅ Shipped\n');
    const done = await collectOverview({
      readOnlyTaskSources: [{ path: file, label: 'Repo' }],
    });
    expect(done.plans[0]!.status).toBe('Done');
    await writeFile(file, '## 2026-12-17 New\n- Next up\n');
    const fresh = await collectOverview({
      readOnlyTaskSources: [{ path: file, label: 'Repo' }],
    });
    expect(fresh.plans[0]).toMatchObject({
      status: 'Not started',
      tone: 'idle',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps the valid saved sources when one entry in config.json is bad', () => {
  const good = { path: 'C:\\Repo\\Task list.md', label: 'Repo' };
  const config = parseConfig(
    JSON.stringify({
      version: 1,
      readOnlyTaskSources: [good, { path: 'relative', label: 'Bad' }, good],
    }),
  );
  expect(config.readOnlyTaskSources).toEqual([good]);
});

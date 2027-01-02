import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import {
  createFixtureBridge,
  fixtureData,
  samplePlan,
} from './dev/fixture-bridge';
import { createClient } from './client';
import { LedgerProvider } from './store';
import { Overview } from './views/Overview';
import { WorkViews } from './views/WorkViews';
import { LIST_PAGE, TaskList, taskRowProps } from './views/TaskList';
import { defaultNavigation } from './preferences';
import { acceptSnapshot, filterTasks, taskRows, whenLabel } from './model';

// Synchronous work is budgeted in CPU milliseconds so runner contention
// does not charge time when Vitest's thread is off the CPU.
function threadCpuTimeMs() {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

// 400 plans with 21 steps each: 8,400 checklist tasks.
function largeLedger() {
  const data = fixtureData();
  data.snapshot.state.plans = Array.from({ length: 400 }, (_, i) => {
    const plan = samplePlan(`Plan ${i}`, `Workspace ${i % 40}`);
    plan.revision = String(i).padStart(64, '0');
    const base = plan.steps;
    plan.steps = Array.from({ length: 21 }, (_, n) => ({
      ...base[n % base.length]!,
      text: `Task ${n} of plan ${i}`,
      line: 100 + n,
      index: n,
    }));
    return plan;
  });
  return data;
}
function render(
  data: ReturnType<typeof largeLedger>,
  element: ReturnType<typeof createElement>,
) {
  return renderToStaticMarkup(
    createElement(LedgerProvider, {
      source: { client: createClient(createFixtureBridge()), fixture: true },
      initial: data,
      children: createElement(
        MemoryRouter,
        { initialEntries: ['/'] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: '/', element }),
        ),
      ),
    }),
  );
}
const list = (group: 'plan' | 'none') =>
  createElement(TaskList, {
    query: '',
    status: 'all',
    setStatus: () => undefined,
    clearQuery: () => undefined,
    navigation: { ...defaultNavigation(), group },
    setNavigation: () => undefined,
  });

describe('large ledgers', () => {
  it('bounds Board and Timeline work while retaining access to the remaining plans', () => {
    const data = largeLedger();
    for (const view of ['board', 'timeline'] as const) {
      const started = threadCpuTimeMs();
      const html = render(
        data,
        createElement(WorkViews, {
          view,
          navigation: defaultNavigation(),
          setNavigation: () => undefined,
          query: '',
          agent: '',
          clear: () => undefined,
        }),
      );
      // The plan count is shown once, under the view title in the shell.
      expect(html).not.toMatch(/\d+ plans/);
      expect(html).toContain('Show more plans');
      expect(
        view === 'board'
          ? html.match(/class="work-card/g)
          : html.match(/<tr>/g),
      ).toHaveLength(view === 'board' ? 100 : 101);
      expect(threadCpuTimeMs() - started).toBeLessThan(2000);
    }
  });
  it('renders one page of the List and offers the rest on request', () => {
    const data = largeLedger();
    for (const group of ['plan', 'none'] as const) {
      const started = threadCpuTimeMs();
      const html = render(data, list(group));
      const elapsed = threadCpuTimeMs() - started;
      const rows = html.match(/<tr>/g)?.length ?? 0;
      // Task rows plus at most one group header row per shown plan.
      expect(rows).toBeLessThanOrEqual(LIST_PAGE * 2);
      expect(html).toContain(`Showing ${LIST_PAGE} of 8400 tasks`);
      expect(html).toContain(`Show ${LIST_PAGE} more`);
      expect(html).toContain('8400 of 8400 tasks');
      // Before windowing this render took about 330 ms for 8,401 rows.
      expect(elapsed).toBeLessThan(1500);
    }
  });
  it('renders and searches an Overview of 400 plans', () => {
    const data = largeLedger();
    const started = threadCpuTimeMs();
    const all = render(
      data,
      createElement(Overview, { query: '', clear: () => undefined }),
    );
    const found = render(
      data,
      createElement(Overview, {
        query: 'task 20 of plan 399',
        clear: () => undefined,
      }),
    );
    // Three current work cards; the rest are behind Show more in a fixed frame.
    expect(all.match(/class="work-card/g)).toHaveLength(3);
    expect(all).not.toMatch(/of 400 plans/);
    expect(all).toContain('>400<');
    expect(found.match(/class="work-card/g)).toHaveLength(1);
    expect(found).toContain('Plan 399');
    expect(found).toContain('Clear filters');
    expect(threadCpuTimeMs() - started).toBeLessThan(2000);
  });
  it('keeps unchanged plans and filters thousands of tasks quickly', () => {
    const data = largeLedger();
    const first = acceptSnapshot(null, data.snapshot);
    const changed = structuredClone(data.snapshot);
    changed.generation += 1;
    changed.state.plans[7]!.revision = 'f'.repeat(64);
    const second = acceptSnapshot(first, changed);
    const kept = second.state.plans.filter(
      (p, i) => p === first.state.plans[i],
    ).length;
    expect(kept).toBe(399);
    const rows = taskRows(second.state.plans);
    const filters = {
      status: 'all' as const,
      work: '',
      plans: null,
      sort: null,
    };
    filterTasks(rows, { ...filters, query: 'plan 1' });
    const started = threadCpuTimeMs();
    for (const query of ['task 3', 'task 3 of plan 39', 'nothing here'])
      filterTasks(rows, { ...filters, query });
    expect(threadCpuTimeMs() - started).toBeLessThan(500);
  });
  it('re-renders only the plan whose runs changed among 400 plans with 50 runs each', () => {
    const data = largeLedger();
    const agents = ['Claude', 'Codex', 'Gemini', 'Cursor'];
    for (const plan of data.snapshot.state.plans)
      plan.runs = Array.from({ length: 50 }, (_, n) => {
        const step = plan.steps[n % plan.steps.length]!;
        const at = new Date(Date.UTC(2026, 10, 10, 0, n)).toISOString();
        return {
          runId: `${plan.name}-${n}`,
          agent: agents[n % agents.length]!,
          coordinator: 'Claude',
          role: 'executor' as const,
          event: n % 7 ? ('done' as const) : ('progress' as const),
          active: n === 49,
          startedAt: at,
          updatedAt: at,
          step: { line: step.line, text: step.text, milestone: step.milestone },
          result: `Result ${n} of ${plan.name}`,
        };
      });
    data.snapshot.activity = data.snapshot.state.plans.flatMap((plan) =>
      plan.runs!.slice(0, 2).map((run) => ({
        ts: run.updatedAt,
        project: plan.project,
        repo: plan.repo,
        plan: plan.name,
        actor: run.agent,
        kind: 'doing' as const,
        text: run.result,
      })),
    );
    let snapshot = acceptSnapshot(null, data.snapshot);
    const acceptanceTimes: number[] = [];
    // Warm up once, then time nine updates to different plans with unchanged file revisions.
    for (let i = 0; i < 10; i++) {
      // IPC delivers fresh objects for every plan, including unchanged plans.
      const next = structuredClone(data.snapshot);
      next.generation = snapshot.generation + 1;
      next.state.plans[i * 7]!.runs![0]!.result = `New report ${i}`;
      const previous = snapshot;
      const started = threadCpuTimeMs();
      snapshot = acceptSnapshot(previous, next);
      const elapsed = threadCpuTimeMs() - started;
      if (i > 0) acceptanceTimes.push(elapsed);
      expect(
        snapshot.state.plans.filter((p, n) => p !== previous.state.plans[n]),
      ).toHaveLength(1);
      data.snapshot = next;
    }
    const started = threadCpuTimeMs();
    const html = render(
      { ...data, snapshot },
      createElement(Overview, { query: '', clear: () => undefined }),
    );
    const rendered = threadCpuTimeMs() - started;
    expect(html).toContain('Agent workload');
    // The median keeps occasional GC work from dominating the budget.
    const medianAcceptance = acceptanceTimes.sort((a, b) => a - b)[
      Math.floor(acceptanceTimes.length / 2)
    ]!;
    expect(medianAcceptance).toBeLessThan(150);
    expect(rendered).toBeLessThan(2000);
  }, 30_000);
  it('passes unchanged List rows equal props when only the snapshot time and one run change', () => {
    const data = largeLedger();
    const first = acceptSnapshot(null, data.snapshot);
    const next = structuredClone(data.snapshot);
    next.generation += 1;
    next.now = new Date(Date.parse(next.now) + 90_000).toISOString();
    next.state.plans[3]!.runs = [
      {
        runId: 'r1',
        agent: 'Codex',
        coordinator: 'Claude',
        role: 'executor',
        event: 'progress',
        active: true,
        startedAt: next.now,
        updatedAt: next.now,
        step: null,
        result: 'Working',
      },
    ];
    const second = acceptSnapshot(first, next);
    expect(second.now).not.toBe(first.now);
    const before = taskRows(first.state.plans);
    const after = taskRows(second.state.plans);
    let rerendered = 0;
    before.forEach((row, i) => {
      const a = taskRowProps(row, first.now);
      const b = taskRowProps(after[i]!, second.now);
      // React.memo compares props shallowly.
      if (
        Object.keys(a).some(
          (k) => a[k as keyof typeof a] !== b[k as keyof typeof b],
        )
      )
        rerendered += 1;
    });
    // Only the 21 rows of the plan whose run changed re-render.
    expect(rerendered).toBe(21);
    // The day-level value gives the same label as the full time.
    const stamp = new Date(Date.parse(first.now) - 3_600_000).toISOString();
    expect(whenLabel(stamp, taskRowProps(before[0]!, first.now).today)).toBe(
      whenLabel(stamp, first.now),
    );
  });
});

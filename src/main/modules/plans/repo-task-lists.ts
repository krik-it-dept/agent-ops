import { basename, dirname } from 'node:path';
import { realKey } from '../../lib/safe-io/paths';
import {
  readTaskList,
  taskListId,
  taskListState,
  type TaskListSource,
} from '../../../../orca-plugin/src/task-lists';
import { parsePlan, type Plan } from './overview';

export {
  defaultTaskLists,
  checkTaskList,
  inspectTaskList,
  parseTaskListSources,
  readTaskListSources,
} from '../../../../orca-plugin/src/task-lists';
export const REPO_TASK_LIST_PROJECT = 'repo-task-lists';

const STATE_TONE: Record<
  ReturnType<typeof taskListState>,
  Pick<Plan, 'tone' | 'step'>
> = {
  Done: { tone: 'ok', step: 6 },
  Blocked: { tone: 'bad', step: -1 },
  'In progress': { tone: 'doing', step: -1 },
  'Partly done': { tone: 'pending', step: -1 },
  'Not started': { tone: 'idle', step: -1 },
};

export async function isRegisteredTaskList(
  file: string,
  sources: readonly TaskListSource[] = [],
) {
  if (!sources.length || basename(file).toLowerCase() !== 'task list.md')
    return false;
  const key = await realKey(file);
  for (const source of sources)
    if ((await realKey(source.path)) === key) return true;
  return false;
}

export async function readRepoTaskList(
  entry: TaskListSource,
  signal?: AbortSignal,
) {
  const file = await readTaskList(entry.path, signal);
  if ('problem' in file) return null;
  const plan = parsePlan(file.source, {
    project: REPO_TASK_LIST_PROJECT,
    projectName: 'Repository task lists',
    repo: taskListId(entry.path),
    workspace: entry.label,
    name: 'Task list',
    source: 'repo-task-list',
    root: dirname(entry.path),
    file: entry.path,
    mtime: new Date(file.modifiedAt),
  });
  plan.revision = file.revision;
  // The file is a log, newest section first: its state is the newest section's,
  // so a ❌ line from months ago does not keep the whole repository blocked.
  // The plugin uses the same taskListState rule.
  const status = taskListState(
    (plan.milestones[0]?.steps ?? plan.steps).map((s) => s.status),
  );
  Object.assign(plan, { status, ...STATE_TONE[status] });
  return plan;
}

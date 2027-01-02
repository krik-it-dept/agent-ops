import { useState } from 'react';
import type { TaskListProblem, TaskListSource } from '../../shared/contracts';
import { useLedger } from '../store';
import { useAction } from './hooks';

// The same words as the plugin (orca-plugin/src/task-lists.ts TASK_LIST_PROBLEM_TEXT);
// that module reads files, so the window keeps its own copy.
const PROBLEM_TEXT: Record<TaskListProblem, string> = {
  missing: 'Not found',
  'too-large': 'Too large (over 4 MiB): not shown',
  link: 'Not read: the path goes through a link',
  unreadable: 'Cannot be read',
};

export function TaskListSources() {
  const { settings, client, setSettings } = useLedger();
  const action = useAction();
  const [label, setLabel] = useState('');
  const [path, setPath] = useState('');
  if (!settings) return null;
  const sources = settings.readOnlyTaskSources ?? [];
  const locked = action.busy || !!settings.readOnly;
  async function save(next: TaskListSource[]) {
    await action.run(async () => {
      setSettings(await client.settings.set({ readOnlyTaskSources: next }));
      setLabel('');
      setPath('');
    });
  }
  const entries = sources.map(({ label, path }) => ({ label, path }));
  return (
    <section
      className="settings-card"
      aria-labelledby="repo-task-lists-heading"
    >
      <h3 id="repo-task-lists-heading">Repository task lists</h3>
      <p className="muted">
        Read-only Task list.md files in their original repositories.
      </p>
      {sources.length > 0 && (
        <ul className="repo-task-sources">
          {sources.map((source) => (
            <li key={source.path}>
              <div>
                <strong>{source.label}</strong>{' '}
                <span className="pill">Read-only</span>{' '}
                {source.status !== 'available' && (
                  <small
                    className={
                      source.status === 'missing' ? 'muted' : 'source-problem'
                    }
                  >
                    {PROBLEM_TEXT[source.status]}
                  </small>
                )}
                <code className="path">{source.path}</code>
              </div>
              <button
                type="button"
                disabled={locked}
                aria-label={`Remove ${source.label}`}
                onClick={() =>
                  void save(
                    entries.filter((entry) => entry.path !== source.path),
                  )
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="repo-task-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (!locked && label.trim() && path.trim())
            void save([...entries, { label: label.trim(), path: path.trim() }]);
        }}
      >
        <label>
          Source label
          <input
            value={label}
            maxLength={120}
            disabled={locked}
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        <label>
          Task list path
          <input
            value={path}
            maxLength={1024}
            disabled={locked}
            onChange={(event) => setPath(event.target.value)}
          />
        </label>
        <button
          type="submit"
          disabled={locked || !label.trim() || !path.trim()}
        >
          Add source
        </button>
      </form>
      {action.error && <p role="alert">{action.error}</p>}
    </section>
  );
}

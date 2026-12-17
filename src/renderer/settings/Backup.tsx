import { useCallback, useEffect, useState } from 'react';
import type {
  BackupPushState,
  BackupRun,
  BackupStatus,
} from '../../shared/contracts';
import { whenLabel } from '../model';
import { useLedger } from '../store';

const PUSH_LABEL: Record<BackupPushState, string> = {
  pushed: 'Pushed',
  refused: 'Refused',
  failed: 'Failed',
  nothing: 'Nothing to push',
  skipped: 'Not pushed',
};
const sentence = (text: string) =>
  text ? text[0]!.toUpperCase() + text.slice(1) : text;
const message = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;

function LastRun({ run, now }: { run: BackupRun; now: string }) {
  const stats: [string, number, string][] = [
    [
      'Copied',
      run.copied,
      `From ${run.bots} bot ${run.bots === 1 ? 'folder' : 'folders'}`,
    ],
    ['Unchanged', run.unchanged, 'Already backed up'],
    [
      'Skipped',
      run.skippedTotal,
      run.skippedTotal ? 'Not copied or committed' : 'Nothing left out',
    ],
    [
      'Committed',
      run.committedFiles,
      run.commit ? `Commit ${run.commit.slice(0, 7)}` : 'No commit',
    ],
  ];
  return (
    <section className="backup-last" aria-label="Last backup">
      <div className="card-heading backup-last-head">
        <h3>Last run</h3>
        <span className="pill">
          {run.trigger === 'daily' ? 'Daily' : 'Back up now'}
        </span>
        <small className="muted">
          {whenLabel(run.startedAt, now)}
          {run.finishedAt &&
            ` · took ${Math.max(
              1,
              Math.round(
                (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000,
              ),
            )} s`}
        </small>
      </div>
      {run.error && (
        <p className="session-error" role="alert">
          {run.error}
        </p>
      )}
      <div className="summary-stats backup-stats">
        {stats.map(([label, value, hint]) => (
          <div className="summary-stat" key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
            <small className="muted">{hint}</small>
          </div>
        ))}
      </div>
      <dl className="backup-facts">
        <dt>Commit</dt>
        <dd>
          {run.commit ? (
            <>
              <code>{run.commit.slice(0, 12)}</code> · {run.committedFiles}{' '}
              {run.committedFiles === 1 ? 'file' : 'files'} in agent-skills
            </>
          ) : run.error ? (
            'No commit: the run stopped first.'
          ) : (
            'No commit: nothing changed since the last backup.'
          )}
          {run.removed > 0 && (
            <span className="muted">
              {' '}
              · {run.removed} old {run.removed === 1 ? 'copy' : 'copies'}{' '}
              removed
            </span>
          )}
        </dd>
        <dt>Push</dt>
        <dd>
          <span className={`pill backup-push backup-push-${run.push}`}>
            {PUSH_LABEL[run.push]}
          </span>{' '}
          {run.pushMessage}
        </dd>
      </dl>
      {run.skippedTotal > 0 && (
        <div className="backup-skipped">
          <h4>
            Skipped files
            {run.skippedTotal > run.skipped.length &&
              ` (first ${run.skipped.length} of ${run.skippedTotal})`}
          </h4>
          <div className="catalog-table-wrap">
            <table className="catalog-table backup-table">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Why</th>
                </tr>
              </thead>
              <tbody>
                {run.skipped.map((s) => (
                  <tr key={s.path + s.reason}>
                    <td className="catalog-path">{s.path}</td>
                    <td>
                      <span
                        className={`pill catalog-flag${s.reason === 'possible secret' ? ' catalog-flag-warn' : ''}`}
                      >
                        {sentence(s.reason)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

/** Settings > Backup: the last run and a "Back up now" button. */
export function Backup() {
  const { client } = useLedger();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const load = useCallback(() => {
    client.backup
      .get({})
      .then((value) => {
        setStatus(value);
        setError('');
      })
      .catch((e: unknown) =>
        setError(message(e, 'The backup status could not be read.')),
      );
  }, [client]);
  useEffect(() => {
    load();
    return client.backup.onChanged(load);
  }, [client, load]);
  if (!status)
    return error ? (
      <p role="alert">{error}</p>
    ) : (
      <p role="status">Loading backup…</p>
    );
  const now = new Date().toISOString();
  const running = status.running || starting;
  return (
    <section className="backup-view">
      <p>
        A backup copies each bot&apos;s SOUL.md, MEMORY.md and memory folder
        into the agent-skills folder and commits that folder only. It then
        pushes the checked-out branch, with any other commits on it that are not
        pushed yet, and only when GitHub says your repository is private. Your
        repository&apos;s git hooks do not run. Keys, .env and settings files,
        inboxes, tools and transcripts are never copied, and any file that looks
        like it holds a secret is skipped.
      </p>
      {!status.available && (
        <section className="banner warning-banner" role="status">
          <span>{status.reason}</span>
        </section>
      )}
      <section className="settings-card">
        <h3>Daily backup</h3>
        <div className="setting-row">
          <span>
            <strong>Back up now</strong>
            <small>
              {status.daily
                ? 'Also runs once a day while Agent Ops is open.'
                : 'The daily run is on in the installed app only.'}
              {status.nextRunAt &&
                (Date.parse(status.nextRunAt) <= Date.now()
                  ? ' The daily run is due and starts within 30 minutes.'
                  : ` Next daily run ${whenLabel(status.nextRunAt, now)}.`)}
            </small>
          </span>
          <button
            type="button"
            className="primary"
            disabled={!status.available || running}
            onClick={() => {
              setStarting(true);
              setError('');
              client.backup
                .run({})
                .then(setStatus)
                .catch((e: unknown) =>
                  setError(message(e, 'The backup could not start.')),
                )
                .finally(() => setStarting(false));
            }}
          >
            {running ? 'Backing up…' : 'Back up now'}
          </button>
        </div>
        <dl className="backup-facts backup-folders">
          <dt>Agent data folder</dt>
          <dd className="catalog-path">{status.folder || 'Not set'}</dd>
          <dt>Bot folders</dt>
          <dd className="catalog-path">{status.botsFolder || 'Not set'}</dd>
        </dl>
        {running && (
          <p role="status" className="muted">
            Backing up. This page updates when the run ends.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
      {status.lastRun ? (
        <LastRun run={status.lastRun} now={now} />
      ) : (
        <div className="empty">
          <h2>No backup yet</h2>
          <p>Press Back up now, or wait for the daily run.</p>
        </div>
      )}
    </section>
  );
}

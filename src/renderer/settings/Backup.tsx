import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  BackupCheck,
  BackupConfirm,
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
          ) : run.push === 'nothing' ? (
            'No commit: nothing changed since the last backup.'
          ) : (
            'No commit: nothing reached GitHub.'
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
                      {s.keptCopy && (
                        <small className="muted">
                          {' '}
                          Not deleted: the last good copy is kept and may be out
                          of date. Reword the file to back it up again.
                        </small>
                      )}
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

const yesNo = (value: boolean | null) =>
  value === null ? 'Unknown' : value ? 'Yes' : 'No';

/**
 * The backup repository: the only place a backup goes. Sign in
 * opens gh's own sign-in window; Agent Ops never sees or stores the token.
 */
function BackupRepository({
  status,
  onSaved,
}: {
  status: BackupStatus;
  onSaved(status: BackupStatus): void;
}) {
  const { client } = useLedger();
  const target = status.target;
  const [repo, setRepo] = useState(target.repo);
  const [branch, setBranch] = useState(target.branch);
  const [signInAs, setSignInAs] = useState(target.signInAs);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [check, setCheck] = useState<BackupCheck | null>(null);
  useEffect(() => {
    setRepo(target.repo);
    setBranch(target.branch);
    setSignInAs(target.signInAs);
  }, [target.repo, target.branch, target.signInAs]);
  const changed =
    repo.trim() !== target.repo ||
    branch.trim() !== target.branch ||
    signInAs.trim() !== target.signInAs;
  const locked = !target.editable || busy !== '';
  const act = <T,>(
    name: string,
    work: () => Promise<T>,
    done: (value: T) => void,
  ) => {
    setBusy(name);
    setError('');
    setNote('');
    work()
      .then(done)
      .catch((e: unknown) => setError(message(e, `${name} failed.`)))
      .finally(() => setBusy(''));
  };
  return (
    <section className="settings-card">
      <h3>Backup repository</h3>
      <p className="muted">
        {target.repo
          ? `Every backup goes to github.com/${target.repo}, branch ${target.branch || target.defaultBranch}, as GitHub account ${target.account}, and nowhere else.`
          : 'Not set, so nothing is backed up. Set a private repository here.'}
      </p>
      <form
        className="repo-task-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (locked) return;
          act(
            'Save',
            () =>
              client.backup.setTarget({
                repo: repo.trim(),
                branch: branch.trim(),
                signInAs: signInAs.trim(),
              }),
            (next) => {
              setCheck(null);
              setNote(
                next.target.repo
                  ? 'Saved. Click Check to see that the backup can push.'
                  : 'Cleared. Nothing is backed up until you set a repository.',
              );
              onSaved(next);
            },
          );
        }}
      >
        <label>
          Repository (owner/name or https://github.com/owner/name)
          <input
            value={repo}
            maxLength={300}
            disabled={locked}
            placeholder={target.suggested || 'owner/name'}
            spellCheck={false}
            onChange={(event) => setRepo(event.target.value)}
          />
        </label>
        <label>
          Branch used only for the backup (empty: {target.defaultBranch})
          <input
            value={branch}
            maxLength={200}
            disabled={locked}
            spellCheck={false}
            onChange={(event) => setBranch(event.target.value)}
          />
        </label>
        <label>
          Sign in as (only for a repository owned by an organization)
          <input
            value={signInAs}
            maxLength={39}
            disabled={locked}
            spellCheck={false}
            onChange={(event) => setSignInAs(event.target.value)}
          />
        </label>
        <button type="submit" disabled={locked || !changed}>
          {busy === 'Save' ? 'Saving…' : 'Save'}
        </button>
        {!target.repo && target.suggested && !repo && (
          <button
            type="button"
            disabled={locked}
            onClick={() => setRepo(target.suggested)}
          >
            Use origin ({target.suggested})
          </button>
        )}
      </form>
      <div className="setting-row">
        <span>
          <strong>Sign in</strong>
          <small>
            Opens a GitHub CLI window. Sign in in the browser
            {target.account ? ` as ${target.account}` : ''}. Agent Ops never
            sees or keeps the token. If gh makes that account its active one,
            the account that was active before is made active again.
          </small>
        </span>
        <button
          type="button"
          disabled={locked}
          onClick={() =>
            act(
              'Sign in',
              () => client.backup.signIn({}),
              (result) => setNote(result.message),
            )
          }
        >
          {busy === 'Sign in' ? 'Waiting for the sign-in…' : 'Sign in'}
        </button>
      </div>
      <div className="setting-row">
        <span>
          <strong>Check</strong>
          <small>
            Asks GitHub, as {target.account || 'the pushing account'}, whether
            the repository exists, is private and may be pushed to.
          </small>
        </span>
        <button
          type="button"
          disabled={locked || !target.repo}
          onClick={() =>
            act(
              'Check',
              () => client.backup.check({}),
              (result) => setCheck(result),
            )
          }
        >
          {busy === 'Check' ? 'Checking…' : 'Check'}
        </button>
      </div>
      {check && (
        <dl className="backup-facts" aria-label="Backup repository check">
          <dt>Signed in</dt>
          <dd>
            {check.signedIn ? 'Yes' : 'No'} ({check.account})
          </dd>
          <dt>Repository found</dt>
          <dd>{yesNo(check.repoFound)}</dd>
          <dt>Private</dt>
          <dd>{yesNo(check.private)}</dd>
          <dt>Push access</dt>
          <dd>{yesNo(check.push)}</dd>
          <dt>Result</dt>
          <dd>{check.message}</dd>
        </dl>
      )}
      {note && (
        <p role="status" className="muted">
          {note}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

/** Shown while the newest backup is not on GitHub: why, since when, and the next try. */
function BackupProblem({
  status,
  link = false,
}: {
  status: BackupStatus;
  link?: boolean;
}) {
  if (!status.problem) return null;
  const now = new Date().toISOString();
  const last = status.lastRun?.lastReachedAt;
  return (
    <section className="banner warning-banner backup-problem" role="status">
      <div>
        <strong>
          The backup did not reach GitHub.{' '}
          {last
            ? `Last good backup: ${whenLabel(last, now)}.`
            : 'No good backup yet.'}
        </strong>
        <p>{status.problem}</p>
        {status.nextRunAt && (
          <p>
            Agent Ops tries again{' '}
            {Date.parse(status.nextRunAt) <= Date.now()
              ? 'within 30 minutes'
              : `after ${whenLabel(status.nextRunAt, now)}`}
            .
          </p>
        )}
      </div>
      {link && <Link to="/settings/backup">Open Backup</Link>}
    </section>
  );
}

/** A calm reminder on Today; the commands are in Settings > Backup. */
function CommitReminder({ status }: { status: BackupStatus }) {
  const waiting = status.uncommitted;
  if (!waiting?.overdue) return null;
  return (
    <section className="banner backup-reminder" role="note">
      <span>
        agent-skills has {waiting.files}{' '}
        {waiting.files === 1 ? 'change' : 'changes'} waiting to be committed
        since {whenLabel(waiting.since, new Date().toISOString())}. Backups go
        on as usual.
      </span>
      <Link to="/settings/backup">See how</Link>
    </section>
  );
}

/**
 * How the owner commits agent-skills. The backup does not commit to the
 * owner's branch and the app never commits for them. The commands name only
 * files the backup would take; the others are listed with the reason.
 */
function CommitCard({ status }: { status: BackupStatus }) {
  const waiting = status.uncommitted;
  if (!waiting) return null;
  const { files, leftOut, leftOutTotal } = waiting;
  return (
    <section className="settings-card backup-commit">
      <h3>Commit agent-skills</h3>
      {files > 0 ? (
        <>
          <p>
            {files} {files === 1 ? 'file is' : 'files are'} waiting to be
            committed, since{' '}
            {whenLabel(waiting.since, new Date().toISOString())}. Backups go on
            as usual, but git may refuse a pull or merge until you commit. Agent
            Ops never commits for you: click the commands to select them all,
            copy them and run them in PowerShell.
          </p>
          <pre className="backup-commands" tabIndex={0}>
            {waiting.commands.join('\n')}
          </pre>
        </>
      ) : (
        <p>Nothing here is safe to commit as it is.</p>
      )}
      {leftOutTotal > 0 && (
        <>
          <h4>
            Left out of the commands: {leftOutTotal}{' '}
            {leftOutTotal === 1 ? 'file' : 'files'}
          </h4>
          <p className="muted">
            The backup refuses these too. Look at each one before you commit it
            yourself. A possible secret must be removed from the file first.
          </p>
          <ul className="backup-confirm-files" tabIndex={0}>
            {leftOut.map((s) => (
              <li key={s.path}>
                <span className="catalog-path">{s.path}</span>{' '}
                <span
                  className={`pill catalog-flag${s.reason === 'possible secret' ? ' catalog-flag-warn' : ''}`}
                >
                  {sentence(s.reason)}
                </span>
              </li>
            ))}
          </ul>
          {leftOutTotal > leftOut.length && (
            <p className="muted">And {leftOutTotal - leftOut.length} more.</p>
          )}
        </>
      )}
    </section>
  );
}

/** What the owner must say yes to before the backup goes on. */
function ConfirmBackup({
  confirm,
  running,
  onStarted,
}: {
  confirm: BackupConfirm;
  running: boolean;
  onStarted(status: BackupStatus): void;
}) {
  const { client } = useLedger();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remove = confirm.kind === 'remove';
  return (
    <section className="settings-card backup-confirm">
      <h3>
        {remove
          ? `Remove ${confirm.total} ${confirm.total === 1 ? 'entry' : 'entries'} from the backup?`
          : 'Start a new backup branch?'}
      </h3>
      <p>
        {remove
          ? 'This PC no longer has the files or log lines below. If you did not delete them, restore them first and click Back up now. If you did, remove them from the newest backup here. Older backups on the branch keep them.'
          : 'The branch was deleted from GitHub. A new one starts with one backup, and the older days are not on GitHub any more. This PC keeps their history in its own repository.'}
      </p>
      {remove && (
        <>
          <ul className="backup-confirm-files" tabIndex={0}>
            {confirm.files.map((file) => (
              <li className="catalog-path" key={file}>
                {file}
                {confirm.lines
                  ?.filter((l) => file.startsWith(`${l.file} (`))
                  .map((l) => (
                    <pre key={l.file}>
                      {l.lines.join('\n')}
                      {l.total > l.lines.length &&
                        `\nand ${l.total - l.lines.length} more lines`}
                    </pre>
                  ))}
              </li>
            ))}
          </ul>
          {confirm.total > confirm.files.length && (
            <p className="muted">
              And {confirm.total - confirm.files.length} more.
            </p>
          )}
        </>
      )}
      <button
        type="button"
        disabled={busy || running}
        onClick={() => {
          setBusy(true);
          setError('');
          client.backup
            .confirm({ id: confirm.id })
            .then(onStarted)
            .catch((e: unknown) =>
              setError(message(e, 'The backup could not start.')),
            )
            .finally(() => setBusy(false));
        }}
      >
        {remove ? 'Remove from the backup' : 'Start a new backup branch'}
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

/**
 * The same notice above every page but Settings > Backup, which has its own.
 * The reminder to commit shows on Today only.
 */
export function BackupNotice({ today = false }: { today?: boolean }) {
  const { client } = useLedger();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  useEffect(() => {
    const load = () =>
      void client.backup
        .get({})
        .then(setStatus)
        // Settings > Backup says why the status cannot be read.
        .catch(() => {});
    load();
    return client.backup.onChanged(load);
  }, [client]);
  return (
    status && (
      <>
        <BackupProblem status={status} link />
        {today && <CommitReminder status={status} />}
      </>
    )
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
        A backup saves the agent-skills folder and each bot&apos;s SOUL.md,
        MEMORY.md and memory folder as one commit on a branch of its own, and
        pushes that branch to the backup repository below, only when GitHub says
        it is private. It never force pushes. Your own branches, commits, staged
        changes and files are never changed, and your commits are never pushed.
        Keys, .env and settings files, inboxes, tools and transcripts are never
        copied, and any file that looks like it holds a secret is skipped.
      </p>
      {!status.available && (
        <section className="banner warning-banner" role="status">
          <span>{status.reason}</span>
        </section>
      )}
      <BackupProblem status={status} />
      {status.lastRun?.confirm && (
        <ConfirmBackup
          confirm={status.lastRun.confirm}
          running={running}
          onStarted={setStatus}
        />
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
                !status.problem &&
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
      <CommitCard status={status} />
      <BackupRepository status={status} onSaved={setStatus} />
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

import {
  DataTable,
  RecordFields,
  useViewLayout,
} from '../components/ViewLayout';
import type { ViewLayout } from '../../shared/contracts';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  CAUSE_HELP,
  type BotWeekMetrics,
  type ScorecardCause,
  type ScorecardExample,
  type ScorecardFix,
  type ScorecardResponse,
  type ScorecardRow,
} from '../../shared/contracts';
import { Modal } from '../components/ui';
import { whenLabel } from '../model';
import { useLedger } from '../store';
import { BotReadNote } from './Bots';

const message = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;
const causeLabel = (cause: string) =>
  cause.charAt(0).toUpperCase() + cause.slice(1).replace(/-/g, ' ');
const botLabel = (b: { id: string; name: string }) =>
  b.name || (b.id ? `Bot ${b.id.slice(0, 8)}` : 'No bot');
const pct = (n: number | null) => (n === null ? '–' : `${Math.round(n)}%`);
const hours = (n: number | null) =>
  n === null ? '–' : n < 1 ? `${Math.round(n * 60)} min` : `${n} h`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "Mon 14 Dec – Sun 20 Dec" in the owner's local time. */
function weekDates(start: string, end: string): string {
  const f = (d: Date) =>
    d.toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
  return `${f(new Date(start))} – ${f(new Date(Date.parse(end) - 1))}`;
}

/** The ruleRef the approve form starts with: the agent's own, or one from the cause. */
export function suggestedRuleRef(example: ScorecardExample, cause: string) {
  return example.ruleRef || `rules/${cause}.md`;
}

function Trend({
  now,
  before,
  better,
  format = String,
}: {
  now: number | null;
  before: number | null;
  /** Which way is good; none for counts that are neither. */
  better?: 'up' | 'down' | undefined;
  format?: (n: number | null) => string;
}) {
  const delta = now !== null && before !== null ? now - before : null;
  const tone =
    !better || !delta
      ? ''
      : delta > 0 === (better === 'up')
        ? ' trend-good'
        : ' trend-bad';
  return (
    <small className={`scorecard-trend${tone}`}>
      {delta ? (delta > 0 ? '▲ ' : '▼ ') : ''}last week {format(before)}
    </small>
  );
}

function Cell({
  label,
  now,
  before,
  better,
  format = String,
  extra,
}: {
  label: string;
  now: number | null;
  before: number | null;
  better?: 'up' | 'down';
  format?: (n: number | null) => string;
  extra?: string;
}) {
  return (
    <td data-metric={label}>
      <strong>{format(now)}</strong>
      <Trend now={now} before={before} better={better} format={format} />
      {extra && <small className="scorecard-logged">{extra}</small>}
    </td>
  );
}

function Badge({ row }: { row: ScorecardRow }) {
  const ready = row.readiness.state === 'ready';
  return (
    <span
      className={`pill readiness-badge ${ready ? 'readiness-ready' : 'readiness-stabilize'}`}
      title={
        ready
          ? `Ready for more over ${row.readiness.weeks.join(' and ')}.`
          : row.readiness.reasons.join(' ')
      }
    >
      {ready ? 'Ready for more' : 'Stabilize first'}
    </span>
  );
}

function BotRow({ row }: { row: ScorecardRow }) {
  const w = row.week;
  const p = row.previous;
  const logged = `${plural(w.mistakesLogged, 'mistake')} logged`;
  return (
    <tr data-bot={row.bot.id || row.bot.name}>
      <th scope="row">
        <span className="scorecard-bot">
          {row.inOrca && row.bot.id ? (
            <Link to={`/bots/${row.bot.id}`}>{botLabel(row.bot)}</Link>
          ) : (
            botLabel(row.bot)
          )}
          {!row.inOrca && <small className="muted"> not in Orca</small>}
        </span>
        <BotReadNote bot={row} counts />
        {!row.server && <Badge row={row} />}
        {!row.server && row.readiness.state === 'stabilize' && (
          <small className="readiness-reason">
            {row.readiness.reasons[0]}
            {row.readiness.reasons.length > 1 &&
              ` (+${row.readiness.reasons.length - 1} more)`}
          </small>
        )}
      </th>
      <Cell
        label="Done"
        now={w.done}
        before={p.done}
        better="up"
        extra={`${w.canceled} canceled · ${w.opened} opened${
          w.journalDone !== null && w.journalDone !== w.done
            ? ` · journal says ${w.journalDone}`
            : ''
        }`}
      />
      <Cell
        label="Median cycle"
        now={w.medianCycleHours}
        before={p.medianCycleHours}
        better="down"
        format={hours}
      />
      <td data-metric="Needed you">
        <strong>{plural(w.needsYouTimes, 'time')}</strong>
        <small className="scorecard-trend">
          {hours(w.needsYouHours)} waiting · last week{' '}
          {plural(p.needsYouTimes, 'time')}
        </small>
      </td>
      <Cell
        label="Right first time"
        now={w.rightFirstTime}
        before={p.rightFirstTime}
        better="up"
        format={pct}
        extra={`${logged} · ${plural(w.workerFailures, 'worker failure')} (last week ${p.workerFailures})`}
      />
      <Cell
        label="Proof"
        now={w.proofRate}
        before={p.proofRate}
        better="up"
        format={pct}
        extra={
          w.unproven.length
            ? `${logged} · no proof: ${w.unproven.map((n) => `#${n}`).join(', ')}`
            : logged
        }
      />
      <Cell
        label="Redone"
        now={w.redone}
        before={p.redone}
        better="down"
        extra={logged}
      />
    </tr>
  );
}

function ApproveDialog({
  example,
  cause,
  bot,
  close,
  approved,
}: {
  example: ScorecardExample;
  cause: string;
  bot: string;
  close(): void;
  approved(fix: ScorecardFix): void;
}) {
  const { client } = useLedger();
  const [ruleRef, setRuleRef] = useState(suggestedRuleRef(example, cause));
  const [rule, setRule] = useState(example.rule);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    client.scorecard
      .approveFix({
        mistake: example.id,
        ruleRef: ruleRef.trim(),
        rule: rule.trim(),
      })
      .then(approved)
      .catch((err: unknown) => setError(message(err, 'The fix was not saved.')))
      .finally(() => setBusy(false));
  };
  return (
    <Modal title="Approve a fix" close={close} busy={busy}>
      <form
        className="approve-fix"
        onSubmit={submit}
        aria-label="Approve a fix"
      >
        <p className="muted">
          {bot} · {causeLabel(cause)}
          {example.item && ` · item ${example.item}`}
        </p>
        <p className="approve-what">{example.what}</p>
        <label>
          Rule or skill
          <input
            data-initial-focus
            value={ruleRef}
            maxLength={200}
            placeholder="rules/verify-before-done.md or skill:name"
            onChange={(e) => setRuleRef(e.target.value)}
          />
        </label>
        <label>
          Rule the bot should follow
          <textarea
            required
            maxLength={1000}
            value={rule}
            onChange={(e) => setRule(e.target.value)}
          />
        </label>
        <p className="muted">
          Agent Ops writes a draft to the drafts folder and records the approval
          in the mistake log. It sends nothing: copy the message for the bot
          afterwards.
        </p>
        {error && (
          <p className="session-error" role="alert">
            {error}
          </p>
        )}
        <div className="approve-actions">
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || !rule.trim() || !ruleRef.trim()}
          >
            Approve fix
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Causes({
  rows,
  fixes,
  approve,
  layout,
}: {
  layout: ViewLayout;
  rows: ScorecardRow[];
  fixes: ScorecardFix[];
  approve(row: ScorecardRow, cause: ScorecardCause, e: ScorecardExample): void;
}) {
  const withCauses = rows.filter((r) => r.week.topCauses.length);
  if (!withCauses.length)
    return (
      <p className="muted">
        No mistakes logged this week. Missing logs look the same as no mistakes,
        so check that agents log them.
      </p>
    );
  const causes = (row: ScorecardRow) => (
    <ol>
      {row.week.topCauses.map((c) => (
        <li key={c.cause} data-cause={c.cause}>
          <span title={CAUSE_HELP[c.cause]}>
            <strong>{causeLabel(c.cause)}</strong>{' '}
            <small className="muted">{c.count}</small>
          </span>
          <ul>
            {c.examples.map((e) => {
              const fix = fixes.find((f) => f.mistake === e.id);
              return (
                <li key={e.id} data-mistake={e.id}>
                  <span>
                    {e.what}
                    {e.item && <small className="muted"> {e.item}</small>}
                  </span>
                  {fix || e.fixApproved ? (
                    <span className="pill fix-state fix-approved">
                      {fix?.applied ? 'Fix applied' : 'Fix approved'}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => approve(row, c, e)}
                    >
                      Approve a fix
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ol>
  );
  if (layout === 'table')
    return (
      <DataTable
        items={withCauses}
        label="Mistake causes"
        columns={[
          { label: 'Bot', sort: (row) => botLabel(row.bot) },
          { label: 'Mistakes logged', sort: (row) => row.week.mistakesLogged },
          { label: 'Causes and examples' },
        ]}
        row={(row) => (
          <RecordFields
            layout="table"
            key={row.bot.id || row.bot.name}
            labels={['Bot', 'Mistakes logged', 'Causes and examples']}
            fields={[botLabel(row.bot), row.week.mistakesLogged, causes(row)]}
          />
        )}
      />
    );
  return (
    <div className="scorecard-causes">
      {withCauses.map((row) => (
        <article
          className="work-card scorecard-cause-card"
          key={row.bot.id || row.bot.name}
        >
          <div className="card-heading">
            <strong>{botLabel(row.bot)}</strong>
            <small className="muted">
              {plural(row.week.mistakesLogged, 'mistake')} logged
            </small>
          </div>
          {causes(row)}
        </article>
      ))}
    </div>
  );
}

function Fixes({
  fixes,
  now,
  copy,
}: {
  fixes: ScorecardFix[];
  now: string;
  copy(fix: ScorecardFix): void;
}) {
  if (!fixes.length)
    return (
      <p className="muted">
        No fixes approved yet. Approve one from a cause above.
      </p>
    );
  return (
    <div className="catalog-table-wrap">
      <table className="catalog-table scorecard-fixes">
        <thead>
          <tr>
            <th>Rule</th>
            <th>Bot</th>
            <th>Mistake</th>
            <th>Approved</th>
            <th>State</th>
            <th>Message</th>
          </tr>
        </thead>
        <tbody>
          {fixes.map((f) => (
            <tr key={f.id} data-fix={f.id}>
              <td>
                <code>{f.ruleRef}</code>
                <div className="scorecard-rule">{f.rule}</div>
                <small className="muted catalog-path" title={f.draft}>
                  Draft: {f.draft}
                </small>
              </td>
              <td>{botLabel(f.bot)}</td>
              <td>
                {causeLabel(f.cause)}
                {f.item && <small className="muted"> {f.item}</small>}
              </td>
              <td>{whenLabel(f.at, now)}</td>
              <td>
                <span
                  className={`pill fix-state ${f.applied ? 'fix-applied' : 'fix-waiting'}`}
                  title={
                    f.applied
                      ? `In Rules & skills since ${whenLabel(f.appliedAt, now) || 'the approval'}.`
                      : 'Not in Rules & skills yet, or not changed since the approval.'
                  }
                >
                  {f.applied ? 'Applied' : 'Waiting for the bot'}
                </span>
                {f.appliedWhere && (
                  <small className="muted fix-where">
                    Found in {f.appliedWhere}, not agent-skills
                  </small>
                )}
              </td>
              <td>
                <button type="button" onClick={() => copy(f)}>
                  Copy message for bot
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const sum = (rows: ScorecardRow[], pick: (m: BotWeekMetrics) => number) =>
  rows.reduce((n, r) => n + pick(r.week), 0);

export function Scorecard() {
  const { layout, switcher } = useViewLayout('scorecard');
  const { client } = useLedger();
  const navigate = useNavigate();
  const { week = '' } = useParams();
  const [data, setData] = useState<ScorecardResponse | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [approving, setApproving] = useState<{
    row: ScorecardRow;
    cause: ScorecardCause;
    example: ScorecardExample;
  } | null>(null);
  const load = useCallback(() => {
    setBusy(true);
    client.scorecard
      .get(week ? { week } : {})
      .then((value) => {
        setData(value);
        setError('');
      })
      .catch((e: unknown) =>
        setError(message(e, 'The scorecard could not be read.')),
      )
      .finally(() => setBusy(false));
  }, [client, week]);
  useEffect(() => {
    load();
    // New mistakes, proofs or an Orca read change the numbers.
    const offMistakes = client.mistakes.onChanged(load);
    const offBots = client.bots.onChanged(load);
    return () => {
      offMistakes();
      offBots();
    };
  }, [client, load]);
  const copy = (fix: ScorecardFix) => {
    client.scorecard
      .copyMessage({ id: fix.id })
      .then(() =>
        setNotice(
          `Message for ${botLabel(fix.bot)} copied. Paste it to the bot yourself; Agent Ops sends nothing.`,
        ),
      )
      .catch((e: unknown) => setError(message(e, 'It was not copied.')));
  };
  const now = data?.generatedAt ?? new Date().toISOString();
  const rows = data?.rows ?? [];
  // Bots on other servers have no task numbers here, so no readiness.
  const counted = rows.filter((r) => !r.server);
  const done = sum(rows, (m) => m.done);
  const stats: [string, string, string][] = data
    ? [
        [
          'Ready for more',
          `${counted.filter((r) => r.readiness.state === 'ready').length} of ${counted.length}`,
          `Over ${data.readinessWeeks.join(' and ')}`,
        ],
        [
          'Done',
          String(done),
          `Last week ${rows.reduce((n, r) => n + r.previous.done, 0)}`,
        ],
        [
          'Right first time',
          done
            ? pct((sum(rows, (m) => m.rightFirstTimeCount) / done) * 100)
            : '–',
          `${plural(
            sum(rows, (m) => m.mistakesLogged),
            'mistake',
          )} logged`,
        ],
        [
          'Closed with proof',
          done ? pct((sum(rows, (m) => m.proven) / done) * 100) : '–',
          `${plural(
            sum(rows, (m) => m.mistakesLogged),
            'mistake',
          )} logged`,
        ],
      ]
    : [];
  return (
    <section className="scorecard-view" aria-label="Scorecard">
      {switcher}
      <div className="sessions-head bots-head">
        <p className="muted">
          Each bot this week next to last week, from Orca items and the mistake
          and proof logs. Calendar weeks start Monday.
          {data && (
            <>
              {' '}
              {data.week.id}: {weekDates(data.week.start, data.week.end)}
              {data.week.frozen
                ? ' · frozen'
                : data.week.complete
                  ? ' · not final'
                  : ' · in progress'}
              .
            </>
          )}
        </p>
        <div className="scorecard-controls">
          <select
            aria-label="Week"
            value={data?.week.id ?? week}
            onChange={(e) =>
              navigate(
                e.target.value === data?.weeks[0]
                  ? '/scorecard'
                  : `/scorecard/${e.target.value}`,
              )
            }
          >
            {(data?.weeks ?? []).map((id, i) => (
              <option key={id} value={id}>
                {i === 0
                  ? `This week (${id})`
                  : i === 1
                    ? `Last week (${id})`
                    : id}
              </option>
            ))}
          </select>
          <button type="button" onClick={load} disabled={busy}>
            {busy ? 'Reading…' : 'Read again'}
          </button>
        </div>
      </div>
      {stats.length > 0 && (
        <div className="summary-stats scorecard-stats">
          {stats.map(([label, value, hint]) => (
            <div className="summary-stat" key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
              <small className="muted">{hint}</small>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p className="session-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <section className="banner result-banner" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')}>
            Dismiss
          </button>
        </section>
      )}
      {data?.problems.map((p) => (
        <section className="banner warning-banner" role="status" key={p}>
          <span>{p}</span>
        </section>
      ))}
      {data && rows.length === 0 ? (
        <div className="empty">
          <h2>No bots yet</h2>
          <p>
            Bots appear once Agent Ops has read Orca, or once a mistake names
            them.
          </p>
        </div>
      ) : (
        data && (
          <div className="catalog-table-wrap">
            <table className="catalog-table scorecard-table">
              <thead>
                <tr>
                  <th>Bot</th>
                  <th>Done</th>
                  <th>Median cycle</th>
                  <th>Needed you</th>
                  <th>Right first time</th>
                  <th>Proof</th>
                  <th>Redone</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <BotRow key={r.bot.id || r.bot.name} row={r} />
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
      {data && (
        <>
          <section className="session-group">
            <h3>
              Top causes <small className="muted">{data.week.id}</small>
            </h3>
            <Causes
              layout={layout}
              rows={rows}
              fixes={data.fixes}
              approve={(row, cause, example) =>
                setApproving({ row, cause, example })
              }
            />
          </section>
          <section className="session-group">
            <h3>
              Approved fixes{' '}
              <small className="muted">
                {data.fixes.filter((f) => !f.applied).length} waiting ·{' '}
                {data.fixes.filter((f) => f.applied).length} applied
              </small>
            </h3>
            <Fixes fixes={data.fixes} now={now} copy={copy} />
          </section>
          <p className="muted scorecard-foot">
            Not measured: time, cost and tokens, which skills were really used,
            whether “done” was really checked, work with no item, and mistakes
            nobody logged. Snapshots in{' '}
            <code className="path">{data.folder}</code>.
          </p>
        </>
      )}
      {approving && (
        <ApproveDialog
          example={approving.example}
          cause={approving.cause.cause}
          bot={botLabel(approving.row.bot)}
          close={() => setApproving(null)}
          approved={(fix) => {
            setApproving(null);
            setNotice(
              `Fix approved. The draft is at ${fix.draft}. Use “Copy message for bot” to hand it over.`,
            );
            load();
          }}
        />
      )}
    </section>
  );
}

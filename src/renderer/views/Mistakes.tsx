import {
  DataTable,
  RecordFields,
  useViewLayout,
} from '../components/ViewLayout';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import {
  CAUSE_HELP,
  FOUND_BY,
  MISTAKE_CAUSES,
  SEVERITIES,
  type FoundBy,
  type MistakeCause,
  type MistakesResponse,
  type MistakeView,
  type ProofView,
  type RecurringReason,
  type Severity,
} from '../../shared/contracts';
import { whenLabel } from '../model';
import { useLedger } from '../store';

const causeLabel = (cause: string) =>
  cause.charAt(0).toUpperCase() + cause.slice(1).replace(/-/g, ' ');
const RECURRING_HELP: Record<RecurringReason, string> = {
  'cause-30d': 'This cause came up 3 or more times in 30 days.',
  'bot-cause-14d': 'The same bot made this kind of mistake twice in 14 days.',
  'rule-exists': 'A rule for this already exists, so the rule is not working.',
};
const FOUND_LABEL: Record<FoundBy, string> = {
  self: 'the agent itself',
  owner: 'you',
  'other-bot': 'another bot',
  test: 'a test',
  user: 'a user',
};
const botLabel = (b: { id: string; name: string }) =>
  b.name || (b.id ? `Bot ${b.id.slice(0, 8)}` : 'No bot');

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

function TriageForm({
  mistake,
  onDone,
}: {
  mistake: MistakeView;
  onDone: (error: string) => void;
}) {
  const { client } = useLedger();
  const [cause, setCause] = useState<MistakeCause>(mistake.cause);
  const [severity, setSeverity] = useState<Severity>(mistake.severity);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    client.mistakes
      .triage({
        id: mistake.id,
        ...(cause !== mistake.cause ? { cause } : {}),
        ...(severity !== mistake.severity ? { severity } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      })
      .then(() => onDone(''))
      .catch((err: unknown) => onDone(message(err, 'Triage was not saved.')))
      .finally(() => setBusy(false));
  };
  return (
    <form className="mistake-triage" onSubmit={submit}>
      <label>
        Cause
        <select
          value={cause}
          onChange={(e) => setCause(e.target.value as MistakeCause)}
        >
          {MISTAKE_CAUSES.map((c) => (
            <option key={c} value={c}>
              {causeLabel(c)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Severity
        <select
          value={severity}
          onChange={(e) => setSeverity(e.target.value as Severity)}
        >
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {causeLabel(s)}
            </option>
          ))}
        </select>
      </label>
      <label className="mistake-note-field">
        Note
        <input
          value={note}
          maxLength={1000}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional"
        />
      </label>
      <button type="submit" disabled={busy}>
        Save triage
      </button>
    </form>
  );
}

function MistakeCard({
  mistake,
  now,
  onError,
  table = false,
}: {
  table?: boolean;
  mistake: MistakeView;
  now: string;
  onError: (error: string) => void;
}) {
  const { client } = useLedger();
  const [triage, setTriage] = useState(false);
  const withdraw = () => {
    client.mistakes
      .withdraw({ id: mistake.id })
      .then(() => onError(''))
      .catch((e: unknown) => onError(message(e, 'It was not withdrawn.')));
  };
  const details = (
    <>
      {mistake.why && (
        <p>
          <strong>Why:</strong> {mistake.why}
        </p>
      )}
      {mistake.rule && (
        <p>
          <strong>Rule:</strong> {mistake.rule}
          {mistake.ruleRef && (
            <>
              {' '}
              <code>{mistake.ruleRef}</code>
            </>
          )}
        </p>
      )}
      {mistake.loggedCause !== mistake.cause && (
        <p className="muted">Logged as {causeLabel(mistake.loggedCause)}.</p>
      )}
      {mistake.recurring.length > 0 && (
        <ul className="mistake-recurring-why muted">
          {mistake.recurring.map((r) => (
            <li key={r}>{RECURRING_HELP[r]}</li>
          ))}
        </ul>
      )}
      {mistake.notes.length > 0 && (
        <ul className="mistake-notes">
          {mistake.notes.map((n) => (
            <li key={n.at + n.kind}>
              <span className="muted">
                {causeLabel(n.kind)} {whenLabel(n.at, now)}
              </span>
              {n.text && <>: {n.text}</>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
  const actions = (
    <>
      {!mistake.withdrawn && (
        <div className="mistake-actions">
          <button type="button" onClick={() => setTriage(!triage)}>
            {triage ? 'Close' : 'Triage'}
          </button>
          <button type="button" className="link-button" onClick={withdraw}>
            Withdraw
          </button>
        </div>
      )}
      {triage && (
        <TriageForm
          mistake={mistake}
          onDone={(error) => {
            onError(error);
            if (!error) setTriage(false);
          }}
        />
      )}
    </>
  );
  if (table)
    return (
      <RecordFields
        layout="table"
        labels={[
          'Mistake',
          'Severity',
          'Recorded',
          'Bot',
          'Agent',
          'Item',
          'Found by',
          'Flags and details',
          'Actions',
        ]}
        rowData={{ 'data-mistake': mistake.id }}
        fields={[
          mistake.what,
          causeLabel(mistake.severity),
          whenLabel(mistake.at, now),
          botLabel(mistake.bot),
          mistake.agent,
          mistake.item,
          FOUND_LABEL[mistake.foundBy],
          <>
            {mistake.recurring.length > 0 && (
              <span className="pill mistake-recurring">Recurring</span>
            )}
            {mistake.afterDone && (
              <span className="pill mistake-after-done">After done</span>
            )}
            {mistake.withdrawn && <span className="pill">Withdrawn</span>}
            {details}
          </>,
          actions,
        ]}
      />
    );
  return (
    <article
      className={`work-card mistake-card severity-${mistake.severity}${mistake.withdrawn ? ' mistake-withdrawn' : ''}`}
      data-mistake={mistake.id}
    >
      <div className="card-heading">
        <span className={`pill mistake-severity severity-${mistake.severity}`}>
          {causeLabel(mistake.severity)}
        </span>
        {mistake.recurring.length > 0 && (
          <span
            className="pill mistake-recurring"
            title={mistake.recurring.map((r) => RECURRING_HELP[r]).join(' ')}
          >
            Recurring
          </span>
        )}
        {mistake.afterDone && (
          <span className="pill mistake-after-done">After done</span>
        )}
        {mistake.withdrawn && <span className="pill">Withdrawn</span>}
        <small className="muted session-when">
          {whenLabel(mistake.at, now)}
        </small>
      </div>
      <div className="card-place">
        <span>{botLabel(mistake.bot)}</span>
        {mistake.agent && <span>{mistake.agent}</span>}
        {mistake.item && <span>Item {mistake.item}</span>}
        <span>Found by {FOUND_LABEL[mistake.foundBy]}</span>
      </div>
      <p className="mistake-what">{mistake.what}</p>
      {details}
      {actions}
    </article>
  );
}

function LogForm({ onDone }: { onDone: (error: string) => void }) {
  const { client } = useLedger();
  const [form, setForm] = useState({
    severity: 'medium' as Severity,
    cause: 'skipped-verification' as MistakeCause,
    what: '',
    why: '',
    rule: '',
    bot: '',
    item: '',
    afterDone: false,
    foundBy: 'owner' as FoundBy,
  });
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm({ ...form, [key]: value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    client.mistakes
      .log({
        severity: form.severity,
        cause: form.cause,
        what: form.what.trim(),
        why: form.why.trim(),
        rule: form.rule.trim(),
        ...(form.bot.trim() ? { bot: form.bot.trim() } : {}),
        ...(form.item.trim() ? { item: form.item.trim() } : {}),
        afterDone: form.afterDone,
        foundBy: form.foundBy,
      })
      .then(() => onDone(''))
      .catch((err: unknown) => onDone(message(err, 'It was not logged.')))
      .finally(() => setBusy(false));
  };
  return (
    <form
      className="settings-card mistake-log-form"
      onSubmit={submit}
      aria-label="Log a mistake"
    >
      <div className="mistake-form-row">
        <label>
          Cause
          <select
            value={form.cause}
            onChange={(e) => set('cause', e.target.value as MistakeCause)}
          >
            {MISTAKE_CAUSES.map((c) => (
              <option key={c} value={c}>
                {causeLabel(c)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Severity
          <select
            value={form.severity}
            onChange={(e) => set('severity', e.target.value as Severity)}
          >
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {causeLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Bot
          <input
            value={form.bot}
            maxLength={120}
            placeholder="Name or Orca ID"
            onChange={(e) => set('bot', e.target.value)}
          />
        </label>
        <label>
          Item
          <input
            value={form.item}
            maxLength={10}
            placeholder="42"
            onChange={(e) => set('item', e.target.value)}
          />
        </label>
        <label>
          Found by
          <select
            value={form.foundBy}
            onChange={(e) => set('foundBy', e.target.value as FoundBy)}
          >
            {FOUND_BY.map((f) => (
              <option key={f} value={f}>
                {causeLabel(FOUND_LABEL[f])}
              </option>
            ))}
          </select>
        </label>
        <label className="mistake-check">
          <input
            type="checkbox"
            checked={form.afterDone}
            onChange={(e) => set('afterDone', e.target.checked)}
          />
          Found after done
        </label>
      </div>
      <p className="muted">{CAUSE_HELP[form.cause]}</p>
      <label>
        What went wrong
        <textarea
          required
          maxLength={1000}
          value={form.what}
          onChange={(e) => set('what', e.target.value)}
        />
      </label>
      <label>
        Why (root cause)
        <textarea
          maxLength={2000}
          value={form.why}
          onChange={(e) => set('why', e.target.value)}
        />
      </label>
      <label>
        Rule that would have prevented it
        <input
          maxLength={1000}
          value={form.rule}
          onChange={(e) => set('rule', e.target.value)}
        />
      </label>
      <p className="muted">Never put passwords, keys or customer data here.</p>
      <div>
        <button type="submit" disabled={busy || !form.what.trim()}>
          Log mistake
        </button>
      </div>
    </form>
  );
}

function ProofList({ proofs, now }: { proofs: ProofView[]; now: string }) {
  if (!proofs.length)
    return (
      <p className="muted">
        No proofs yet. Agents attach them with agent-ops.exe --proof.
      </p>
    );
  return (
    <table className="mistake-table proof-table">
      <thead>
        <tr>
          <th>Item</th>
          <th>Kind</th>
          <th>Proof</th>
          <th>Bot</th>
          <th>When</th>
        </tr>
      </thead>
      <tbody>
        {proofs.map((p) => (
          <tr key={p.id} data-proof={p.id}>
            <td>{p.item}</td>
            <td>{causeLabel(p.kind)}</td>
            <td>
              <code className="path">{p.ref}</code>
              {p.note && <div className="muted">{p.note}</div>}
            </td>
            <td>{botLabel(p.bot)}</td>
            <td>{whenLabel(p.at, now)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Mistakes({ query }: { query: string }) {
  const { layout, switcher } = useViewLayout('mistakes');
  const { client } = useLedger();
  const [data, setData] = useState<MistakesResponse | null>(null);
  const [error, setError] = useState('');
  const [logging, setLogging] = useState(false);
  const [showWithdrawn, setShowWithdrawn] = useState(false);
  const load = useCallback(() => {
    client.mistakes
      .list({})
      .then((value) => {
        setData(value);
        setError('');
      })
      .catch((e: unknown) =>
        setError(message(e, 'The mistake log could not be read.')),
      );
  }, [client]);
  useEffect(() => {
    load();
    return client.mistakes.onChanged(load);
  }, [client, load]);
  const done = (err: string) => {
    setError(err);
    load();
  };
  const now = data?.generatedAt ?? new Date().toISOString();
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.mistakes ?? []).filter(
      (m) =>
        (showWithdrawn || !m.withdrawn) &&
        (!q ||
          [m.what, m.why, m.rule, m.bot.name, m.item, m.cause, m.agent]
            .join('\n')
            .toLowerCase()
            .includes(q)),
    );
  }, [data, query, showWithdrawn]);
  const byCause = useMemo(() => {
    const map = new Map<MistakeCause, MistakeView[]>();
    for (const m of shown) map.set(m.cause, [...(map.get(m.cause) ?? []), m]);
    const order = (c: MistakeCause) =>
      data?.groups.find((g) => g.cause === c)?.last30Days ?? 0;
    return [...map.entries()].sort(
      ([a], [b]) => order(b) - order(a) || a.localeCompare(b),
    );
  }, [shown, data]);
  const recurring = (data?.mistakes ?? []).filter(
    (m) => !m.withdrawn && m.recurring.length > 0,
  ).length;
  return (
    <section className="sessions-view mistakes-view" aria-label="Mistakes">
      {switcher}
      <div className="sessions-head">
        <p className="muted">
          Mistakes agents logged, grouped by cause, and the proofs behind
          "done". Records are never changed: triage and withdraw add a new
          record.
          {recurring > 0 && (
            <strong>
              {' '}
              {recurring} recurring mistake{recurring === 1 ? '' : 's'}.
            </strong>
          )}
        </p>
        <button type="button" onClick={() => setLogging(!logging)}>
          {logging ? 'Close' : 'Log a mistake'}
        </button>
      </div>
      {data && (
        <p className="muted mistakes-folder">
          Logs in <code className="path">{data.folder}</code>
          {!data.agentDataFolder && (
            <> (set the Agent data folder in Settings to keep them there)</>
          )}
        </p>
      )}
      {error && (
        <p className="session-error" role="alert">
          {error}
        </p>
      )}
      {data?.problems.map((p) => (
        <p key={p} className="session-error">
          {p}
        </p>
      ))}
      {logging && (
        <LogForm
          onDone={(err) => {
            done(err);
            if (!err) setLogging(false);
          }}
        />
      )}
      {data && data.groups.length > 0 && (
        <table className="mistake-table mistake-summary">
          <thead>
            <tr>
              <th>Cause</th>
              <th>This week</th>
              <th>Last week</th>
              <th>30 days</th>
            </tr>
          </thead>
          <tbody>
            {data.groups.map((g) => (
              <tr key={g.cause} data-cause={g.cause}>
                <td title={CAUSE_HELP[g.cause]}>
                  {causeLabel(g.cause)}{' '}
                  {g.recurring && (
                    <span className="pill mistake-recurring">Recurring</span>
                  )}
                  {g.cause === 'environment' && (
                    <small className="muted"> not blamed</small>
                  )}
                </td>
                <td>{g.thisWeek}</td>
                <td>{g.lastWeek}</td>
                <td>{g.last30Days}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && data.mistakes.length === 0 && (
        <div className="empty">
          <h2>No mistakes logged</h2>
          <p>
            Agents log mistakes with agent-ops.exe --mistake. You can also log
            one by hand.
          </p>
        </div>
      )}
      {data && data.mistakes.some((m) => m.withdrawn) && (
        <label className="mistake-check">
          <input
            type="checkbox"
            checked={showWithdrawn}
            onChange={(e) => setShowWithdrawn(e.target.checked)}
          />
          Show withdrawn
        </label>
      )}
      {byCause.map(([cause, list]) => (
        <section className="session-group" key={cause} data-group={cause}>
          <h3 title={CAUSE_HELP[cause]}>
            {causeLabel(cause)} <small className="muted">{list.length}</small>
          </h3>
          {layout === 'table' ? (
            <DataTable
              label={`${causeLabel(cause)} mistakes`}
              items={list}
              columns={[
                { label: 'Mistake', sort: (m) => m.what },
                {
                  label: 'Severity',
                  sort: (m) => ['low', 'medium', 'high'].indexOf(m.severity),
                },
                { label: 'Recorded', sort: (m) => m.at },
                { label: 'Bot', sort: (m) => botLabel(m.bot) },
                { label: 'Agent', sort: (m) => m.agent },
                { label: 'Item' },
                { label: 'Found by' },
                { label: 'Flags and details' },
                { label: 'Actions' },
              ]}
              row={(m) => (
                <MistakeCard
                  key={m.id}
                  mistake={m}
                  now={now}
                  onError={done}
                  table
                />
              )}
            />
          ) : (
            <div className="plan-card-grid">
              {list.map((m) => (
                <MistakeCard key={m.id} mistake={m} now={now} onError={done} />
              ))}
            </div>
          )}
        </section>
      ))}
      <section className="session-group proofs">
        <h3>
          Proofs <small className="muted">{data?.proofs.length ?? 0}</small>
        </h3>
        {data && <ProofList proofs={data.proofs} now={now} />}
      </section>
    </section>
  );
}

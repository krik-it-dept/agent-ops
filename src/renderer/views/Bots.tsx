import {
  DataTable,
  RecordFields,
  useViewLayout,
} from '../components/ViewLayout';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Chevron } from '../components/ui';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type {
  BotDetail,
  BotItem,
  BotReadState,
  BotsResponse,
  BotSummary,
  OrcaStatus,
} from '../../shared/contracts';
import { AgentBadge } from '../components/Agents';
import { whenLabel } from '../model';
import { useLedger } from '../store';

export const ITEM_STATUS_LABEL: Record<string, string> = {
  needs_you: 'Needs you',
  in_progress: 'In progress',
  waiting: 'Waiting',
  planned: 'Planned',
  done: 'Done',
  canceled: 'Canceled',
};
const STATUS_ORDER = ['needs_you', 'in_progress', 'waiting', 'planned'];
const statusLabel = (s: string) => ITEM_STATUS_LABEL[s] ?? s.replace(/_/g, ' ');
const agentName = (agent: string) =>
  ({ claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' })[
    agent.toLowerCase()
  ] ?? agent;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fold = (text: string) => text.toLowerCase();

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

/** Shown when the last Orca read failed: the data below is from the cache. */
export function StaleBanner({ orca }: { orca: OrcaStatus }) {
  if (orca.reachable) return null;
  return (
    <section className="banner warning-banner bots-stale" role="status">
      <div>
        <strong>
          {orca.checkedAt
            ? `Showing data from ${new Date(orca.checkedAt).toLocaleString('en-GB')}.`
            : 'No data from Orca yet.'}
        </strong>
        <p>{orca.error || 'Orca is not reachable.'}</p>
      </div>
    </section>
  );
}

/** Says when a bot's items are not from the last Orca read, and why. */
export function BotReadNote({
  bot,
  counts = false,
}: {
  bot: BotReadState;
  /** The Scorecard's wording: its numbers, not its items. */
  counts?: boolean;
}) {
  if (bot.server)
    return (
      <span className="bot-read-note">
        <span className="pill bot-remote">On another server</span>
        <small>
          On Orca server {bot.server}. Agent Ops reads only this PC&apos;s bots,
          so its {counts ? 'tasks are not counted' : 'items are not shown'}.
        </small>
      </span>
    );
  if (!bot.unread) return null;
  return (
    <span className="bot-read-note">
      <span className="pill bot-unread">Out of date</span>
      <small>
        {bot.unread.checkedAt
          ? `${counts ? 'Task numbers' : 'Items'} from ${new Date(bot.unread.checkedAt).toLocaleString('en-GB')}.`
          : 'Never read.'}{' '}
        {bot.unread.error}
      </small>
    </span>
  );
}

function OpenCounts({ counts }: { counts: Record<string, number> }) {
  const entries = Object.entries(counts).sort(
    ([a], [b]) =>
      (STATUS_ORDER.indexOf(a) + 1 || 99) - (STATUS_ORDER.indexOf(b) + 1 || 99),
  );
  if (!entries.length) return <span className="muted">No open items</span>;
  return (
    <span className="bot-counts">
      {entries.map(([status, n]) => (
        <span key={status} className={`pill bot-status bot-status-${status}`}>
          {statusLabel(status)} {n}
        </span>
      ))}
    </span>
  );
}

function BotJournal({ bot }: { bot: BotSummary }) {
  return bot.newestJournal ? (
    <p className="card-next bot-journal" title="Newest journal line">
      <span className="muted">{bot.newestJournal.date}</span>{' '}
      {bot.newestJournal.item !== null && `#${bot.newestJournal.item} `}
      <span className="muted">{bot.newestJournal.status}</span> ·{' '}
      {bot.newestJournal.title}
    </p>
  ) : (
    <p className="muted bot-journal">No journal lines yet</p>
  );
}

function BotCard({ bot, now }: { bot: BotSummary; now: string }) {
  return (
    <Link
      to={`/bots/${bot.id}`}
      className="work-card bot-card"
      data-bot={bot.id}
    >
      <div className="card-heading">
        <strong className="bot-name">{bot.name}</strong>
        <AgentBadge name={agentName(bot.agent)} />
        {bot.paused && <span className="pill bot-paused">Paused</span>}
        {bot.liveSessions > 0 && (
          <span className="pill bot-live">
            {bot.liveSessions} live session{bot.liveSessions === 1 ? '' : 's'}
          </span>
        )}
      </div>
      <BotReadNote bot={bot} />
      {!bot.server && <OpenCounts counts={bot.openItems} />}
      <BotJournal bot={bot} />
      {bot.lastActivityAt && (
        <small className="muted">
          Last chat activity {whenLabel(bot.lastActivityAt, now)}
        </small>
      )}
    </Link>
  );
}

function useBots() {
  const { client } = useLedger();
  const [data, setData] = useState<BotsResponse | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    client.bots
      .list({})
      .then((value) => {
        setData(value);
        setError('');
      })
      .catch((e: unknown) => setError(message(e, 'Bots could not be read.')));
  }, [client]);
  useEffect(() => {
    const off = client.bots.onChanged(load);
    load();
    return off;
  }, [client, load]);
  return { data, error, client, load, setData, setError };
}

export function Bots({ query }: { query: string }) {
  const { data, error, client, setData, setError } = useBots();
  const { layout, switcher } = useViewLayout('bots');
  const [busy, setBusy] = useState(false);
  const now = new Date().toISOString();
  const bots = useMemo(() => {
    const q = fold(query.trim());
    return (data?.bots ?? []).filter(
      (b) =>
        !q ||
        fold(
          [b.name, b.agent, b.folder, b.newestJournal?.title ?? ''].join('\n'),
        ).includes(q),
    );
  }, [data, query]);
  const refresh = () => {
    setBusy(true);
    client.bots
      .refresh({})
      .then((value) => {
        setData(value);
        setError('');
      })
      .catch((e: unknown) => setError(message(e, 'Orca could not be read.')))
      .finally(() => setBusy(false));
  };
  return (
    <section className="bots-view" aria-label="Bots">
      {data && <StaleBanner orca={data.orca} />}
      <div className="sessions-head bots-head">
        <p className="muted">
          Orca bots, their open items and newest journal lines. Agent Ops only
          reads them.
          {data?.orca.checkedAt && data.orca.reachable && (
            <> Checked {whenLabel(data.orca.checkedAt, now)}.</>
          )}
        </p>
        {switcher}
        <button type="button" onClick={refresh} disabled={busy}>
          {busy ? 'Checking…' : 'Check Orca now'}
        </button>
      </div>
      {error && (
        <p className="session-error" role="alert">
          {error}
        </p>
      )}
      {data && bots.length === 0 && (
        <div className="empty">
          <h2>No bots</h2>
          <p>Bots appear here once Orca has bots on this computer.</p>
        </div>
      )}
      {layout === 'table' && bots.length > 0 ? (
        <DataTable
          label="Bots"
          items={bots}
          className="bots-table"
          columns={[
            { label: 'Bot', sort: (b) => b.name },
            { label: 'Agent', sort: (b) => b.agent },
            {
              label: 'Status',
              sort: (b) => (b.server || b.unread ? 2 : 0) + Number(b.paused),
            },
            { label: 'Live sessions', sort: (b) => b.liveSessions },
            {
              label: 'Open items',
              sort: (b) =>
                Object.values(b.openItems).reduce((sum, n) => sum + n, 0),
            },
            {
              label: 'Latest journal',
              sort: (b) => b.newestJournal?.date ?? '',
            },
            { label: 'Last chat activity', sort: (b) => b.lastActivityAt },
          ]}
          row={(bot) => (
            <tr key={bot.id} data-bot={bot.id}>
              <th scope="row">
                <Link to={`/bots/${bot.id}`}>{bot.name}</Link>
              </th>
              <td>
                <AgentBadge name={agentName(bot.agent)} />
              </td>
              <td>
                {bot.paused && <span className="pill bot-paused">Paused</span>}
                <BotReadNote bot={bot} />
              </td>
              <td>{bot.liveSessions || ''}</td>
              <td>{!bot.server && <OpenCounts counts={bot.openItems} />}</td>
              <td>
                <BotJournal bot={bot} />
              </td>
              <td>
                {bot.lastActivityAt && whenLabel(bot.lastActivityAt, now)}
              </td>
            </tr>
          )}
        />
      ) : (
        <div className="plan-card-grid bots-grid">
          {bots.map((b) => (
            <BotCard key={b.id} bot={b} now={now} />
          ))}
        </div>
      )}
      {data && data.orphans.length > 0 && (
        <details className="bots-orphans">
          <summary>
            Not in Orca <small className="muted">{data.orphans.length}</small>
          </summary>
          <p className="muted">
            Bot folders whose bot.json names a bot Orca does not list.
          </p>
          <ul>
            {data.orphans.map((o) => (
              <li key={o.folder}>
                {UUID.test(o.id) ? (
                  <Link to={`/bots/${o.id}`}>{o.name || o.folder}</Link>
                ) : (
                  <span>{o.name || o.folder}</span>
                )}{' '}
                <span className="muted">{o.folder}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const TABS = [
  ['role', 'Role'],
  ['memory', 'Memory'],
  ['journal', 'Journal'],
  ['skills', 'Skills'],
  ['items', 'Items'],
] as const;
type Tab = (typeof TABS)[number][0];

function ItemCard({
  item,
  now,
  table = false,
}: {
  item: BotItem;
  now: string;
  table?: boolean;
}) {
  const workers = item.links.filter((l) => l.kind === 'dispatch');
  const other = item.links.filter((l) => l.kind !== 'dispatch');
  const links = (
    <>
      {workers.length > 0 && (
        <ul className="bot-item-links">
          {workers.map((w) => (
            <li key={w.ref}>
              Worker {w.title || w.ref}{' '}
              <span className="muted">
                {[agentName(w.agent), w.state].filter(Boolean).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
      {other.length > 0 && (
        <p className="muted bot-item-other">
          {other.map((l) => `${l.kind}: ${l.title || l.ref}`).join(' · ')}
        </p>
      )}
    </>
  );
  if (table)
    return (
      <RecordFields
        layout="table"
        labels={[
          'Item',
          'Status',
          'Since',
          'Question',
          'Waits on',
          'Done means',
          'Links',
        ]}
        rowData={{ 'data-item': item.uid }}
        fields={[
          `#${item.number} ${item.title}`,
          statusLabel(item.status),
          whenLabel(item.since, now),
          item.question,
          item.waitingOn,
          item.doneMeans,
          links,
        ]}
      />
    );
  return (
    <article className="work-card bot-item" data-item={item.uid}>
      <div className="card-heading">
        <strong>#{item.number}</strong>
        <span className={`pill bot-status bot-status-${item.status}`}>
          {statusLabel(item.status)}
        </span>
        <small className="muted session-when">
          since {whenLabel(item.since, now)}
        </small>
      </div>
      <h3 className="bot-item-title">{item.title}</h3>
      {item.question && (
        <p className="bot-item-question">
          <strong>Question:</strong> {item.question}
        </p>
      )}
      {item.waitingOn && (
        <p className="bot-item-wait">
          <strong>Waits on:</strong> {item.waitingOn}
        </p>
      )}
      {item.doneMeans && (
        <p className="muted bot-item-done">
          <strong>Done means:</strong> {item.doneMeans}
        </p>
      )}
      {links}
    </article>
  );
}

export function BotPage() {
  const { layout, switcher } = useViewLayout('botItems');
  const { client } = useLedger();
  const { id = '', tab: rawTab } = useParams();
  const navigate = useNavigate();
  const tab: Tab = TABS.some(([t]) => t === rawTab) ? (rawTab as Tab) : 'items';
  const [data, setData] = useState<BotDetail | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    client.bots
      .get({ id })
      .then((value) => {
        setData(value);
        setError('');
      })
      .catch((e: unknown) =>
        setError(message(e, 'This bot could not be read.')),
      );
  }, [client, id]);
  useEffect(() => {
    const off = client.bots.onChanged(load);
    load();
    return off;
  }, [client, load]);
  const now = new Date().toISOString();
  if (!data)
    return (
      <section className="bot-page">
        <Link className="back-link" to="/bots">
          <Chevron dir="left" />
          Bots
        </Link>
        {error ? (
          <p className="session-error" role="alert">
            {error}
          </p>
        ) : (
          <p className="muted">Reading…</p>
        )}
      </section>
    );
  const { bot } = data;
  return (
    <section className="bot-page" aria-label={bot.name}>
      <StaleBanner orca={data.orca} />
      <Link className="back-link" to="/bots">
        <Chevron dir="left" />
        Bots
      </Link>
      <div className="card-heading bot-page-head">
        <h2>{bot.name}</h2>
        <AgentBadge name={agentName(bot.agent)} />
        {bot.paused && <span className="pill bot-paused">Paused</span>}
        {!bot.server && <OpenCounts counts={bot.openItems} />}
      </div>
      <BotReadNote bot={bot} />
      {!bot.folder && (
        <p className="muted">No bot folder on this computer has this bot.</p>
      )}
      <nav className="plan-tabs" role="tablist" aria-label="Bot sections">
        {TABS.map(([t, label]) => (
          <button
            key={t}
            role="tab"
            id={`bot-tab-${t}`}
            aria-selected={tab === t}
            aria-controls="bot-panel"
            tabIndex={tab === t ? 0 : -1}
            onClick={() => navigate(`/bots/${bot.id}/${t}`)}
          >
            {label}
            {t === 'items' && data.items.length > 0 && (
              <small> {data.items.length}</small>
            )}
          </button>
        ))}
      </nav>
      <section
        id="bot-panel"
        role="tabpanel"
        aria-labelledby={`bot-tab-${tab}`}
        className="bot-panel"
      >
        {tab === 'role' &&
          (data.role ? (
            <pre className="bot-text">{data.role.text}</pre>
          ) : (
            <p className="muted">This bot has no SOUL.md.</p>
          ))}
        {tab === 'memory' &&
          (data.memory.length ? (
            data.memory.map((f) => (
              <details
                key={f.path}
                className="bot-file"
                open={f.path === 'MEMORY.md'}
              >
                <summary>
                  {f.path}
                  {f.truncated && (
                    <span className="muted"> (first 256 KiB)</span>
                  )}
                </summary>
                <pre className="bot-text">{f.text}</pre>
              </details>
            ))
          ) : (
            <p className="muted">No memory files.</p>
          ))}
        {tab === 'journal' &&
          (data.journal.length ? (
            <table className="bot-journal-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Item</th>
                  <th>Status</th>
                  <th>Title</th>
                </tr>
              </thead>
              <tbody>
                {data.journal.map((j, i) => (
                  <tr key={i}>
                    <td>{j.date}</td>
                    <td>{j.item !== null ? `#${j.item}` : ''}</td>
                    <td>{j.status}</td>
                    <td>{j.title}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No journal lines.</p>
          ))}
        {tab === 'skills' &&
          (data.skills.length ? (
            <ul className="bot-skills">
              {data.skills.map((s) => (
                <li key={s.name}>
                  <strong>{s.name}</strong>
                  {s.description && <p className="muted">{s.description}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">This bot has no skills of its own.</p>
          ))}
        {tab === 'items' && switcher}
        {tab === 'items' &&
          (data.items.length ? (
            layout === 'table' ? (
              <DataTable
                label="Bot items"
                items={data.items}
                columns={[
                  { label: 'Item', sort: (item) => item.number },
                  { label: 'Status', sort: (item) => item.status },
                  { label: 'Since', sort: (item) => item.since },
                  { label: 'Question' },
                  { label: 'Waits on' },
                  { label: 'Done means' },
                  { label: 'Links' },
                ]}
                row={(item) => (
                  <ItemCard key={item.uid} item={item} now={now} table />
                )}
              />
            ) : (
              <div className="plan-card-grid">
                {data.items.map((item) => (
                  <ItemCard key={item.uid} item={item} now={now} />
                ))}
              </div>
            )
          ) : (
            !bot.server && <p className="muted">No open items.</p>
          ))}
      </section>
    </section>
  );
}

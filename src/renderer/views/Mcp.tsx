import {
  DataTable,
  RecordFields,
  RecordList,
  useViewLayout,
} from '../components/ViewLayout';
import type { ViewLayout } from '../../shared/contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  McpBot,
  McpBotServer,
  McpResponse,
  McpServer,
} from '../../shared/contracts';
import { Chevron } from '../components/ui';
import { whenLabel } from '../model';
import { useLedger } from '../store';
import { StaleBanner } from './Bots';

const fold = (text: string) => text.toLowerCase();
const message = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;

const SCOPE_LABEL = {
  user: 'User',
  project: 'Project',
  plugin: 'Plugin',
  codex: 'Codex',
} as const;
const TRANSPORT_LABEL = {
  command: 'Local command',
  url: 'URL',
  plugin: 'Plugin only',
} as const;

/** The owner-facing flags of a server, in table order. */
export function serverFlags(
  s: McpServer,
  listed: boolean,
): { label: string; tone: 'warn' | 'danger' | 'muted' }[] {
  const flags: { label: string; tone: 'warn' | 'danger' | 'muted' }[] = [];
  if (s.secrets.length && s.inGitRepo)
    flags.push({ label: 'Token in git repo', tone: 'danger' });
  else if (s.secrets.length)
    flags.push({ label: 'Token in file', tone: 'warn' });
  if (listed && !s.approved)
    flags.push({ label: 'Not approved', tone: 'warn' });
  if (s.needsSignIn) flags.push({ label: 'Needs sign-in', tone: 'warn' });
  if (s.disabled) flags.push({ label: 'Off', tone: 'muted' });
  return flags;
}

/** The tooltip of a token flag: git-tracked files get the warning, others a softer note. */
export function tokenNote(s: McpServer): string {
  const names = s.secrets.join(', ');
  return s.inGitRepo
    ? `Written inline: ${names}. Git tracks this file, so anyone who can read the repo can read it. The value is never read into Agent Ops.`
    : `Inline token in a local file, kept out of git: ${names}. The value is never read into Agent Ops.`;
}

function Flags({ server, listed }: { server: McpServer; listed: boolean }) {
  const flags = serverFlags(server, listed);
  if (!flags.length) return <span className="muted">None</span>;
  return (
    <span className="mcp-flags">
      {flags.map((f) => (
        <span
          key={f.label}
          className={`pill mcp-flag mcp-flag-${f.tone}`}
          title={f.label.startsWith('Token') ? tokenNote(server) : undefined}
        >
          {f.label}
        </span>
      ))}
    </span>
  );
}

function CheckedPill({ server }: { server: McpBotServer }) {
  const flags = [
    !server.approved && 'not approved',
    server.problem === 'sign-in' && 'needs sign-in',
    server.problem === 'not-starting' && "won't start",
  ].filter(Boolean);
  return (
    <li
      className={`pill mcp-server${server.approved ? '' : ' mcp-unapproved'}${server.problem ? ' mcp-problem' : ''}`}
      data-server={server.name}
      title={server.source === 'own' ? "The bot's own server" : 'Inherited'}
    >
      {server.name}
      {flags.length > 0 && <small> · {flags.join(', ')}</small>}
    </li>
  );
}

function BotRow({
  bot,
  now,
  checking,
  canCheck,
  onCheck,
  layout,
}: {
  layout: ViewLayout;
  bot: McpBot;
  now: string;
  checking: string;
  canCheck: boolean;
  onCheck: (id: string) => void;
}) {
  return (
    <RecordFields
      layout={layout}
      labels={['Bot', 'Can use', 'Missing', 'Orca check']}
      rowData={{ 'data-bot': bot.id }}
      fields={[
        <>
          <Link to={`/bots/${bot.id}`} className="mcp-bot-link">
            {bot.name}
            <Chevron dir="right" />
          </Link>
          <small className="muted">{bot.agent}</small>
        </>,
        <>
          {bot.servers.length ? (
            <ul className="mcp-pills">
              {bot.servers.map((name) => (
                <li key={name} className="pill mcp-server">
                  {name}
                </li>
              ))}
            </ul>
          ) : (
            <span className="muted">None</span>
          )}
        </>,
        <>
          {bot.missing.length ? (
            <ul className="mcp-pills">
              {bot.missing.map((name) => (
                <li key={name} className="pill mcp-missing">
                  {name}
                </li>
              ))}
            </ul>
          ) : (
            <span className="muted">None</span>
          )}
        </>,
        <>
          {bot.error && (
            <p className="session-error mcp-bot-error">{bot.error}</p>
          )}
          {bot.checkedAt && (
            <>
              <small className="muted">
                Checked {whenLabel(bot.checkedAt, now)}
              </small>
              {bot.checked.length ? (
                <ul className="mcp-pills">
                  {bot.checked.map((s) => (
                    <CheckedPill key={s.name} server={s} />
                  ))}
                </ul>
              ) : (
                <span className="muted">No servers</span>
              )}
            </>
          )}
          <button
            type="button"
            className="mcp-check"
            disabled={!canCheck || checking !== ''}
            onClick={() => onCheck(bot.id)}
            title="Orca starts every MCP server this bot has. About 40 seconds."
          >
            {checking === bot.id ? 'Checking…' : 'Check with Orca'}
          </button>
        </>,
      ]}
    />
  );
}

export function McpServers() {
  const { layout, switcher } = useViewLayout('mcp', 'table');
  const { client } = useLedger();
  const [data, setData] = useState<McpResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [flagged, setFlagged] = useState(false);
  const load = useCallback(() => {
    setBusy(true);
    client.mcp
      .list({})
      .then((value) => {
        setData(value);
        setError('');
      })
      .catch((e: unknown) =>
        setError(message(e, 'MCP servers could not be read.')),
      )
      .finally(() => setBusy(false));
  }, [client]);
  useEffect(() => {
    const off = client.mcp.onChanged(load);
    load();
    return off;
  }, [client, load]);
  const check = (id: string) => {
    client.mcp
      .check({ id })
      .then(setData)
      .catch((e: unknown) => setError(message(e, 'Orca could not be read.')));
  };
  const now = new Date().toISOString();
  const listed = !!data && !data.approvedError;
  const q = fold(query.trim());
  const servers = useMemo(
    () =>
      (data?.servers ?? []).filter(
        (s) =>
          (!flagged || serverFlags(s, listed).length > 0) &&
          (!q ||
            fold(
              [
                s.name,
                s.fullName,
                s.where,
                s.file,
                s.target,
                ...s.usedBy,
                ...s.bots,
              ].join('\n'),
            ).includes(q)),
      ),
    [data, q, flagged, listed],
  );
  const bots = (data?.bots ?? []).filter(
    (b) =>
      !q || fold([b.name, ...b.servers, ...b.missing].join('\n')).includes(q),
  );
  const approved = (data?.approved ?? []).filter(
    (s) => !q || fold(`${s.name}\n${s.purpose}`).includes(q),
  );
  const distinct = (list: McpServer[]) =>
    new Set(list.map((s) => s.fullName)).size;
  const stats: [string, string, string][] = data
    ? [
        ['Servers', String(distinct(data.servers)), 'Set up on this computer'],
        [
          'Not approved',
          listed
            ? String(distinct(data.servers.filter((s) => !s.approved)))
            : '–',
          'Not on the approved list',
        ],
        [
          'Missing',
          String(data.bots.reduce((n, b) => n + b.missing.length, 0)),
          'A bot that should have it does not',
        ],
        [
          'Needs sign-in',
          String(distinct(data.servers.filter((s) => s.needsSignIn))),
          'Waiting for a sign-in',
        ],
      ]
    : [];
  const botRow = (b: McpBot) => (
    <BotRow
      key={b.id}
      bot={b}
      layout={layout}
      now={now}
      checking={data?.checking ?? ''}
      canCheck={!!data?.orca.reachable}
      onCheck={check}
    />
  );
  return (
    <section className="mcp-view" aria-label="MCP servers">
      <div className="sessions-head bots-head">
        {switcher}
        <p className="muted">
          Every MCP server set up in Claude Code, Orca profiles, project
          .mcp.json files, plugins and Codex, read from the config files. Agent
          Ops keeps names, the command name and the URL host only, never env
          values, headers, arguments or tokens.
          {data && <> Read {whenLabel(data.readAt, now)}.</>}
        </p>
        <button type="button" onClick={load} disabled={busy}>
          {busy ? 'Reading…' : 'Read again'}
        </button>
      </div>
      {stats.length > 0 && (
        <div className="summary-stats mcp-stats">
          {stats.map(([label, value, hint]) => (
            <div className="summary-stat" key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
              <small className="muted">{hint}</small>
            </div>
          ))}
        </div>
      )}
      {data?.warnings.map((w) => (
        <section
          key={w.file}
          className="banner warning-banner mcp-token-warning"
          role="alert"
        >
          <div>
            <strong>Token in a file that git tracks</strong>
            <p>
              <span className="mcp-path">{w.file}</span> holds{' '}
              {w.keys.join(', ')} inline, and git tracks it. Anyone who can read
              the repo can read it; move it to an environment variable. Agent
              Ops never reads the value.
            </p>
          </div>
        </section>
      ))}
      {data && data.notes.length > 0 && (
        <section className="banner warning-banner mcp-notes" role="status">
          <div>
            <strong>Some config files could not be read.</strong>
            <ul>
              {data.notes.map((n) => (
                <li key={n.file}>
                  <span className="mcp-path">{n.file}</span>: {n.error}
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {error && (
        <p className="session-error" role="alert">
          {error}
        </p>
      )}
      <div className="mcp-filters">
        <input
          type="search"
          aria-label="Search MCP servers"
          placeholder="Search servers and bots"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label>
          <input
            type="checkbox"
            checked={flagged}
            onChange={(e) => setFlagged(e.target.checked)}
          />{' '}
          Flagged only
        </label>
      </div>
      {data && servers.length === 0 ? (
        <div className="empty">
          <h2>No MCP servers</h2>
          <p>
            {data.servers.length
              ? 'No server matches these filters.'
              : 'No MCP server is set up in the config files Agent Ops reads.'}
          </p>
        </div>
      ) : (
        <RecordList
          layout={layout}
          items={servers}
          label="MCP servers"
          tableClass="mcp-table mcp-list"
          itemKey={(s) => s.id}
          rowData={(s) => ({ 'data-server': s.fullName })}
          columns={[
            { label: 'Name', sort: (s) => s.name },
            { label: 'Where it is set', sort: (s) => s.where },
            { label: 'Transport', sort: (s) => s.transport ?? '' },
            { label: 'Command or host' },
            { label: 'Who can use it' },
            { label: 'Flags' },
          ]}
          fields={(s) => [
            <>
              {s.name}
              {s.plugin && s.fullName !== s.name && (
                <small className="muted">{s.fullName}</small>
              )}
            </>,
            <>
              {SCOPE_LABEL[s.scope]} · {s.where}
              <small className="muted mcp-path">{s.file}</small>
            </>,
            <>{s.transport ? TRANSPORT_LABEL[s.transport] : 'Unknown'}</>,
            <>
              {s.target ? (
                <code className="mcp-target">{s.target}</code>
              ) : (
                <span className="muted">–</span>
              )}
            </>,
            <>
              {s.usedBy.join(', ') || <span className="muted">No one</span>}
              {s.bots.length > 0 && (
                <small className="muted mcp-bots-line">
                  Bots: {s.bots.join(', ')}
                </small>
              )}
            </>,
            <>
              <Flags server={s} listed={listed} />
            </>,
          ]}
        />
      )}
      <h2 className="mcp-heading">Approved list</h2>
      {data?.approvedError && (
        <p className="session-error mcp-approved-error">{data.approvedError}</p>
      )}
      {approved.length > 0 && (
        <RecordList
          layout={layout}
          items={approved}
          label="Approved MCP servers"
          tableClass="mcp-table mcp-approved"
          itemKey={(s) => s.name}
          rowData={(s) => ({ 'data-server': s.name })}
          columns={[
            { label: 'Name', sort: (s) => s.name },
            { label: 'Scope', sort: (s) => s.scope },
            { label: 'Type', sort: (s) => s.type ?? '' },
            { label: 'Purpose' },
            { label: 'Who should have it' },
          ]}
          fields={(s) => [
            <>{s.name}</>,
            <>{s.scope === 'user' ? 'User' : 'Plugin'}</>,
            <>
              {s.type === 'command'
                ? 'Local command'
                : s.type === 'url'
                  ? 'URL'
                  : 'Unverified'}
            </>,
            <>{s.purpose}</>,
            <>{s.whoShouldHaveIt.join('; ')}</>,
          ]}
        />
      )}
      <h2 className="mcp-heading">Bots</h2>
      {data && <StaleBanner orca={data.orca} />}
      <p className="muted mcp-check-note" role="note">
        <strong>Check with Orca</strong> makes Orca start every MCP server that
        bot has, to see which ones work. It takes about 40 seconds and runs only
        when you press it, one bot at a time.
      </p>
      {data && bots.length === 0 ? (
        <div className="empty">
          <h2>No bots</h2>
          <p>
            {data.bots.length
              ? 'No bot matches this search.'
              : 'Bots appear here once Orca has bots on this computer.'}
          </p>
        </div>
      ) : layout === 'table' ? (
        <DataTable
          items={bots}
          label="Bots and MCP access"
          className="mcp-table mcp-bots"
          columns={[
            { label: 'Bot', sort: (b) => b.name },
            { label: 'Can use', sort: (b) => b.servers.length },
            { label: 'Missing', sort: (b) => b.missing.length },
            { label: 'Orca check', sort: (b) => b.checkedAt },
          ]}
          row={botRow}
        />
      ) : (
        <div className="plan-card-grid">{bots.map(botRow)}</div>
      )}
    </section>
  );
}

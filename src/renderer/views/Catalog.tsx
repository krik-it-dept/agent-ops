import { RecordList, useViewLayout } from '../components/ViewLayout';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type {
  CatalogContent,
  CatalogItem,
  CatalogResponse,
} from '../../shared/contracts';
import { Chevron } from '../components/ui';
import { whenLabel } from '../model';
import { useLedger } from '../store';
import { McpServers } from './Mcp';

const SOURCE_LABEL: Record<string, string> = {
  'claude-rules': 'Claude rules',
  'claude-skills': 'Claude skills',
  synced: 'Claude app (synced)',
  'profile-rules': 'Orca profile',
  'profile-skills': 'Orca profile',
  'bot-skills': 'Bot folder',
  'bot-linked': 'Orca linked skills',
  'repo-rules': 'agent-skills',
  'repo-skills': 'agent-skills',
  'repo-bot-skills': 'agent-skills',
};
const fold = (text: string) => text.toLowerCase();
const message = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;

/** The owner-facing flag names of an item, in table order. */
export function flagLabels(item: CatalogItem): string[] {
  const f = item.flags;
  return [
    f.changedOutsideGit && 'Changed outside git',
    f.notInRepo && 'Not in repo',
    f.notLinked && 'Not linked',
    f.outdated && `Outdated (${f.outdated})`,
    f.duplicate === 'same' && 'Duplicate (same)',
    f.duplicate === 'differs' && 'Duplicate (differs)',
  ].filter((x): x is string => !!x);
}

/** The main source of an item: where an agent loads it from first, and
 *  whether that place links on into agent-skills. */
function sourceOf(item: CatalogItem): { base: string; linked: boolean } {
  const live =
    item.locations.find((l) => !l.source.startsWith('repo-')) ??
    item.locations[0];
  const base = live ? (SOURCE_LABEL[live.source] ?? live.source) : '';
  return {
    base,
    linked: item.inRepo && !live?.source.startsWith('repo-'),
  };
}
const sourceText = (item: CatalogItem) => {
  const { base, linked } = sourceOf(item);
  return linked ? `${base} agent-skills` : base;
};

function Source({ item }: { item: CatalogItem }) {
  const { base, linked } = sourceOf(item);
  if (!linked) return <>{base}</>;
  return (
    <span className="catalog-source" title={`${base}, linked to agent-skills`}>
      <span>{base}</span>
      <span>
        <Chevron dir="right" />
        agent-skills
      </span>
    </span>
  );
}

function Flags({ item }: { item: CatalogItem }) {
  const labels = flagLabels(item);
  if (!labels.length) return <span className="muted">None</span>;
  return (
    <span className="catalog-flags">
      {labels.map((label) => (
        <span
          key={label}
          className={`pill catalog-flag${/Changed|Outdated|differs/.test(label) ? ' catalog-flag-warn' : ''}`}
        >
          {label}
        </span>
      ))}
    </span>
  );
}

function Detail({ item }: { item: CatalogItem }) {
  const { client } = useLedger();
  const [content, setContent] = useState<CatalogContent | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setContent(null);
    setError('');
    client.catalog
      .get({ id: item.id })
      .then(setContent)
      .catch((e: unknown) =>
        setError(message(e, 'This file could not be read.')),
      );
  }, [client, item.id]);
  return (
    <section className="catalog-detail" aria-label={`${item.name} details`}>
      <div className="card-heading catalog-detail-head">
        <h2>{item.name}</h2>
        <span className="pill">{item.kind === 'rule' ? 'Rule' : 'Skill'}</span>
        {item.version && <span className="pill">v{item.version}</span>}
        <button
          type="button"
          onClick={() => {
            client.shell
              .openFolder({ target: 'catalog', id: item.id })
              .catch((e: unknown) =>
                setError(message(e, 'The folder could not be opened.')),
              );
          }}
        >
          Open folder
        </button>
        <Link to="/catalog">Close</Link>
      </div>
      {item.description && <p className="muted">{item.description}</p>}
      <dl className="catalog-facts">
        <dt>Flags</dt>
        <dd>
          <Flags item={item} />
        </dd>
        <dt>Who can use it</dt>
        <dd>{item.usedBy.join(', ') || 'No agent loads it'}</dd>
        <dt>Last change</dt>
        <dd>
          {item.lastChanged
            ? new Date(item.lastChanged).toLocaleString('en-GB')
            : 'Unknown'}
          {item.lastReason && <> · {item.lastReason}</>}
        </dd>
        <dt>Real file</dt>
        <dd className="catalog-path">{item.realPath}</dd>
        <dt>Found in</dt>
        <dd>
          <ul className="catalog-locations">
            {item.locations.map((l) => (
              <li key={l.path}>
                {l.label} <span className="muted catalog-path">{l.path}</span>
              </li>
            ))}
          </ul>
        </dd>
      </dl>
      {error && (
        <p className="session-error" role="alert">
          {error}
        </p>
      )}
      {content ? (
        <>
          {content.truncated && (
            <p className="muted">Showing the first 256 KiB.</p>
          )}
          <pre className="bot-text catalog-text" aria-label="File content">
            {content.text}
          </pre>
        </>
      ) : (
        !error && <p className="muted">Reading…</p>
      )}
    </section>
  );
}

/** Rules & skills has two sections: the rule and skill files, and MCP servers. */
export function Catalog({ section }: { section?: 'mcp' }) {
  return (
    <div className="catalog-sections">
      <nav className="catalog-tabs" aria-label="Rules & skills sections">
        <Link to="/catalog" aria-current={section ? undefined : 'page'}>
          Rules and skills
        </Link>
        <Link to="/catalog/mcp" aria-current={section ? 'page' : undefined}>
          MCP servers
        </Link>
      </nav>
      {section === 'mcp' ? <McpServers /> : <RulesAndSkills />}
    </div>
  );
}

function RulesAndSkills() {
  const { layout, switcher } = useViewLayout('catalog', 'table');
  const { client } = useLedger();
  const { id = '' } = useParams();
  const [data, setData] = useState<CatalogResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'' | 'rule' | 'skill'>('');
  const [flagged, setFlagged] = useState(false);
  const load = useCallback(
    (force: boolean) => {
      setBusy(true);
      (force ? client.catalog.refresh({}) : client.catalog.list({}))
        .then((value) => {
          setData(value);
          setError('');
        })
        .catch((e: unknown) =>
          setError(message(e, 'Rules and skills could not be read.')),
        )
        .finally(() => setBusy(false));
    },
    [client],
  );
  useEffect(() => load(false), [load]);
  const items = useMemo(() => {
    const q = fold(query.trim());
    return (data?.items ?? []).filter(
      (i) =>
        (!kind || i.kind === kind) &&
        (!flagged || flagLabels(i).length > 0) &&
        (!q ||
          fold(
            [i.name, i.description, sourceText(i), ...i.usedBy].join('\n'),
          ).includes(q)),
    );
  }, [data, query, kind, flagged]);
  const selected = data?.items.find((i) => i.id === id) ?? null;
  const now = new Date().toISOString();
  const stats: [string, number, string][] = data
    ? [
        [
          'Rules',
          data.items.filter((i) => i.kind === 'rule').length,
          'Counted once per real file',
        ],
        [
          'Skills',
          data.items.filter((i) => i.kind === 'skill').length,
          'Counted once per real file',
        ],
        [
          'Flagged',
          data.items.filter((i) => flagLabels(i).length).length,
          'Worth a look',
        ],
        [
          'In agent-skills',
          data.items.filter((i) => i.inRepo).length,
          data.agentSkills.git ? 'Tracked by git' : 'Git flags off',
        ],
      ]
    : [];
  return (
    <section className="catalog-view" aria-label="Rules and skills">
      <div className="sessions-head bots-head">
        {switcher}
        <p className="muted">
          Every rule and skill agents can load. Agent Ops only reads them.
          {data && <> Read {whenLabel(data.readAt, now)}.</>}
        </p>
        <button type="button" onClick={() => load(true)} disabled={busy}>
          {busy ? 'Reading…' : 'Read again'}
        </button>
      </div>
      {stats.length > 0 && (
        <div className="summary-stats catalog-stats">
          {stats.map(([label, value, hint]) => (
            <div className="summary-stat" key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
              <small className="muted">{hint}</small>
            </div>
          ))}
        </div>
      )}
      {data && !data.agentSkills.found && (
        <section className="banner warning-banner" role="status">
          <div>
            <strong>No agent-skills folder found.</strong>
            <p>
              {data.agentSkills.dir
                ? `Looked in ${data.agentSkills.dir}. Git flags are off.`
                : 'Git flags are off until the agent-skills folder exists next to the Tasks folder.'}
            </p>
          </div>
        </section>
      )}
      {data?.capped && (
        <section className="banner warning-banner" role="status">
          <span>
            Only the first 2000 rules and skills are shown. Some folders hold
            more files than Agent Ops reads at once.
          </span>
        </section>
      )}
      {data?.agentSkills.error && (
        <section className="banner warning-banner" role="status">
          <span>{data.agentSkills.error}</span>
        </section>
      )}
      {error && (
        <p className="session-error" role="alert">
          {error}
        </p>
      )}
      <div className="catalog-filters">
        <input
          type="search"
          aria-label="Search rules and skills"
          placeholder="Search rules and skills"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="Kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as '' | 'rule' | 'skill')}
        >
          <option value="">Rules and skills</option>
          <option value="rule">Rules only</option>
          <option value="skill">Skills only</option>
        </select>
        <label>
          <input
            type="checkbox"
            checked={flagged}
            onChange={(e) => setFlagged(e.target.checked)}
          />{' '}
          Flagged only
        </label>
      </div>
      {selected && <Detail item={selected} />}
      {data && items.length === 0 ? (
        <div className="empty">
          <h2>Nothing to show</h2>
          <p>
            {data.items.length
              ? 'No rule or skill matches these filters.'
              : 'No rules or skills were found on this computer.'}
          </p>
        </div>
      ) : (
        <RecordList
          items={items}
          layout={layout}
          label="Rules and skills"
          tableClass="catalog-table"
          itemKey={(i) => i.id}
          rowData={(i) => ({ 'data-item': i.id })}
          rowClass={(i) => (i.id === id ? 'selected' : '')}
          columns={[
            { label: 'Name', sort: (i) => i.name },
            { label: 'Kind', sort: (i) => i.kind },
            { label: 'Source', sort: sourceText },
            { label: 'Version', sort: (i) => i.version },
            { label: 'Last changed', sort: (i) => i.lastChanged },
            { label: 'Reason' },
            { label: 'Who can use it' },
            { label: 'Flags' },
          ]}
          fields={(i) => [
            <>
              <Link to={`/catalog/${i.id}`} title={i.description}>
                {i.name}
              </Link>
              {i.copies > 1 && (
                <small className="muted"> · {i.copies} copies</small>
              )}
            </>,
            <>{i.kind === 'rule' ? 'Rule' : 'Skill'}</>,
            <>
              <Source item={i} />
            </>,
            <>{i.version ? `v${i.version}` : ''}</>,
            <>{i.lastChanged ? whenLabel(i.lastChanged, now) : ''}</>,
            <>{i.lastReason}</>,
            <>{i.usedBy.join(', ') || <span className="muted">No one</span>}</>,
            <>
              <Flags item={i} />
            </>,
          ]}
        />
      )}
    </section>
  );
}

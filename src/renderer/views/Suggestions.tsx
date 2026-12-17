import {
  DataTable,
  RecordFields,
  useViewLayout,
} from '../components/ViewLayout';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Suggestion,
  SuggestionMakeResult,
  SuggestionsResponse,
} from '../../shared/contracts';
import { fold, whenLabel } from '../model';
import { useLedger } from '../store';

const message = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;
/** The same rule main checks: a-z, 0-9 and single dashes, at most 64. */
const validName = (name: string) =>
  /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,63}$/.test(name) &&
  !name.endsWith('-') &&
  !/^(con|prn|aux|nul|com\d|lpt\d)$/.test(name);

/** What Make a skill wrote, and the message the owner may copy for a bot. */
function MadeBanner({
  made,
  onClose,
}: {
  made: SuggestionMakeResult;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState('');
  const text = useRef<HTMLTextAreaElement>(null);
  const copy = async () => {
    const done = 'Copied. Paste it to the bot that should finish the skill.';
    try {
      await navigator.clipboard.writeText(made.message);
      setCopied(done);
    } catch {
      // Without window focus the async clipboard refuses; copy the selected text instead.
      text.current?.select();
      setCopied(
        text.current && document.execCommand('copy')
          ? done
          : 'Copying is not available here; select the text instead.',
      );
    }
  };
  return (
    <section
      className={`banner suggestion-made ${made.created ? 'result-banner' : 'warning-banner'}`}
      role="status"
      aria-label="Skill draft"
    >
      <div className="suggestion-made-body">
        <strong>
          {made.created
            ? `Draft written: ${made.name}`
            : `A draft named ${made.name} already exists. Nothing was written.`}
        </strong>
        <code className="path">{made.path}</code>
        {!made.created && (
          <p className="muted">
            Keep it and copy the message below, or change the skill name to
            write a new draft.
          </p>
        )}
        <textarea
          ref={text}
          readOnly
          aria-label="Message for bot"
          value={made.message}
          rows={4}
        />
        <p className="muted suggestion-made-note">
          Agent Ops never sends this. Copy it and give it to a bot yourself.
          {copied && <> {copied}</>}
        </p>
      </div>
      <div className="suggestion-made-actions">
        <button type="button" className="primary" onClick={() => void copy()}>
          Copy message for bot
        </button>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  );
}

function SuggestionCard({
  s,
  now,
  busy,
  onMake,
  onDismiss,
  table = false,
}: {
  table?: boolean;
  s: Suggestion;
  now: string;
  busy: boolean;
  onMake: (name: string) => void;
  onDismiss: () => void;
}) {
  const [name, setName] = useState(s.name);
  const [open, setOpen] = useState(false);
  const ok = validName(name);
  const details = s.sources.some((src) => src.doneMeans || src.proofs.length);
  const count =
    s.from === 'items'
      ? `Seen ${s.sources.length} times`
      : `In ${s.sources.length} plans`;
  const variants = (
    <>
      {s.variants.length > 0 && (
        <ul className="suggestion-variants" aria-label="Variants">
          {s.variants.map((v) => (
            <li key={v.key} data-variant={v.key}>
              <span className="suggestion-variant-topic">{v.topic}</span>
              <small className="muted">
                {v.refs.length} times: {v.refs.join(', ')}
              </small>
            </li>
          ))}
        </ul>
      )}
    </>
  );
  const sources = (
    <>
      <ul className="suggestion-sources">
        {s.sources.map((src) => (
          <li key={src.ref + src.title}>
            <span className="suggestion-ref">{src.ref}</span>
            <span className="suggestion-title">{src.title}</span>
            <small className="muted">
              {[src.owner, whenLabel(src.at, now)].filter(Boolean).join(' · ')}
            </small>
          </li>
        ))}
      </ul>
      {details && (
        <button
          type="button"
          className="link-button suggestion-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Hide done-means and proofs' : 'Show done-means and proofs'}
        </button>
      )}
      {open && (
        <dl className="suggestion-details">
          {s.sources
            .filter((src) => src.doneMeans || src.proofs.length)
            .map((src) => (
              <div key={src.ref}>
                <dt>{src.ref}</dt>
                <dd>
                  {src.doneMeans && <p>Done means: {src.doneMeans}</p>}
                  {src.proofs.map((p) => (
                    <p key={p.kind + p.ref} className="muted">
                      Proof ({p.kind}): <code>{p.ref}</code>
                      {p.note && <> · {p.note}</>}
                    </p>
                  ))}
                </dd>
              </div>
            ))}
        </dl>
      )}
    </>
  );
  const actions = (
    <>
      <form
        className="suggestion-actions"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onMake(name);
        }}
      >
        <label>
          Skill name
          <input
            value={name}
            maxLength={64}
            spellCheck={false}
            aria-invalid={!ok}
            onChange={(e) => setName(e.target.value.trim().toLowerCase())}
          />
        </label>
        <button type="submit" className="primary" disabled={busy || !ok}>
          Make a skill
        </button>
        <button
          type="button"
          className="link-button"
          disabled={busy}
          title="Hide this topic for 90 days"
          onClick={onDismiss}
        >
          Dismiss
        </button>
      </form>
      {!ok && (
        <p className="session-error suggestion-name-error">
          Use only a-z, 0-9 and single dashes, at most 64 characters.
        </p>
      )}
    </>
  );
  if (table)
    return (
      <RecordFields
        layout="table"
        labels={[
          'Topic',
          'Occurrences',
          'Description',
          'Variants',
          'Sources',
          'Actions',
        ]}
        rowData={{ 'data-suggestion': s.key }}
        fields={[
          s.topic,
          <>
            {count}
            {s.draft && (
              <span className="pill suggestion-drafted">Draft written</span>
            )}
          </>,
          s.text,
          variants,
          sources,
          actions,
        ]}
      />
    );
  return (
    <article className="work-card suggestion-card" data-suggestion={s.key}>
      <div className="card-heading suggestion-heading">
        <h3>{s.topic}</h3>
        <span className="pill suggestion-count">{count}</span>
        {s.draft && (
          <span className="pill suggestion-drafted">Draft written</span>
        )}
      </div>
      <p className="suggestion-text">{s.text}</p>
      {variants}
      {sources}
      {actions}
    </article>
  );
}

/**
 * Suggestions: repeated work from the last 30 days that no skill covers yet.
 * Make a skill writes a draft into the data folder; nothing is sent to bots.
 */
export function Suggestions({ query }: { query: string }) {
  const { layout, switcher } = useViewLayout('suggestions');
  const { client } = useLedger();
  const [data, setData] = useState<SuggestionsResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<SuggestionMakeResult | null>(null);
  const run = useCallback(
    (task: () => Promise<SuggestionsResponse | void>, fallback: string) => {
      setBusy(true);
      task()
        .then((value) => {
          if (value) setData(value);
          setError('');
        })
        .catch((e: unknown) => setError(message(e, fallback)))
        .finally(() => setBusy(false));
    },
    [],
  );
  const load = useCallback(
    () =>
      run(
        () => client.suggestions.list({}),
        'The suggestions could not be read.',
      ),
    [client, run],
  );
  useEffect(() => load(), [load]);
  // The result names the draft, so the list is updated here instead of read again.
  const make = (s: Suggestion, name: string) =>
    run(async () => {
      const result = await client.suggestions.make({ key: s.key, name });
      setMade(result);
      setData((d) =>
        d && result.name === s.name
          ? {
              ...d,
              suggestions: d.suggestions.map((x) =>
                x.key === s.key ? { ...x, draft: result.path } : x,
              ),
            }
          : d,
      );
    }, 'The draft could not be written.');
  const now = data?.generatedAt ?? new Date().toISOString();
  const shown = useMemo(() => {
    const q = fold(query.trim());
    return (data?.suggestions ?? []).filter(
      (s) =>
        !q ||
        fold(
          [s.topic, s.text, ...s.sources.map((src) => src.title)].join('\n'),
        ).includes(q),
    );
  }, [data, query]);
  const stats: [string, number | string, string][] = data
    ? [
        ['Suggestions', data.suggestions.length, 'Seen 3 or more times'],
        [
          'Done items',
          data.looked.items,
          `Closed in the last ${data.looked.days} days`,
        ],
        [
          'Plans',
          data.looked.plans,
          `Changed in the last ${data.looked.days} days`,
        ],
        ['Skills', data.looked.skills, 'In Rules & skills'],
      ]
    : [];
  const row = (s: Suggestion) => (
    <SuggestionCard
      key={s.key}
      s={s}
      table={layout === 'table'}
      now={now}
      busy={busy}
      onMake={(name) => make(s, name)}
      onDismiss={() =>
        run(
          () => client.suggestions.dismiss({ key: s.key }),
          'It could not be dismissed.',
        )
      }
    />
  );
  return (
    <section className="suggestions-view" aria-label="Suggestions">
      {switcher}
      <div className="sessions-head">
        <p className="muted">
          Work that came up 3 or more times with no skill for it yet, from done
          items and plan steps. Titles are matched roughly; dismiss the ones
          that are not worth a skill.
          {data && <> Read {whenLabel(data.generatedAt, now)}.</>}
        </p>
        <button type="button" onClick={load} disabled={busy}>
          {busy ? 'Reading…' : 'Read again'}
        </button>
      </div>
      {stats.length > 0 && (
        <div className="summary-stats suggestion-stats">
          {stats.map(([label, value, hint]) => (
            <div className="summary-stat" key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
              <small className="muted">{hint}</small>
            </div>
          ))}
        </div>
      )}
      {data && !data.orcaCheckedAt && (
        <section className="banner warning-banner" role="status">
          <span>
            Orca has not been read yet, so done items are missing. Open Bots
            once Orca is running.
          </span>
        </section>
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
      {made && <MadeBanner made={made} onClose={() => setMade(null)} />}
      {data && shown.length === 0 && (
        <div className="empty">
          <h2>No suggestions</h2>
          <p>
            {data.suggestions.length
              ? 'No suggestion matches the search.'
              : 'Nothing came up 3 or more times without a skill. That is good news.'}
          </p>
        </div>
      )}
      {shown.length > 0 &&
        (layout === 'table' ? (
          <DataTable
            items={shown}
            label="Suggestions"
            columns={[
              { label: 'Topic', sort: (s) => s.topic },
              { label: 'Occurrences', sort: (s) => s.sources.length },
              { label: 'Description' },
              { label: 'Variants' },
              { label: 'Sources' },
              { label: 'Actions' },
            ]}
            row={row}
          />
        ) : (
          <div className="suggestion-list">{shown.map(row)}</div>
        ))}
      {data && (
        <p className="muted suggestion-folder">
          Drafts go to <code className="path">{data.draftsDir}</code>. A bot
          finishes a draft and commits it to agent-skills.{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              client.shell
                .openFolder({ target: 'data' })
                .catch((e: unknown) =>
                  setError(message(e, 'The folder could not be opened.')),
                );
            }}
          >
            Open data folder
          </button>
        </p>
      )}
      {data && data.dismissed.length > 0 && (
        <details className="suggestion-dismissed">
          <summary>
            Dismissed <small className="muted">{data.dismissed.length}</small>
          </summary>
          <ul>
            {data.dismissed.map((d) => (
              <li key={d.key} data-dismissed={d.key}>
                <span>{d.topic || d.key}</span>
                <small className="muted">
                  Hidden until{' '}
                  {new Date(d.until).toLocaleDateString('en-GB', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}
                </small>
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={() =>
                    run(
                      () => client.suggestions.restore({ key: d.key }),
                      'It could not be shown again.',
                    )
                  }
                >
                  Show again
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

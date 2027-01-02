import {
  DataTable,
  RecordFields,
  useViewLayout,
} from '../components/ViewLayout';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  BotsResponse,
  MistakesResponse,
  SessionsResponse,
} from '../../shared/contracts';
import { AgentBadge } from '../components/Agents';
import { planRoute } from '../components/ui';
import { fold, placeLabel, planKey, whenLabel } from '../model';
import { useLedger } from '../store';
import {
  botGaps,
  buildToday,
  needsYouCount,
  notKnown,
  type CurrentWork,
  type SourceState,
  type StuckReason,
  type TodayBot,
  type TodayItemRef,
} from '../today';
import { StaleBanner } from './Bots';
import { NoWorkspace, noWorkspace } from './Overview';

const agentName = (agent: string) =>
  ({ claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' })[
    agent.toLowerCase()
  ] ?? agent;

function message(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

/** Reads bots with their open items, sessions and mistakes through the existing calls. */
function useTodayData() {
  const { client } = useLedger();
  const [bots, setBots] = useState<{
    list: BotsResponse;
    items: TodayBot[];
  } | null>(null);
  const [sessions, setSessions] = useState<SessionsResponse | null>(null);
  const [mistakes, setMistakes] = useState<MistakesResponse | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const fail = useCallback(
    (key: string, text: string) => setErrors((e) => ({ ...e, [key]: text })),
    [],
  );
  const botsRound = useRef({ reading: false, again: false });
  const loadBots = useCallback(() => {
    // One round asks for every bot. A change during a round starts one more after it.
    const round = botsRound.current;
    if (round.reading) {
      round.again = true;
      return;
    }
    round.reading = true;
    void (async () => {
      do {
        round.again = false;
        try {
          const list = await client.bots.list({});
          const details = await Promise.allSettled(
            list.bots.map((b) => client.bots.get({ id: b.id })),
          );
          const items = list.bots.map((bot, i) => {
            const d = details[i]!;
            return {
              bot,
              items: d.status === 'fulfilled' ? d.value.items : [],
            };
          });
          const missing = details.filter((d) => d.status === 'rejected').length;
          setBots({ list, items });
          fail(
            'bots',
            missing
              ? `Items of ${missing} bot${missing === 1 ? '' : 's'} could not be read.`
              : '',
          );
        } catch (e) {
          fail('bots', message(e, 'Bots could not be read.'));
        }
      } while (round.again);
      round.reading = false;
    })();
  }, [client, fail]);
  const loadSessions = useCallback(() => {
    client.sessions
      .list({})
      .then((value) => {
        setSessions(value);
        fail('sessions', '');
      })
      .catch((e: unknown) =>
        fail('sessions', message(e, 'Sessions could not be read.')),
      );
  }, [client, fail]);
  const loadMistakes = useCallback(() => {
    client.mistakes
      .list({})
      .then((value) => {
        setMistakes(value);
        fail('mistakes', '');
      })
      .catch((e: unknown) =>
        fail('mistakes', message(e, 'The mistake log could not be read.')),
      );
  }, [client, fail]);
  useEffect(() => {
    loadBots();
    loadSessions();
    loadMistakes();
    const offs = [
      client.bots.onChanged(loadBots),
      client.mistakes.onChanged(loadMistakes),
      client.state.onChanged(loadSessions),
    ];
    const timer = setInterval(loadSessions, 15_000);
    return () => {
      offs.forEach((off) => off());
      clearInterval(timer);
    };
  }, [client, loadBots, loadSessions, loadMistakes]);
  const stateOf = (key: string, value: unknown): SourceState =>
    errors[key] ? 'failed' : value ? 'ready' : 'reading';
  return {
    bots,
    sessions,
    mistakes,
    errors: Object.values(errors),
    sources: {
      // Orca did not answer: the items are from an earlier read, or there are none.
      bots:
        bots && !bots.list.orca.reachable
          ? ('failed' as const)
          : stateOf('bots', bots),
      sessions: stateOf('sessions', sessions),
      mistakes: stateOf('mistakes', mistakes),
    },
  };
}

function ItemLink({ refItem }: { refItem: TodayItemRef }) {
  return (
    <Link to={`/bots/${refItem.botId}/items`} className="today-item-link">
      <strong>#{refItem.item.number}</strong> {refItem.item.title}
    </Link>
  );
}

function StuckRow({ s, now }: { s: StuckReason; now: string }) {
  switch (s.kind) {
    case 'quiet':
      return (
        <li data-stuck="quiet">
          <span className="pill today-why">No event</span>
          <ItemLink refItem={s.ref} />
          <span className="muted">
            {s.ref.botName} · in progress, last event {whenLabel(s.since, now)}
          </span>
        </li>
      );
    case 'waiting':
      return (
        <li data-stuck="waiting">
          <span className="pill today-why">Waiting long</span>
          <ItemLink refItem={s.ref} />
          <span className="muted">
            {s.ref.botName} · waiting since {whenLabel(s.since, now)}
            {s.ref.item.waitingOn && ` on ${s.ref.item.waitingOn}`}
          </span>
        </li>
      );
    case 'worker':
      return (
        <li data-stuck="worker">
          <span className="pill today-why">Worker {s.worker.state}</span>
          <ItemLink refItem={s.ref} />
          <span className="muted">
            {s.ref.botName} · {s.worker.title || s.worker.ref}
          </span>
        </li>
      );
    case 'plan-blocked':
    case 'plan-stale':
      return (
        <li data-stuck={s.kind}>
          <span className="pill today-why">
            {s.kind === 'plan-blocked' ? 'Plan blocked' : 'Plan stale'}
          </span>
          <Link to={planRoute(planKey(s.plan))} className="today-item-link">
            {s.plan.name}
          </Link>
          <span className="muted">
            {s.plan.source === 'repo-task-list'
              ? s.plan.workspace
              : s.plan.projectName || s.plan.workspace}{' '}
            · {s.plan.status}
          </span>
        </li>
      );
  }
}

const stuckText = (s: StuckReason) =>
  'plan' in s
    ? [s.plan.name, s.plan.status, placeLabel(s.plan)].join('\n')
    : [s.ref.botName, s.ref.item.title, String(s.ref.item.number)].join('\n');

function CurrentItems({ c }: { c: CurrentWork }) {
  return (
    <>
      {c.items.length > 0 && (
        <ul className="today-work">
          {c.items.map((i) => (
            <li key={i.uid}>
              <span className="pill bot-status bot-status-in_progress">
                In progress
              </span>{' '}
              #{i.number} {i.title}
            </li>
          ))}
        </ul>
      )}
      {c.other.length > 0 && (
        <ul className="today-work">
          {c.other.map(({ item, worker }) => (
            <li key={item.uid + worker.ref} data-worker-state={worker.state}>
              <span className="pill today-why">
                Worker {worker.state || 'unknown'}
              </span>{' '}
              {worker.title || worker.ref}{' '}
              <span className="muted">
                #{item.number}
                {worker.agent && ` · ${agentName(worker.agent)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {c.workers.length > 0 && (
        <ul className="today-work">
          {c.workers.map(({ item, worker }) => (
            <li key={item.uid + worker.ref}>
              <span className="pill bot-live">Worker running</span>{' '}
              {worker.title || worker.ref}{' '}
              <span className="muted">
                #{item.number}
                {worker.agent && ` · ${agentName(worker.agent)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function Today({ query }: { query: string }) {
  const { snapshot, settings, error: plansError } = useLedger();
  const { layout, switcher } = useViewLayout('today');
  const { bots, sessions, mistakes, errors, sources: read } = useTodayData();
  const now = new Date().toISOString();
  const today = useMemo(() => {
    const plans = snapshot?.state.plans ?? [];
    return buildToday({
      bots: bots?.items ?? [],
      plans,
      stale: snapshot?.stale ?? {},
      sessions: sessions?.sessions ?? [],
      mistakes: mistakes?.mistakes ?? [],
      now: new Date().toISOString(),
    });
  }, [snapshot, bots, sessions, mistakes]);
  const q = fold(query.trim());
  const match = (text: string) => !q || fold(text).includes(q);
  const n = today.needsYou;
  const questions = n.questions.filter((r) =>
    match([r.botName, r.item.title, r.item.question].join('\n')),
  );
  const plans = n.plans.filter((p) => match([p.name, p.status].join('\n')));
  const waiting = n.sessions.filter((s) =>
    match([s.agent, s.workspace, s.waiting, s.cwd].join('\n')),
  );
  const newMistakes = n.mistakes.filter((m) =>
    match([m.what, m.bot.name, m.cause].join('\n')),
  );
  const stuck = today.stuck.filter((s) => match(stuckText(s)));
  const current = today.current.filter((c) =>
    match(
      [
        c.botName,
        ...c.items.map((i) => i.title),
        ...c.workers.map((w) => w.worker.title),
        ...c.other.map((w) => [w.worker.title, w.worker.state].join(' ')),
      ].join('\n'),
    ),
  );
  const sources = {
    ...read,
    plans: plansError
      ? ('failed' as const)
      : snapshot
        ? ('ready' as const)
        : ('reading' as const),
  };
  const count = needsYouCount(today);
  const unknownNeeds = notKnown(
    sources,
    ['plans', 'bots', 'sessions', 'mistakes'],
    count,
  );
  const unknownStuck = notKnown(sources, ['plans', 'bots'], today.stuck.length);
  const unknownCurrent = notKnown(sources, ['bots'], today.current.length);
  const gaps = botGaps(bots?.list.bots ?? [], (at) => whenLabel(at, now));
  const shownCount =
    questions.length + plans.length + waiting.length + newMistakes.length;
  // With a search, show "x of y" when it hides part of a section.
  // No number at all when "0" would only mean "not known yet".
  const counted = (shown: number, total: number, unknown: string) =>
    !total && unknown
      ? ''
      : q && shown !== total
        ? `${shown} of ${total}`
        : String(total);
  return (
    <section className="sessions-view today-view" aria-label="Today">
      {settings && !snapshot?.state.plans.length && noWorkspace(settings) && (
        <NoWorkspace settings={settings} />
      )}
      {bots && <StaleBanner orca={bots.list.orca} />}
      {switcher}
      <div className="sessions-head">
        <p className="muted">
          What needs you, what is stuck and what each bot is doing now. Agent
          Ops only reads it. <Link to="/summary">Plan summary</Link>
        </p>
      </div>
      {errors.filter(Boolean).map((e) => (
        <p key={e} className="session-error" role="alert">
          {e}
        </p>
      ))}
      {gaps.length > 0 && (
        <p className="muted today-gaps" role="note">
          {gaps.join(' ')}
        </p>
      )}
      <section
        className="session-group today-needs"
        aria-label="Needs you today"
      >
        <h3>
          Needs you today{' '}
          <small className="muted">
            {counted(shownCount, count, unknownNeeds)}
          </small>
        </h3>
        {(unknownNeeds || count === 0) && (
          <p className="muted" role="status">
            {unknownNeeds || 'Nothing waits on you.'}
          </p>
        )}
        {count > 0 && shownCount === 0 && (
          <p className="muted">No matches for this search.</p>
        )}
        {questions.length > 0 &&
          (layout === 'table' ? (
            <DataTable
              items={questions}
              label="Questions for you"
              columns={[
                { label: 'Item', sort: (r) => r.item.number },
                { label: 'Bot', sort: (r) => r.botName },
                { label: 'Status' },
                { label: 'Since', sort: (r) => r.item.since },
                { label: 'Question' },
              ]}
              row={(r) => (
                <RecordFields
                  key={r.item.uid}
                  layout="table"
                  labels={['Item', 'Bot', 'Status', 'Since', 'Question']}
                  rowData={{ 'data-item': r.item.uid }}
                  fields={[
                    <ItemLink refItem={r} />,
                    r.botName,
                    'Needs you',
                    whenLabel(r.item.since, now),
                    r.item.question || 'No question recorded',
                  ]}
                />
              )}
            />
          ) : (
            <div className="plan-card-grid">
              {questions.map((r) => (
                <article
                  key={r.item.uid}
                  className="work-card today-question"
                  data-item={r.item.uid}
                >
                  <div className="card-heading">
                    <span className="pill bot-status bot-status-needs_you">
                      Needs you
                    </span>
                    <span>{r.botName}</span>
                    <small className="muted session-when">
                      since {whenLabel(r.item.since, now)}
                    </small>
                  </div>
                  <ItemLink refItem={r} />
                  <p className="bot-item-question">
                    <strong>Question:</strong>{' '}
                    {r.item.question || (
                      <span className="muted">No question recorded</span>
                    )}
                  </p>
                </article>
              ))}
            </div>
          ))}
        {plans.length > 0 && (
          <ul className="today-list" aria-label="Plans waiting for you">
            {plans.map((p) => (
              <li key={planKey(p)} data-plan={planKey(p)}>
                <span className="pill today-why">Plan</span>
                <Link to={planRoute(planKey(p))} className="today-item-link">
                  {p.name}
                </Link>
                <span className="muted">{p.status}</span>
              </li>
            ))}
          </ul>
        )}
        {waiting.length > 0 && (
          <ul className="today-list" aria-label="Waiting sessions">
            {waiting.map((s) => (
              <li key={s.id} data-session={s.id}>
                <span className="pill today-why">Session</span>
                <Link to="/sessions" className="today-item-link">
                  {agentName(s.agent)} in {s.workspace || s.cwd}
                </Link>
                <span className="muted">
                  {s.waiting || 'Waiting for you'} · {whenLabel(s.lastAt, now)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {newMistakes.length > 0 && (
          <ul className="today-list" aria-label="New high-severity mistakes">
            {newMistakes.map((m) => (
              <li key={m.id} data-mistake={m.id}>
                <span className="pill mistake-severity severity-high">
                  High
                </span>
                <Link to="/mistakes" className="today-item-link">
                  {m.what}
                </Link>
                <span className="muted">
                  {m.bot.name || 'No bot'} · {whenLabel(m.at, now)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="session-group today-stuck" aria-label="Stuck">
        <h3>
          Stuck{' '}
          <small className="muted">
            {counted(stuck.length, today.stuck.length, unknownStuck)}
          </small>
        </h3>
        {unknownStuck && <p className="muted">{unknownStuck}</p>}
        {stuck.length ? (
          <ul className="today-list">
            {stuck.map((s, i) => (
              <StuckRow key={i} s={s} now={now} />
            ))}
          </ul>
        ) : today.stuck.length ? (
          <p className="muted">No matches for this search.</p>
        ) : (
          !unknownStuck && <p className="muted">Nothing is stuck.</p>
        )}
      </section>
      <section
        className="session-group today-current"
        aria-label="Current work"
      >
        <h3>
          Current work{' '}
          <small className="muted">
            {counted(current.length, today.current.length, unknownCurrent)}
          </small>
        </h3>
        {unknownCurrent && <p className="muted">{unknownCurrent}</p>}
        {current.length ? (
          layout === 'table' ? (
            <DataTable
              items={current}
              label="Current bot work"
              columns={[
                { label: 'Bot', sort: (c) => c.botName },
                { label: 'Agent', sort: (c) => c.agent },
                { label: 'Status', sort: (c) => Number(c.paused) },
                { label: 'Items and workers' },
              ]}
              row={(c) => (
                <RecordFields
                  key={c.botId}
                  layout="table"
                  labels={['Bot', 'Agent', 'Status', 'Items and workers']}
                  rowData={{ 'data-bot': c.botId }}
                  fields={[
                    <Link to={`/bots/${c.botId}/items`}>{c.botName}</Link>,
                    <AgentBadge name={agentName(c.agent)} />,
                    c.paused ? 'Paused' : '',
                    <CurrentItems c={c} />,
                  ]}
                />
              )}
            />
          ) : (
            <div className="plan-card-grid">
              {current.map((c) => (
                <Link
                  key={c.botId}
                  to={`/bots/${c.botId}/items`}
                  className="work-card today-bot"
                  data-bot={c.botId}
                >
                  <div className="card-heading">
                    <strong className="bot-name">{c.botName}</strong>
                    <AgentBadge name={agentName(c.agent)} />
                    {c.paused && (
                      <span className="pill bot-paused">Paused</span>
                    )}
                  </div>
                  <CurrentItems c={c} />
                </Link>
              ))}
            </div>
          )
        ) : today.current.length ? (
          <p className="muted">No matches for this search.</p>
        ) : (
          !unknownCurrent && (
            <p className="muted">No bot is working on an item right now.</p>
          )
        )}
      </section>
    </section>
  );
}

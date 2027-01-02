// The read-only Agent Ops panel for bots, problems and tasks.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  env,
  IconButton,
  Image,
  KeyValue,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  Skeleton,
  Stack,
  Tab,
  Table,
  Tabs,
  Text,
  type CollapsibleProps,
  type PanelContext
} from 'orca'
import type { Flagged, PlanDetail, PlanRow, Snapshot } from './model'

const snapshot = atom<Snapshot | null>(null)
const failure = atom('')
const notice = atom('')
const busy = atom(false)
const tab = atom('tab', 'bots', { persist: 'plugin' })
const taskView = atom('taskView', 'table', { persist: 'plugin' })
/** Steps of the plans the person opened, by plan key. They are fetched on demand, never pushed. */
type Steps = PlanDetail | 'loading' | 'failed'
/** A cached answer is good only while the plan's file time and step count are the ones it was read for. */
interface StepsEntry {
  modifiedAt: number
  total: number
  state: Steps
}
const planSteps = atom<Record<string, StepsEntry>>({})
const selectedPlan = atom('')
const botSections = atom<Record<string, boolean>>({})
const problemSections = atom<Record<string, boolean>>({})
const expandedWorkspaces = atom<string[]>([])
const pages = atom<Record<string, number>>({})
const selectedItems = atom<Record<string, string>>({})

type Status = 'fine' | 'active' | 'attention'
// Orca's warning Badge uses a 6px round span filled with its status-warning color.
const DOT_SIZE = 6

function statusOf(status: string): Status {
  const normalized = status.split(' - ', 1)[0]!.toLowerCase().replace(/[ _-]/g, '')
  if (['needsyou', 'blocked', 'stuck', 'waitingforowner', 'waitingonowner'].includes(normalized))
    return 'attention'
  if (normalized.startsWith('waiting') ||
      ['inprogress', 'implementing', 'doing', 'reviewing', 'inreview', 'fixingreview', 'testing', 'shipping'].includes(normalized))
    return 'active'
  return 'fine'
}

function StatusDot({ status }: { status: Status }) {
  return (
    <Box width={DOT_SIZE} height={DOT_SIZE} shrink={false}>
      <Image src={`assets/status-${env.theme.colorScheme}-${status}.png`} alt="" />
    </Box>
  )
}

function StatusTitle({ status, title }: { status: Status; title: string }) {
  return (
    <Row gap="sm" align="center">
      <StatusDot status={status} />
      <Text size="sm">{title}</Text>
    </Row>
  )
}

function StatusDisclosure({ status, children, ...props }: CollapsibleProps & { status?: Status }) {
  return (
    <Row gap="sm" align="start">
      {/* Center on the 20px title with 8px of trigger padding on each side, even while expanded. */}
      <Box width={DOT_SIZE} height={36} align="center" justify="center" shrink={false}>
        {status && <StatusDot status={status} />}
      </Box>
      <Box grow minWidth={0}><Collapsible {...props}>{children}</Collapsible></Box>
    </Row>
  )
}

const STATUS_LABEL: Record<string, string> = {
  needs_you: 'Needs you',
  in_progress: 'In progress',
  waiting: 'Waiting',
  planned: 'Planned'
}
const statusLabel = (s: string) => STATUS_LABEL[s] ?? s.replace(/_/g, ' ')
const fmt = (n: number) => n.toLocaleString('en-US')

async function load(name: 'snapshot.get' | 'snapshot.refresh'): Promise<void> {
  set(busy, true)
  try {
    applySnapshot(await plugin.request(name, undefined, { timeoutMs: 60_000 }))
    set(failure, '')
  } catch (e) {
    set(failure, e instanceof Error ? e.message : 'The Agent Ops worker did not answer.')
  } finally {
    set(busy, false)
  }
}

/** The cached steps of a plan, or undefined when none were read for its current file time and step count. */
function stepsOf(p: PlanRow, cache: Record<string, StepsEntry> = read(planSteps)): Steps | undefined {
  const e = cache[p.key]
  return e && e.modifiedAt === p.modifiedAt && e.total === p.total ? e.state : undefined
}

async function loadSteps(p: PlanRow): Promise<void> {
  const known = stepsOf(p)
  if (known === 'loading' || (known && known !== 'failed')) return
  const put = (state: Steps) =>
    set(planSteps, { ...read(planSteps), [p.key]: { modifiedAt: p.modifiedAt, total: p.total, state } })
  put('loading')
  let next: Steps
  try {
    next = await plugin.request('plan.steps', { key: p.key })
  } catch {
    next = 'failed'
  }
  // Drop the answer when a newer snapshot changed this plan while the request ran.
  const current = read(snapshot)?.tasks.plans.find((x) => x.key === p.key)
  if (current && (current.modifiedAt !== p.modifiedAt || current.total !== p.total)) return
  put(next)
}

/** Shows a new snapshot: forgets steps read for an older version of a plan and reloads the open one. */
function applySnapshot(s: Snapshot): void {
  set(snapshot, s)
  const byKey = new Map(s.tasks.plans.map((p) => [p.key, p]))
  const cache = read(planSteps)
  const kept: Record<string, StepsEntry> = {}
  for (const [key, e] of Object.entries(cache)) {
    const p = byKey.get(key)
    if (p && e.modifiedAt === p.modifiedAt && e.total === p.total) kept[key] = e
  }
  if (Object.keys(kept).length !== Object.keys(cache).length) set(planSteps, kept)
  const open = byKey.get(read(selectedPlan))
  if (open && !kept[open.key]) void loadSteps(open)
}
async function jump(workspaceId: string | null): Promise<void> {
  if (!workspaceId) return
  try {
    await plugin.request('workspace.jump', { workspaceId })
    set(notice, '')
  } catch {
    set(notice, 'That workspace could not be shown.')
  }
}

async function openApp(): Promise<void> {
  try {
    const r = await plugin.request('agentops.open')
    set(notice, r.opened ? '' : r.reason)
  } catch {
    set(notice, 'Agent Ops could not be started.')
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('snapshot.changed', (s) => applySnapshot(s)))
  void load('snapshot.get')
}

interface ItemRow {
  key: string
  title: string
  detail: string
  status: Status
}

// Component lists render every row. Page long lists to stay within Orca's component tree limits.
function listPage(label: string, count: number, size: number) {
  const lastPage = Math.max(0, Math.ceil(count / size) - 1)
  const page = Math.min(read(pages)[label] ?? 0, lastPage)
  const start = page * size
  const end = Math.min(start + size, count)
  const go = (index: number) => set(pages, { ...read(pages), [label]: index })
  return {
    start,
    end,
    controls: lastPage > 0 && (
      <Row justify="between" gap="xs">
        <Text size="xs" muted>{`${start + 1}–${end} of ${count}`}</Text>
        <Row gap="xs">
          <Button size="xs" variant="ghost" disabled={page === 0} onPress={() => go(page - 1)}>Previous</Button>
          <Button size="xs" variant="ghost" disabled={page === lastPage} onPress={() => go(page + 1)}>Next</Button>
        </Row>
      </Row>
    )
  }
}

function ItemTable({ label, rows }: { label: string; rows: ItemRow[] }) {
  const page = listPage(label, rows.length, 50)
  const shown = rows.slice(page.start, page.end)
  const selectedKey = read(selectedItems)[label]
  const selected = shown.find((row) => row.key === selectedKey) ?? shown[0]
  // Native table cells provide ellipsis and the full title on hover for plain text.
  return (
    <Stack gap="xs">
      <Table
        label={label}
        maxHeight="none"
        columns={[{ key: 'title', label: 'Item' }]}
        rows={shown.map((row) => ({ key: row.key, cells: { title: `• ${row.title}` } }))}
        selectionMode="single"
        selected={selected ? [selected.key] : []}
        onSelectionChange={({ keys }) => set(selectedItems, { ...read(selectedItems), [label]: keys[0] ?? '' })}
      />
      {page.controls}
      {selected?.detail && (
        <Row align="start" gap="xs">
          <Box height={16} justify="center" shrink={false}>
            <StatusDot status={selected.status} />
          </Box>
          <Text size="xs" muted>{selected.detail}</Text>
        </Row>
      )}
    </Stack>
  )
}

function FlaggedItems({ label, rows }: { label: string; rows: Flagged[] }) {
  return (
    <ItemTable label={label} rows={rows.map((r) => ({
      key: `${r.bot}-${r.number}`,
      title: `${r.bot} #${r.number} ${r.title}`,
      detail: r.detail,
      status: 'attention'
    }))} />
  )
}

function disclosureControls(state: typeof botSections, defaults: Record<string, boolean>) {
  const values = read(state)
  const open = (id: string) => values[id] ?? defaults[id] ?? false
  const expand = Object.keys(defaults).every((id) => !open(id))
  return {
    control: (id: string) => ({
      open: open(id),
      onChange: (value: boolean) => set(state, { ...read(state), [id]: value })
    }),
    toggleAll: (
      <Row justify="end">
        <Button size="sm" variant="ghost" onPress={() => set(state, Object.fromEntries(Object.keys(defaults).map((id) => [id, expand])))}>
          {expand ? 'Expand all' : 'Collapse all'}
        </Button>
      </Row>
    )
  }
}

function BotsTab({ s }: { s: Snapshot }) {
  const botPage = listPage('Bots', s.bots.length, 15)
  const { control, toggleAll } = disclosureControls(botSections, {
    ...(s.counts.needsYou ? { needsYou: true } : {}),
    ...(s.counts.stuck ? { stuck: true } : {}),
    bots: true,
    ...Object.fromEntries(s.bots.map((b) => [`bot:${b.id}`, false])),
    live: false, tools: false, tokens: false
  })
  return (
    <Stack gap="md">
      {toggleAll}
      {s.counts.needsYou ? (
        <Collapsible title={`Needs you (${s.counts.needsYou})`} {...control('needsYou')}>
          <FlaggedItems label="Needs you" rows={s.needsYou} />
        </Collapsible>
      ) : (
        <Text muted size="sm">Nothing needs you right now.</Text>
      )}
      {s.counts.stuck > 0 && (
        <Collapsible title={`Stuck (${s.counts.stuck})`} {...control('stuck')}>
          <FlaggedItems label="Stuck" rows={s.stuck} />
        </Collapsible>
      )}
      <Collapsible title={`Bots (${s.bots.length})`} {...control('bots')}>
        {s.bots.length === 0 ? (
          <Text muted size="sm">No bots found in Orca.</Text>
        ) : (
          <Stack gap="sm">
            {s.bots.slice(botPage.start, botPage.end).map((b) => {
              const stuck = b.stuck ?? s.stuck.some((r) => r.bot === b.name)
              const statuses = Object.entries(b.open).filter(([, n]) => n > 0).map(([status]) => statusOf(status))
              const status = b.server ? undefined : b.unread || stuck || statuses.includes('attention') ? 'attention'
                : statuses.includes('active') ? 'active' : 'fine'
              const state = b.server ? `On Orca server ${b.server}`
                : b.unread ? 'Out of date'
                : status === 'attention' ? 'Needs attention' : status === 'active' ? 'Work underway' : 'Fine'
              const disclosure = control(`bot:${b.id}`)
              return (
                <StatusDisclosure
                  key={b.id}
                  status={status}
                  title={b.name}
                  {...disclosure}
                  description={[
                    state,
                    b.agent || 'No agent',
                    b.paused ? 'paused' : '',
                    b.server ? 'items not read' : `${Object.values(b.open).reduce((a, n) => a + n, 0)} open`,
                    b.open.needs_you ? `${b.open.needs_you} need you` : ''
                  ].filter(Boolean).join(' · ')}
                >
                  {disclosure.open && (
                    <Stack gap="sm">
                      {b.unread && (
                        <Text size="xs" muted>
                          {`${b.unread.checkedAt ? `Items from ${new Date(b.unread.checkedAt).toLocaleString('en-GB')}.` : 'Never read.'} ${b.unread.error}`}
                        </Text>
                      )}
                      {b.server && <Text size="xs" muted>This bot lives on another computer. Agent Ops reads only this PC's bots.</Text>}
                      {!b.server && <KeyValue
                        items={[
                          { label: 'Needs you', value: b.open.needs_you ?? 0, tone: b.open.needs_you ? 'accent' : undefined },
                          { label: 'In progress', value: b.open.in_progress ?? 0 },
                          { label: 'Waiting', value: b.open.waiting ?? 0 },
                          { label: 'Planned', value: b.open.planned ?? 0 },
                          { label: 'Readiness', value: b.readiness }
                        ]}
                      />}
                      {b.items.length ? (
                        <ItemTable label={`${b.name} open items`} rows={b.items.slice(0, 15).map((i) => {
                          const itemStuck = i.stuck ?? s.stuck.some((r) => r.bot === b.name && r.number === i.number)
                          return {
                            key: String(i.number),
                            title: `#${i.number} ${i.title}`,
                            detail: [itemStuck ? 'Stuck' : '', statusLabel(i.status), i.question || i.waitingOn].filter(Boolean).join(' · '),
                            status: statusOf(itemStuck ? 'stuck' : i.status)
                          }
                        })} />
                      ) : !b.server && (
                        <Text muted size="sm">No open items.</Text>
                      )}
                    </Stack>
                  )}
                </StatusDisclosure>
              )
            })}
            {botPage.controls}
          </Stack>
        )}
      </Collapsible>
      <Collapsible title={`Live workspaces (${s.live.length})`} {...control('live')}>
        {s.live.length ? (
          <List label="Live workspaces">
            {s.live.map((w) => (
              <ListItem
                key={w.id}
                icon="agent"
                title={w.name}
                description={w.state === 'permission' ? 'Waiting for permission · click to show' : 'Agent working · click to show'}
                onPress={() => jump(w.id)}
              />
            ))}
          </List>
        ) : (
          <Text muted size="sm">No agent is working right now.</Text>
        )}
      </Collapsible>
      <Collapsible title="Tool and MCP use" {...control('tools')} description={`Counted since ${new Date(s.usage.since).toLocaleDateString('en-GB')}`}>
        <Table
          label="Tool and MCP use"
          maxHeight="none"
          emptyText="No tool calls seen yet. Counts start when the plugin is running."
          columns={[
            { key: 'name', label: 'Name', minWidth: 'sm' },
            { key: 'kind', label: 'Kind', width: 'xs' },
            { key: 'count', label: 'Calls', align: 'end', width: 'xs' },
            { key: 'last', label: 'Last', width: 'sm', hideBelow: 'sm' }
          ]}
          rows={s.usage.rows.slice(0, 200).map((r) => ({
            key: `${r.kind}:${r.name}`,
            cells: {
              name: r.name,
              kind: r.kind === 'mcp' ? 'MCP' : r.kind === 'skill' ? 'Skill' : 'Tool',
              count: r.count,
              last: { type: 'relative', at: r.lastAt, format: 'short' }
            }
          }))}
        />
      </Collapsible>
      <Collapsible
        title="Tokens"
        {...control('tokens')}
        description={
          s.tokens.available
            ? `${fmt(s.tokens.total)} tokens in the ${s.tokens.sessions} newest sessions`
            : 'Agent Session History could not be read'
        }
      >
        <Table
          label="Tokens by workspace"
          maxHeight="none"
          emptyText="No sessions."
          columns={[
            { key: 'workspace', label: 'Workspace', minWidth: 'sm' },
            { key: 'sessions', label: 'Sessions', align: 'end', width: 'xs' },
            { key: 'tokens', label: 'Tokens', align: 'end', width: 'sm' }
          ]}
          rows={s.tokens.rows.map((r, i) => ({
            key: r.workspaceId ?? `none-${i}`,
            cells: { workspace: r.workspace, sessions: r.sessions, tokens: fmt(r.tokens) }
          }))}
          onRowAction={({ key }) => jump(s.tokens.rows.find((r) => r.workspaceId === key)?.workspaceId ?? null)}
        />
      </Collapsible>
    </Stack>
  )
}

function ProblemsTab({ s }: { s: Snapshot }) {
  const p = s.problems
  const { control, toggleAll } = disclosureControls(problemSections, {
    ...(p.mistakesAvailable && p.recent.length ? { recent: false } : {}),
    proof: p.doneWithoutProof.length > 0
  })
  return (
    <Stack gap="md">
      {toggleAll}
      {!p.mistakesAvailable ? (
        <EmptyState
          icon="bug"
          title="No mistake log yet"
          description="Mistakes show here once agents log them with agent-ops --mistake."
        />
      ) : (
        <>
          <Table
            label="Mistakes by cause"
            maxHeight="none"
            emptyText="No mistakes in the last 30 days."
            columns={[
              { key: 'cause', label: 'Cause', minWidth: 'sm' },
              { key: 'week', label: 'This week', align: 'end', width: 'xs' },
              { key: 'lastWeek', label: 'Last week', align: 'end', width: 'xs', hideBelow: 'sm' },
              { key: 'days30', label: '30 days', align: 'end', width: 'xs' }
            ]}
            rows={p.causes.map((c) => ({
              key: c.cause,
              cells: {
                cause: c.recurring ? `${c.cause} (recurring)` : c.cause,
                week: c.week,
                lastWeek: c.lastWeek,
                days30: c.days30
              }
            }))}
          />
          {p.causes.some((c) => c.recurring) && (
            <Callout tone="warning" title="Recurring">
              {p.causes
                .filter((c) => c.recurring)
                .map((c) => c.cause)
                .join(', ')}
            </Callout>
          )}
          {p.recent.length > 0 && (
            <Collapsible title={`Recent mistakes (${p.recent.length})`} {...control('recent')}>
              <List label="Recent mistakes">
                {p.recent.map((m, i) => (
                  <ListItem
                    key={`${m.at}-${i}`}
                    icon={m.severity === 'high' ? 'error' : 'bug'}
                    title={m.what || m.cause}
                    description={`${m.bot || 'Unknown bot'} · ${m.cause} · ${m.severity}`}
                  />
                ))}
              </List>
            </Collapsible>
          )}
        </>
      )}
      <Collapsible title={`Done without proof, 7 days (${p.doneWithoutProof.length})`} {...control('proof')}>
        {!p.proofsAvailable ? (
          <Text muted size="sm">No proof log yet: agents add proof with agent-ops --proof.</Text>
        ) : p.doneWithoutProof.length ? (
          <FlaggedItems label="Done without proof" rows={p.doneWithoutProof} />
        ) : (
          <Text muted size="sm">Every item closed this week has proof.</Text>
        )}
      </Collapsible>
    </Stack>
  )
}

function StepsView({ plan }: { plan: PlanRow }) {
  const planKey = plan.key
  const d = stepsOf(plan)
  if (!d) return <Text muted size="sm">Select a plan to see its steps.</Text>
  if (d === 'loading') return <Skeleton lines={3} label="Loading steps" />
  if (d === 'failed') return <Text muted size="sm">The steps could not be read: the file may have moved.</Text>
  if (!d.steps.length) return <Text muted size="sm">This plan has no steps.</Text>
  return (
    <Stack gap="xs">
      <List label="Plan steps">
        {d.steps.map((st, i) => (
          <ListItem key={`${planKey}:${i}`}>
            <StatusTitle status={statusOf(st.status)} title={st.text || '(empty step)'} />
            <Text muted size="xs">{st.status}</Text>
          </ListItem>
        ))}
      </List>
      {d.total > d.steps.length && (
        <Text muted size="xs">
          Showing the first {d.steps.length} of {d.total} steps.
        </Text>
      )}
    </Stack>
  )
}

function PlanDisclosure({ plan, showWorkspace }: { plan: PlanRow; showWorkspace?: boolean }) {
  const open = read(selectedPlan) === plan.key
  const status = plan.label || (plan.readOnly ? 'Read-only' : 'No status')
  const description = [
    status,
    plan.readOnly && status !== 'Read-only' ? 'Read-only' : '',
    plan.total ? `${plan.done}/${plan.total} steps` : '',
    showWorkspace ? plan.workspace : ''
  ].filter(Boolean).join(' · ')

  return (
    <StatusDisclosure
      title={plan.name}
      description={description}
      status={!plan.readOnly && plan.label.trim() ? statusOf(plan.label) : undefined}
      open={open}
      onChange={(next) => {
        set(selectedPlan, next ? plan.key : '')
        if (next) void loadSteps(plan)
      }}
    >
      {open && (
        <Stack gap="xs">
          {plan.workspaceId && (
            <Button size="sm" variant="ghost" icon="folder" onPress={() => jump(plan.workspaceId)}>Show workspace</Button>
          )}
          <StepsView plan={plan} />
        </Stack>
      )}
    </StatusDisclosure>
  )
}

function TasksTab({ s }: { s: Snapshot }) {
  const grouped = read(taskView) === 'tree'
  if (!s.tasks.available)
    return (
      <EmptyState
        icon="file-text"
        title="No Tasks folder"
        description={s.tasks.dir ? `Not found: ${s.tasks.dir}` : 'Choose a Tasks folder in Agent Ops Settings.'}
      />
    )
  const plans = s.tasks.plans
  const groups = grouped ? groupByWorkspace(s) : []
  const expanded = read(expandedWorkspaces)
  const anyExpanded = groups.some(([ws]) => expanded.includes(ws))
  const { counts } = s.tasks
  return (
    <Stack gap="sm">
      <Text muted size="sm">
        {counts.shown < counts.open
          ? `Newest ${counts.shown} of ${counts.open} open plans`
          : `${counts.open} open ${counts.open === 1 ? 'plan' : 'plans'}`}
        {!!counts.readOnly && ` · ${counts.readOnly} read-only`}
        {` · ${counts.closed} done or closed`}
        {counts.unread > 0 && `, ${counts.unread} older plans were not read`}
      </Text>
      <Row justify="between" gap="xs" wrap>
        <Select
          label="View"
          labelHidden
          value={grouped ? 'tree' : 'table'}
          options={[
            { value: 'table', label: 'List' },
            { value: 'tree', label: 'By workspace' }
          ]}
          onChange={(v) => set(taskView, v)}
        />
        {groups.length > 0 && (
          <Button size="sm" variant="ghost" onPress={() => set(expandedWorkspaces, anyExpanded ? [] : groups.map(([ws]) => ws))}>
            {anyExpanded ? 'Collapse all' : 'Expand all'}
          </Button>
        )}
      </Row>
      {s.tasks.sourceProblems?.map((text, index) => <Text key={String(index)} size="xs" muted>{text}</Text>)}
      {plans.length === 0 && <Text muted size="sm">No open plans in the Tasks folder.</Text>}
      {grouped ? groups.map(([ws, list]) => {
        const open = expanded.includes(ws)
        return (
          <Collapsible
            key={ws}
            title={ws}
            open={open}
            onChange={(next) => set(expandedWorkspaces, next
              ? [...new Set([...read(expandedWorkspaces), ws])]
              : read(expandedWorkspaces).filter((name) => name !== ws))}
          >
            {open && list.map((plan) => <PlanDisclosure key={plan.key} plan={plan} />)}
          </Collapsible>
        )
      }) : plans.map((plan) => <PlanDisclosure key={plan.key} plan={plan} showWorkspace />)}
    </Stack>
  )
}

function groupByWorkspace(s: Snapshot): [string, Snapshot['tasks']['plans']][] {
  const groups = new Map<string, Snapshot['tasks']['plans']>()
  for (const p of s.tasks.plans) groups.set(p.workspace, [...(groups.get(p.workspace) ?? []), p])
  return [...groups.entries()]
}
export default function Panel() {
  const s = read(snapshot)
  const error = read(failure)
  const note = read(notice)
  const loading = read(busy)
  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs">
          <Badge tone={s?.counts.needsYou ? 'accent' : 'neutral'}>{s ? `${s.counts.needsYou} need you` : '-'}</Badge>
          <Badge tone={s?.counts.stuck ? 'warning' : 'neutral'}>{s ? `${s.counts.stuck} stuck` : '-'}</Badge>
        </Row>
        <Row gap="xs">
          <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" disabled={loading} onPress={() => load('snapshot.refresh')} />
          <IconButton icon="open-external" label="Open Agent Ops" tooltip="Open Agent Ops" size="sm" variant="outline" onPress={openApp} />
        </Row>
      </Row>
      {error && (
        <Callout tone="danger" title="Could not load">
          {error}
        </Callout>
      )}
      {note && <Callout tone="warning">{note}</Callout>}
      {s?.notice && <Callout tone="warning">{s.notice}</Callout>}
      {s && !s.orca.ok && (
        <Callout tone="warning" title="Orca did not answer">
          Showing the last data Agent Ops read. {s.orca.error}
        </Callout>
      )}
      {!s ? (
        <Skeleton lines={6} label="Loading Agent Ops" />
      ) : (
        <Tabs label="Agent Ops" value={read(tab)} onChange={(v) => set(tab, v)}>
          <Tab value="bots" label="Bots">
            <BotsTab s={s} />
          </Tab>
          <Tab value="problems" label="Problems">
            <ProblemsTab s={s} />
          </Tab>
          <Tab value="tasks" label="Tasks">
            <TasksTab s={s} />
          </Tab>
        </Tabs>
      )}
      {s && (
        <Box direction="row" gap="xs">
          <Text muted size="xs">
            Read-only. Checked <RelativeTime at={s.checkedAt} format="short" muted />
          </Text>
        </Box>
      )}
    </Stack>
  )
}

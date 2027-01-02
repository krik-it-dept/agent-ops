// The read-only snapshot the worker builds and the panel draws. Plain JSON only:
// it crosses plugin.request and panels.post.

export type ItemStatus = 'needs_you' | 'in_progress' | 'waiting' | 'planned' | string;

export interface OpenItem {
  number: number;
  title: string;
  status: ItemStatus;
  question: string;
  waitingOn: string;
  stuck?: boolean;
  /** Milliseconds since the epoch of the last activity, 0 when unknown. */
  lastActivityAt: number;
}

export interface BotRow {
  id: string;
  name: string;
  agent: string;
  paused: boolean;
  /** Set for a bot on a paired Orca server: its items are not read. */
  server?: string;
  /** Set when Orca could not read this bot: its rows are from `checkedAt`, 0 when it was never read. */
  unread?: { checkedAt: number; error: string };
  stuck?: boolean;
  open: Record<string, number>;
  items: OpenItem[];
  /** Plain words about readiness, or why it is not measured. */
  readiness: string;
}

export interface TokenRow {
  workspace: string;
  workspaceId: string | null;
  sessions: number;
  messages: number;
  tokens: number;
}

export interface Flagged {
  bot: string;
  number: number;
  title: string;
  /** The question for needs-you items, the reason for stuck ones. */
  detail: string;
  since: number;
}

export interface CauseRow {
  cause: string;
  week: number;
  lastWeek: number;
  days30: number;
  recurring: boolean;
}

export interface Problems {
  /** False when no mistake log folder exists yet (the mistake log is not set up). */
  mistakesAvailable: boolean;
  proofsAvailable: boolean;
  causes: CauseRow[];
  recent: { at: number; bot: string; cause: string; severity: string; what: string }[];
  doneWithoutProof: Flagged[];
}

export interface PlanRow {
  key: string;
  workspace: string;
  name: string;
  label: string;
  readOnly?: boolean;
  done: number;
  total: number;
  /** The Orca workspace with the same folder name, when one exists. */
  workspaceId: string | null;
  /** Last change of the plan file, in milliseconds since the epoch; 0 when unknown. */
  modifiedAt: number;
}

/** The steps of one plan. Not part of the snapshot: the panel asks for them with `plan.steps`. */
export interface PlanDetail {
  steps: { status: string; text: string }[];
  /** All steps in the file; `steps` stops at the worker's cap. */
  total: number;
}

/** How many plans the Tasks folder holds. The snapshot lists only the newest open ones. */
export interface PlanCounts {
  total: number;
  open: number;
  closed: number;
  readOnly?: number;
  /** Plans listed in `tasks.plans`. */
  shown: number;
  /** Plan files left unread by the worker's read budget (they are in `total`, not in open or closed). */
  unread: number;
}

export interface UsageRow {
  name: string;
  kind: 'mcp' | 'skill' | 'tool';
  count: number;
  agents: string[];
  lastAt: number;
}

export interface LiveWorkspace {
  id: string;
  name: string;
  state: string;
  lastActivityAt: number;
}

export interface Snapshot {
  checkedAt: number;
  orca: { ok: boolean; error: string };
  bots: BotRow[];
  needsYou: Flagged[];
  stuck: Flagged[];
  /** The real totals: 
eedsYou and stuck are capped when a push is too big, these are not. */
  counts: { needsYou: number; stuck: number };
  problems: Problems;
  /** `plans` is capped (newest open plans first); `counts` covers the whole folder. */
  tasks: { dir: string; available: boolean; counts: PlanCounts; plans: PlanRow[]; sourceProblems?: string[] };
  live: LiveWorkspace[];
  usage: { since: number; rows: UsageRow[] };
  /** From Orca's Agent Session History; `available` is false when it cannot be read. */
  tokens: { available: boolean; total: number; sessions: number; rows: TokenRow[] };
  /** Where Agent Ops is installed, '' when it is not. */
  appPath: string;
  /** Set when the lists were left out because the push was still too big. */
  notice?: string;
}

export function statusText(s: Snapshot): string {
  const parts = [`${s.counts.needsYou} need you`];
  if (s.counts.stuck) parts.push(`${s.counts.stuck} stuck`);
  return parts.join(' · ');
}

import type {
  TaskListProblem,
  TaskListSource,
} from '../../../orca-plugin/src/task-lists';
export type { TaskListProblem, TaskListSource };

export type ISOTime = string;
export type PlanKey = string; // project/repo/name, or unambiguous legacy repo/name for lookup
export const PLAN_STATES = [
  'Planning',
  'Implementing',
  'Reviewing',
  'Fixing review',
  'Testing',
  'Waiting for CI',
  'Waiting for owner',
  'Shipping',
  'Blocked',
  'Done',
] as const;
export type PlanState = (typeof PLAN_STATES)[number];
export type ProjectId = string; // /^[a-z0-9][a-z0-9-]{0,39}$/; configured id cannot be "tasks"
export type TargetId = string; // same pattern; look up in config, never derive a path from input id
export type Revision = string; // /^[a-f0-9]{64}$/
export type Empty = Record<string, never>;
export type ErrorCode =
  | 'INVALID_REQUEST'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'READ_ONLY'
  | 'BUSY'
  | 'INSIDE_WORKSPACE'
  | 'CONTAINS_WORKSPACE'
  | 'REVISION_CHANGED'
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'IO_ERROR'
  | 'REFRESH_FAILED'
  | 'INTERNAL';
export interface AppError {
  code: ErrorCode;
  message: string; // plain owner-facing sentence, not a stack/child output
  retryable: boolean;
  correlationId?: string; // local log lookup, no paths or secret
}
export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

export type StepStatus =
  'todo' | 'doing' | 'done' | 'partial' | 'blocked' | 'waiting';
export interface Step {
  status: StepStatus;
  text: string;
  line: number;
  milestone: string;
  index: number;
  /** Agents named in the step's `<!-- Executors: A, B -->` comment (also `Executor:`); canonical names. */
  executors?: string[];
}
/** The lifecycle event an agent reported for one run of work. */
export type RunEvent = 'start' | 'progress' | 'done' | 'blocked' | 'stopped';
/**
 * AgentRun is one run of work an agent reported for a plan (through the report
 * command), summarised by its latest event. Agents record runs; the app only
 * reads them and never assigns work.
 */
export interface AgentRun {
  runId: string;
  /** Canonical agent name (Claude, Codex, Gemini, Antigravity, Cursor, Copilot) or the reported name. */
  agent: string;
  /** The coordinating agent, '' when not reported. */
  coordinator: string;
  role: 'coordinator' | 'executor';
  /** The latest event of the run. */
  event: RunEvent;
  /** Latest event is start or progress and is recent enough to count as working now. */
  active: boolean;
  startedAt: ISOTime;
  updatedAt: ISOTime;
  /** The checklist step the run worked on, when reported. */
  step: { line: number; text: string; milestone: string } | null;
  /** The latest reported result or blocking reason, plain text. */
  result: string;
}
export interface Decision {
  key: string;
  when: string;
  text: string;
}
export interface Question {
  key: string;
  when: string;
  ask: string;
  answer: string;
  open: boolean;
}
export interface Milestone {
  id: string;
  title: string;
  state: StepStatus | '';
  summary: string;
  progress: { done: number; total: number };
  steps: Step[];
}
export interface Plan {
  project: string;
  projectName: string;
  repo: string;
  root: string;
  gh: string;
  name: string;
  owner: string;
  goal: string;
  spec: string;
  next: string;
  status: string;
  tone: 'doing' | 'review' | 'test' | 'pending' | 'bad' | 'ok' | 'idle';
  step: number;
  mtime: ISOTime;
  revision: Revision;
  decisions: Decision[];
  questions: Question[];
  milestones: Milestone[];
  steps: Step[];
  source: 'tasks' | 'legacy' | 'repo-task-list';
  workspace: string;
  file: string;
  /** The coordinating agent from the plan's `Agent:` line, '' when absent. */
  agent?: string;
  /** Reported runs for this plan, newest first. */
  runs?: AgentRun[];
}
export interface ProjectResult {
  id: string;
  name: string;
  path: string;
  kind: 'repo' | 'folder' | 'tasks';
  status: 'ok' | 'missing' | 'error';
  message: string;
  repos: number;
  plans: number;
}
export interface Repo {
  project: string;
  name: string;
  root: string;
  gh: string;
  plans: number;
  worktrees: { path: string; branch: string }[];
}
export interface PlanDiagnostic {
  project: string;
  repo: string;
  plan: string;
  file: string;
  kind:
    | 'unreadable'
    | 'too-large'
    | 'invalid-utf8'
    | 'unclosed-fence'
    | 'folder-unreadable'
    | 'duplicate';
  message: string;
}
export interface Overview {
  generatedAt: ISOTime;
  projects: ProjectResult[];
  repos: Repo[];
  plans: Plan[];
  diagnostics: PlanDiagnostic[];
}
// Baseline initial/no-source envelopes can omit repos/diagnostics/generatedAt.
// Tolerate these only on retained old input; new collector output is Overview.
export type OverviewSnapshot =
  | Overview
  | {
      plans: [];
      generatedAt?: ISOTime;
      projects?: ProjectResult[];
      repos?: [];
      diagnostics?: [];
    };
export type ActivityKind =
  | 'new'
  | 'closed'
  | 'moved'
  | 'status'
  | 'done'
  | 'doing'
  | 'blocked'
  | 'partial'
  | 'decision'
  | 'question'
  | 'answer'
  | 'milestone'
  | 'waiting'
  | 'stale'
  /** An agent reported a run start (text: the step, extra: the result so far, actor: the agent). */
  | 'run-started'
  /** An agent reported a run done or stopped (extra: its result). */
  | 'run-finished'
  /** An agent reported a run blocked (extra: what blocks it). */
  | 'run-blocked';
export interface Activity {
  ts: ISOTime;
  project?: string;
  repo: string;
  plan: string;
  kind: ActivityKind;
  text: string;
  extra?: string;
  actor: string;
}
export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  kind: 'repo' | 'folder';
  enabled: boolean;
  status: 'ok' | 'missing' | 'error' | 'disabled' | 'pending';
  message?: string;
  repos: number;
  plans: number;
}
export interface CrashNotice {
  time: ISOTime;
  kind: string;
  version: string;
  count: number;
}
export interface StateResponse {
  generation: number; // new monotonically increasing in-process publication id
  appVersion: string;
  state: OverviewSnapshot;
  activity: Activity[];
  now: ISOTime;
  error: string;
  stale: Record<PlanKey, boolean>;
  setupRequired: boolean;
  projects: ProjectSummary[];
  warnings: string[];
  crash: CrashNotice | null;
}

export type Theme = 'system' | 'light' | 'dark';
export type TextSize = 'small' | 'default' | 'large' | 'larger';
export interface Project {
  id: ProjectId;
  path: string;
  name: string;
  kind: 'repo' | 'folder';
  enabled: boolean;
  addedAt: ISOTime;
}
export interface RepoInfo {
  name: string;
  path: string;
  hasTasks: boolean;
  planCount: number;
}
export interface SettingsProject extends Project {
  exists: boolean;
  error?: string;
  repos: RepoInfo[];
}
export const CARD_VIEWS = [
  'today',
  'overview',
  'attention',
  'board',
  'bots',
  'botItems',
  'sessions',
  'mistakes',
  'suggestions',
  'scorecard',
  'catalog',
  'mcp',
] as const;
export type CardView = (typeof CARD_VIEWS)[number];
export type ViewLayout = 'cards' | 'table';
export type ViewLayouts = Partial<Record<CardView, ViewLayout>>;

export function isViewLayout(value: unknown): value is ViewLayout {
  return value === 'cards' || value === 'table';
}

export function readViewLayouts(value: unknown): ViewLayouts {
  if (!value || typeof value !== 'object') return {};
  const input = value as Record<string, unknown>;
  const layouts: ViewLayouts = {};
  for (const view of CARD_VIEWS) {
    const layout = input[view];
    if (Object.hasOwn(input, view) && isViewLayout(layout))
      layouts[view] = layout;
  }
  return layouts;
}

export interface Settings {
  viewLayouts?: ViewLayouts;
  readOnlyTaskSources?: (TaskListSource & {
    status: 'available' | TaskListProblem;
  })[];
  setupRequired: boolean;
  setupComplete: boolean;
  notifications: boolean;
  theme: Theme;
  textSize: TextSize;
  shortcuts: boolean;
  /** Agent Ops keeps its session hooks in Claude Code settings. */
  claudeHooks: boolean;
  /** The Agent data folder holding logs\mistakes and logs\proofs; '' means the data folder. */
  agentDataDir: string;
  /** Thresholds of the scorecard's readiness badge. */
  readiness: ReadinessThresholds;
  startWithWindows: boolean;
  startupManaged: boolean;
  dataDir: string;
  configFile: string;
  tasksDir: string;
  tasksDirSuggested: string;
  legacyPlanCount: number;
  previousTasksDir: string;
  previousPlanCount: number;
  projectsOverridden: string;
  warning: string;
  readOnly: string;
  version: string;
  projects: SettingsProject[];
}
export interface SettingsPatch {
  readOnlyTaskSources?: TaskListSource[];
  viewLayout?: { view: CardView; layout: ViewLayout };
  notifications?: boolean;
  setupComplete?: boolean;
  startWithWindows?: boolean;
  theme?: Theme;
  textSize?: TextSize;
  shortcuts?: boolean;
  claudeHooks?: boolean;
  agentDataDir?: string;
  readiness?: Partial<ReadinessThresholds>;
  tasksDir?: string;
  allowInsideWorkspace?: boolean;
  moveExisting?: boolean;
}
export interface PlanMove {
  key: PlanKey;
  from: string;
  to: string;
  ok: boolean;
  error?: string;
}
export interface MoveReport {
  results: PlanMove[];
  moved: number;
  failed: number;
  backup: string;
}
export type SettingsSetResponse = Settings &
  Partial<MoveReport> & { moveError?: string };
export type MoveResponse = MoveReport & { settings: Settings };
export interface WorkspaceAddResponse {
  project: Project;
  kind: 'repo' | 'folder';
  name: string;
  repos: RepoInfo[];
  settings: Settings;
}

export interface IntegrationTarget {
  id: TargetId;
  label: string;
  skillDir: string;
  instructionFile?: string;
  instructionBlock: boolean;
  enabled: boolean;
  source: 'detected' | 'custom';
  addedAt?: ISOTime;
  version?: number;
  sha256?: string;
  installedAt?: ISOTime;
  kept?: string;
  instructionSha256?: string;
  legacySha256?: string;
}
export interface AppConfig {
  version: 1;
  setupComplete: boolean;
  projects: Project[];
  tasksDir?: string;
  previousTasksDir?: string;
  notifications: boolean;
  theme?: Theme | '';
  textSize?: TextSize;
  shortcuts: boolean;
  pickerDirectory?: string;
  integrations?: IntegrationTarget[];
  integrationsSeeded?: boolean;
}
export type SkillState =
  | 'missing-folder'
  | 'not-installed'
  | 'installed'
  | 'update-available'
  | 'modified';
export type InstructionState =
  'none' | 'missing-folder' | 'off' | 'on' | 'outdated' | 'modified';
export interface TargetStatus {
  id: TargetId;
  label: string;
  skillDir: string;
  skillFile: string;
  enabled: boolean;
  source: 'detected' | 'custom';
  state: SkillState;
  installedVersion: number;
  kept: boolean;
  instructions: { path: string; state: InstructionState; line: string };
}
export interface IntegrationSuggestion {
  client: 'claude' | 'codex' | 'gemini' | 'orca';
  label: string;
  skillDir: string;
  instructionFile?: string;
}
export interface ClientWrite {
  file: string;
  backup?: string;
  before?: string;
  after?: string;
}
export interface MigrationResult {
  version: number;
  at: ISOTime;
  done: boolean;
  backup: string;
  attempts?: number;
  nextRetryAt?: ISOTime;
  configCopied?: boolean;
  hooksRemoved?: string[];
  blocksRemoved?: string[];
  skillsReplaced?: string[];
  kept?: string[];
  deleted?: string[];
  checklist?: { file: string; line: number; text: string }[];
  errors?: string[];
  writes?: ClientWrite[];
  previous?: MigrationResult[];
}
export interface SkillsResponse {
  skillVersion: number;
  targets: TargetStatus[];
  suggestions: IntegrationSuggestion[];
  migration: MigrationResult | null;
  readOnly: string;
  added?: TargetId;
}
export interface TargetInput {
  skillDir?: string;
  instructionFile?: string;
  label?: string;
  enabled?: boolean;
}
export interface SkillDiff {
  path: string;
  identical: boolean;
  lines: { op: ' ' | '-' | '+'; text: string }[];
}

export type PickPurpose = 'workspace' | 'skills' | 'tasks' | 'instruction-file';
export interface PickRequest {
  requestId: string;
  purpose: PickPurpose;
}
export type PickResponse =
  { path: string; cancelled?: never } | { cancelled: true; path?: never };
export type OpenFolderRequest =
  | { target: 'data' | 'logs' | 'tasks' }
  | { target: 'project'; id: ProjectId }
  | { target: 'plan'; key: PlanKey }
  | { target: 'catalog'; id: string };
export type OpenExternalRequest =
  | { target: 'release'; version: string }
  | { target: 'pull-request'; key: PlanKey; number: number };

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'restarting'
  | 'updated'
  | 'error';
export interface UpdateState {
  current: string;
  commit: string;
  processId: number;
  latest: string;
  notes: string;
  available: boolean;
  skipped: boolean;
  phase: UpdatePhase;
  error: string;
  message: string;
  checkedAt: ISOTime | '';
}

export interface EventMap {
  'state:changed': { generation: number };
  'settings:changed': Settings;
  'updates:changed': UpdateState;
  /** Bot data changed; the window reads bots:list or bots:get again. */
  'bots:changed': { checkedAt: ISOTime | '' };
  /** A mistake or proof was logged; the window reads mistakes:list again. */
  'mistakes:changed': { at: ISOTime };
  /** MCP data changed; the window reads mcp:list again. */
  'mcp:changed': { checking: boolean };
  /** A backup started or finished; the window reads backup:get again. */
  'backup:changed': { running: boolean };
  'app:activate': {
    plan: PlanKey | null;
    route: 'overview' | 'plan' | 'settings';
  };
}

/** The plan after Mark as Done or its Undo. */
export interface MarkedPlan {
  key: PlanKey;
  /** The Status value now in the file. */
  status: string;
  revision: Revision;
}
export interface MarkDoneResponse {
  plan: MarkedPlan;
  /** False when the plan was already Done and nothing was written. */
  changed: boolean;
  /** Present when the file was changed; valid for 2 minutes. */
  undo: { token: string; expiresAt: ISOTime } | null;
}
export interface UndoMarkDoneResponse {
  plan: MarkedPlan;
}

/** A todo as a session last recorded it. */
export interface SessionTodo {
  text: string;
  state: 'pending' | 'in_progress' | 'completed';
}
/** A handoff note left for the next session in the same folder. */
export interface SessionNote {
  at: ISOTime;
  agent: string;
  text: string;
  /** Saved by a hook from the todo list, not written by the agent. */
  auto: boolean;
}
/**
 * SessionSummary is what an AI client session recorded about itself through
 * hooks or the handoff command. It is presence and notes, never acceptance.
 */
export interface SessionSummary {
  id: string;
  agent: string;
  cwd: string;
  workspace: string;
  startedAt: ISOTime;
  lastAt: ISOTime;
  state: 'active' | 'waiting' | 'idle' | 'quiet' | 'ended' | 'note';
  /** What the client asks the owner while waiting. */
  waiting: string;
  /** The first words of the owner's latest prompt. */
  lastPrompt: string;
  todos: SessionTodo[];
  /** Newest first. */
  notes: SessionNote[];
  compactions: number;
}
export interface SessionsResponse {
  sessions: SessionSummary[];
  readAt: ISOTime;
}

/** Whether the last Orca CLI call worked. Data stays shown from the cache when it did not. */
export interface OrcaStatus {
  reachable: boolean;
  /** The last successful read from Orca, or '' when there has been none. */
  checkedAt: ISOTime | '';
  /** A plain sentence when the last read failed. */
  error: string;
}
/** One line of a bot's journal: `- 2026-12-14 | item #7 | done | <title>`. */
export interface BotJournalEntry {
  date: string;
  item: number | null;
  status: string;
  title: string;
}
/** Whether a bot's items are as fresh as the last Orca read. */
export interface BotReadState {
  /** The paired Orca server the bot lives on, whose items are not read; '' for this PC. */
  server: string;
  /**
   * Set when the last read could not get this bot: its data is from
   * `checkedAt` ('' when it was never read), and `error` says why.
   */
  unread: { checkedAt: ISOTime | ''; error: string } | null;
}
/** A live bot as the Bots tab shows it. */
export interface BotSummary extends BotReadState {
  /** The Orca bot UUID, which is also `id` in its bot.json. */
  id: string;
  name: string;
  agent: string;
  paused: boolean;
  /** The bot folder name under ~/.orca/bots, or '' when none has this id. */
  folder: string;
  /** Open items by status, e.g. { needs_you: 1, waiting: 2 }. */
  openItems: Record<string, number>;
  newestJournal: BotJournalEntry | null;
  /** AI sessions recorded with a working folder inside the bot folder and still live. */
  liveSessions: number;
  /** Newest chat activity Orca reported, or ''. */
  lastActivityAt: ISOTime | '';
}
/** A bot folder whose bot.json id is not a bot Orca knows. */
export interface OrphanBotFolder {
  folder: string;
  name: string;
  id: string;
}
export interface BotsResponse {
  bots: BotSummary[];
  orphans: OrphanBotFolder[];
  orca: OrcaStatus;
}
export interface BotItemLink {
  kind: string;
  ref: string;
  title: string;
  /** For workers (dispatch links): running, completed, failed and so on. */
  state: string;
  agent: string;
}
export interface BotItem {
  uid: string;
  number: number;
  title: string;
  status: string;
  doneMeans: string;
  /** What the bot asks the owner, or ''. */
  question: string;
  /** What the item waits on, or ''. */
  waitingOn: string;
  /** Since when it has had its current status, question or wait. */
  since: ISOTime;
  updatedAt: ISOTime;
  links: BotItemLink[];
}
export interface BotFile {
  /** Relative to the bot folder, with forward slashes. */
  path: string;
  text: string;
  truncated: boolean;
}
export interface BotSkill {
  name: string;
  description: string;
}
export interface BotDetail {
  bot: BotSummary;
  /** SOUL.md, or null when the folder has none. */
  role: BotFile | null;
  /** MEMORY.md, then memory/**\/*.md except the journal. */
  memory: BotFile[];
  /** Newest first. */
  journal: BotJournalEntry[];
  skills: BotSkill[];
  /** Open items, needs-you first. */
  items: BotItem[];
  orca: OrcaStatus;
}

// Mistake and proof logs (v1.5.0). The causes are a fixed list.
export const MISTAKE_CAUSES = [
  'misread-request',
  'wrong-assumption',
  'skipped-verification',
  'incomplete-change',
  'regression',
  'stale-context',
  'tool-misuse',
  'rule-not-followed',
  'unclear-report',
  'environment',
  'other',
] as const;
export type MistakeCause = (typeof MISTAKE_CAUSES)[number];
export const SEVERITIES = ['low', 'medium', 'high'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const FOUND_BY = ['self', 'owner', 'other-bot', 'test', 'user'] as const;
export type FoundBy = (typeof FOUND_BY)[number];
export const PROOF_KINDS = [
  'test',
  'screenshot',
  'live-url',
  'review',
  'check',
  'other',
] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];
export interface LogBot {
  /** The Orca bot ID, or '' when only the name is known. */
  id: string;
  name: string;
}
export interface MistakeNote {
  at: string;
  kind: 'triaged' | 'fix-approved' | 'withdrawn';
  text: string;
}
export type RecurringReason = 'cause-30d' | 'bot-cause-14d' | 'rule-exists';
export interface MistakeView {
  id: string;
  at: string;
  bot: LogBot;
  agent: string;
  /** The cause and severity after the newest triage. */
  cause: MistakeCause;
  severity: Severity;
  /** The cause the agent logged, when triage changed it. */
  loggedCause: MistakeCause;
  what: string;
  why: string;
  rule: string;
  ruleRef: string;
  item: string;
  afterDone: boolean;
  foundBy: FoundBy;
  cwd: string;
  triaged: boolean;
  withdrawn: boolean;
  fixApproved: boolean;
  notes: MistakeNote[];
  recurring: RecurringReason[];
}
export interface CauseGroup {
  cause: MistakeCause;
  thisWeek: number;
  lastWeek: number;
  last30Days: number;
  recurring: boolean;
}
export interface ProofView {
  id: string;
  at: string;
  kind: ProofKind;
  item: string;
  ref: string;
  note: string;
  bot: LogBot;
}
export interface MistakesResponse {
  /** The folder holding the mistakes and proofs folders. */
  folder: string;
  /** True when the logs live in the owner's Agent data folder. */
  agentDataFolder: boolean;
  /** Newest first; withdrawn ones included and marked. */
  mistakes: MistakeView[];
  groups: CauseGroup[];
  /** Newest first. */
  proofs: ProofView[];
  generatedAt: string;
  problems: string[];
}
export interface MistakeLogRequest {
  severity: Severity;
  cause: MistakeCause;
  what: string;
  why: string;
  rule: string;
  bot?: string;
  item?: string;
  afterDone?: boolean;
  foundBy?: FoundBy;
  ruleRef?: string;
}
export interface MistakeTriageRequest {
  id: string;
  cause?: MistakeCause;
  severity?: Severity;
  note?: string;
}
export interface MistakeLogResult {
  id: string;
  duplicate: boolean;
}
/** One plain sentence per cause, for agents (--causes) and the Mistakes view. */
export const CAUSE_HELP: Record<MistakeCause, string> = {
  'misread-request': 'Understood the request wrongly.',
  'wrong-assumption': 'Assumed something that was not true.',
  'skipped-verification': 'Did not test or check before saying done.',
  'incomplete-change': 'Left part of the change undone.',
  regression: 'Broke something that worked before.',
  'stale-context': 'Worked from old information.',
  'tool-misuse': 'Used a tool or command the wrong way.',
  'rule-not-followed': 'A known rule or skill was not followed.',
  'unclear-report': 'The report was unclear or misleading.',
  environment: 'The machine, network or service failed (not blamed).',
  other: 'None of the above; explain in why.',
};

/** One place a rule or skill is found; several places can share one real file. */
export interface CatalogLocation {
  /** Which kind of place: ~/.claude, an Orca profile, a bot folder, agent-skills... */
  source:
    | 'claude-rules'
    | 'claude-skills'
    | 'synced'
    | 'profile-rules'
    | 'profile-skills'
    | 'bot-skills'
    | 'bot-linked'
    | 'repo-rules'
    | 'repo-skills'
    | 'repo-bot-skills';
  /** Owner-facing name of the place, e.g. "~/.claude/skills". */
  label: string;
  /** The path as found, before links are followed. */
  path: string;
}
export interface CatalogFlags {
  /** Another copy with the same name and kind exists at a different real path. */
  duplicate: 'same' | 'differs' | null;
  /** e.g. "v5; newest is v6", or null. */
  outdated: string | null;
  /** Uncommitted edits in agent-skills. */
  changedOutsideGit: boolean;
  /** Loaded from a folder that is not linked to agent-skills. */
  notInRepo: boolean;
  /** In agent-skills, but no agent folder links to it. */
  notLinked: boolean;
}
/** A rule or skill as the Rules & skills catalog shows it, once per real file. */
export interface CatalogItem {
  /** A hash of the real path; stable while the file stays where it is. */
  id: string;
  name: string;
  kind: 'rule' | 'skill';
  /** Distinct files this row stands for: identical synced/ copies are one row. */
  copies: number;
  description: string;
  /** From front matter `version:` or `agent-ops-skill:`, or ''. */
  version: string;
  /** First 12 hex characters of the SHA-256 of the file. */
  hash: string;
  realPath: string;
  locations: CatalogLocation[];
  /** Who can load it: "Claude Code", "Orca profile 1a2b3c4d", "Bot <name>". */
  usedBy: string[];
  /** Newest change: the git commit time inside agent-skills, else the file time. */
  lastChanged: ISOTime | '';
  /** The commit subject or CHANGELOG reason of the newest change, or ''. */
  lastReason: string;
  inRepo: boolean;
  flags: CatalogFlags;
}
export interface CatalogResponse {
  items: CatalogItem[];
  agentSkills: {
    /** The agent-skills folder looked at, or '' when none is known. */
    dir: string;
    found: boolean;
    /** True when git status and log could be read. */
    git: boolean;
    /** A plain sentence when git could not be read, or ''. */
    error: string;
  };
  /** True when the file cap was hit and some files were left out. */
  capped: boolean;
  readAt: ISOTime;
}
export interface CatalogContent {
  id: string;
  path: string;
  text: string;
  truncated: boolean;
}

/** One entry of agent-skills/mcp/servers.json: names and intended users only. */
export interface McpApprovedServer {
  name: string;
  /** Local command or URL; null when the list has not verified it. */
  type: 'command' | 'url' | null;
  scope: 'user' | 'plugin';
  purpose: string;
  whoShouldHaveIt: string[];
}
/** An MCP server a bot has, as the opt-in `orca bot tools` check reports it. Names only. */
export interface McpBotServer {
  name: string;
  /** The bot's own server, or one it inherits from Claude Code or Codex. */
  source: 'own' | 'inherited';
  plugin: boolean;
  type: 'command' | 'url' | null;
  /** On the approved list (matched by name). */
  approved: boolean;
  /** 'sign-in' when it needs a sign-in, 'not-starting' when it won't start, or ''. */
  problem: 'sign-in' | 'not-starting' | '';
}
export type McpScope = 'user' | 'project' | 'plugin' | 'codex';
/** 'plugin' is a plugin that brings no MCP server of its own. */
export type McpTransport = 'command' | 'url' | 'plugin' | null;
/** One MCP server as a config file sets it up. Names only, never values. */
export interface McpServer {
  id: string;
  name: string;
  /** The plugin that brings it, or ''. */
  plugin: string;
  /** How Claude names it: plugin servers are plugin:<plugin>:<server>. */
  fullName: string;
  scope: McpScope;
  /** The Claude home, project folder, plugin or Codex home it is set in. */
  where: string;
  /** The config file, with the home folder shown as ~. */
  file: string;
  /** The project folder for project servers, or ''. */
  project: string;
  transport: McpTransport;
  /** The command's program name or the URL host; never arguments or the full URL. */
  target: string;
  /** Who loads it: Claude Code, an Orca profile, Codex, a project. */
  usedBy: string[];
  /** Names of the bots that can use it. */
  bots: string[];
  approved: boolean;
  disabled: boolean;
  needsSignIn: boolean;
  /** Names of inline values that look like secrets, e.g. "env API_TOKEN". Never the values. */
  secrets: string[];
  /** Git tracks the file that holds the inline values (an untracked or gitignored file is false). */
  inGitRepo: boolean;
}
/** A config file inside a git repository that holds a token inline. */
export interface McpTokenWarning {
  file: string;
  /** Server and key names, e.g. "supabase env SUPABASE_ACCESS_TOKEN". */
  keys: string[];
}
export interface McpSourceNote {
  file: string;
  /** A fixed plain sentence; never text from the file. */
  error: string;
}
export interface McpBot {
  id: string;
  name: string;
  agent: string;
  /** Server names this bot can use, from the config files. */
  servers: string[];
  /** Approved servers whose "who should have it" names this bot and that it cannot use. */
  missing: string[];
  /** When Orca last checked this bot's tools, or '' when never. */
  checkedAt: ISOTime | '';
  /** A plain sentence when the last Orca check failed, or ''. */
  error: string;
  /** The servers the last Orca check reported. */
  checked: McpBotServer[];
}
/** A file the backup did not copy or commit, and why (a short fixed phrase). */
export interface BackupSkip {
  /**
   * Forward slashes. A bot file is bots/<bot folder>/<file in that folder>;
   * any other file is relative to the agent-skills folder.
   */
  path: string;
  reason: string;
  /**
   * True when the bot file was skipped but its earlier copy is kept as it
   * was, so the backup still holds the last good version.
   */
  keptCopy?: boolean;
}
export type BackupTrigger = 'manual' | 'daily';
/**
 * pushed: pushed to the backup repository. nothing: the backup repository
 * already holds everything. refused: the repository or branch may not be
 * pushed to. failed: gh, reading the repository or the push failed. skipped: no
 * push was tried because the run stopped first. Only pushed and nothing count
 * as a finished backup.
 */
export type BackupPushState =
  'pushed' | 'refused' | 'failed' | 'nothing' | 'skipped';
/** A question that stopped a run; `backup:confirm` with its ID answers yes. */
export interface BackupConfirm {
  id: string;
  /** remove: files leave the newest backup. restart: the branch was deleted. */
  kind: 'remove' | 'restart';
  /** What would be removed, relative to the Agent data folder; at most 200. */
  files: string[];
  total: number;
  /** The log lines that would go: at most 50 per file; `total` counts all. */
  lines?: { file: string; lines: string[]; total: number }[];
}
export interface BackupConfirmRequest {
  id: string;
}
export interface BackupRun {
  trigger: BackupTrigger;
  startedAt: ISOTime;
  finishedAt: ISOTime;
  /** Bot folders read. */
  bots: number;
  copied: number;
  unchanged: number;
  /** Copies removed because their source file is gone. */
  removed: number;
  /** At most 500 entries; skippedTotal counts them all. */
  skipped: BackupSkip[];
  skippedTotal: number;
  /** The new commit on the backup branch, or '' when none reached GitHub. */
  commit: string;
  committedFiles: number;
  push: BackupPushState;
  pushMessage: string;
  /** A plain sentence when the run stopped early, or ''. */
  error: string;
  /** What the owner must say yes to before the backup goes on. */
  confirm?: BackupConfirm;
  /** When a backup last reached GitHub, this run included; '' when none did. */
  lastReachedAt: ISOTime | '';
}
/** What the owner may commit in agent-skills. The app never commits it. */
export interface BackupUncommitted {
  /** Changed files that are safe to commit. */
  files: number;
  since: ISOTime;
  /** Safe files have waited for more than 7 days. */
  overdue: boolean;
  /** PowerShell commands that commit exactly the safe files. */
  commands: string[];
  /** Files the backup refuses, so the commands leave them out; at most 200. */
  leftOut: BackupSkip[];
  leftOutTotal: number;
}
export interface BackupStatus {
  /** False when a run cannot start; `reason` says why. */
  available: boolean;
  reason: string;
  /** The agent-skills folder (the Agent data folder setting). */
  folder: string;
  /** Where bot folders are read. */
  botsFolder: string;
  /** Runs once a day while the app is open. */
  daily: boolean;
  running: boolean;
  lastRun: BackupRun | null;
  /** When the daily run is next due, or '' when it is off. */
  nextRunAt: ISOTime | '';
  /** Why the last run did not reach GitHub, or '' when it did. */
  problem: string;
  /** Changes in agent-skills that wait to be committed, or null. */
  uncommitted: BackupUncommitted | null;
  target: BackupTarget;
}
/** Where the backup pushes (Settings > Backup > Backup repository). */
export interface BackupTarget {
  /** owner/name, or '' when none is set and nothing is backed up. */
  repo: string;
  /** The configured branch; '' means defaultBranch. */
  branch: string;
  /** The configured sign-in account; '' means the repository owner. */
  signInAs: string;
  /** The branch used when none is configured. */
  defaultBranch: string;
  /** The gh account that pushes, or '' when no repository is set. */
  account: string;
  /** owner/name of origin, offered while no repository is set, or ''. */
  suggested: string;
  /** False in builds where backup is off; the form is read-only then. */
  editable: boolean;
}
export interface BackupTargetRequest {
  repo: string;
  branch: string;
  signInAs: string;
}
/** The answer of Check: null means it could not be told (see message). */
export interface BackupCheck {
  checkedAt: ISOTime;
  repo: string;
  account: string;
  signedIn: boolean;
  repoFound: boolean | null;
  private: boolean | null;
  push: boolean | null;
  /** One plain sentence: what is ready or what to do. */
  message: string;
}
export interface BackupSignIn {
  /** The account gh made active by the sign-in, or '' when unknown. */
  account: string;
  /** The active account before the sign-in, given back to gh, or ''. */
  restored: string;
  /** One plain sentence for the owner. */
  message: string;
}

export interface McpResponse {
  servers: McpServer[];
  approved: McpApprovedServer[];
  /** A plain sentence when the approved list could not be read, or ''. */
  approvedError: string;
  warnings: McpTokenWarning[];
  /** Config files that exist but could not be read. */
  notes: McpSourceNote[];
  /** Config files that were read. */
  files: string[];
  bots: McpBot[];
  /** The bot whose Orca check is running, or ''. */
  checking: string;
  orca: OrcaStatus;
  readAt: ISOTime;
}

// Weekly scorecard, readiness and approved fixes.
/** The owner's thresholds for "Ready for more", over the last 2 finished weeks. */
export interface ReadinessThresholds {
  /** Done tasks needed in each of the 2 weeks. */
  minDonePerWeek: number;
  /** Right first time, percent of done tasks. */
  rightFirstTime: number;
  /** Done tasks closed with proof, percent. */
  proofRate: number;
  /** High-severity mistakes allowed in the 2 weeks. */
  maxHighSeverity: number;
}
export const DEFAULT_READINESS: ReadinessThresholds = {
  minDonePerWeek: 5,
  rightFirstTime: 80,
  proofRate: 90,
  maxHighSeverity: 0,
};
export interface ScorecardExample {
  /** The mistake ID. */
  id: string;
  what: string;
  item: string;
  severity: Severity;
  /** The rule the agent said would have prevented it, and its rule reference. */
  rule: string;
  ruleRef: string;
  fixApproved: boolean;
}
export interface ScorecardCause {
  cause: MistakeCause;
  count: number;
  /** Up to 2 mistakes of this cause, newest first. */
  examples: ScorecardExample[];
}
/** One bot's numbers for one calendar week (Monday 00:00 to Monday 00:00, local time). */
export interface BotWeekMetrics {
  done: number;
  canceled: number;
  opened: number;
  /** Median hours from created to done, or null with no done task. */
  medianCycleHours: number | null;
  /** needs_you periods that started this week, and hours spent in needs_you this week. */
  needsYouTimes: number;
  needsYouHours: number;
  /** Workers (dispatch links) failed, stopped or missing. */
  workerFailures: number;
  /** Done tasks with no linked mistake and no failed worker. */
  rightFirstTimeCount: number;
  /** Percent, or null with no done task. */
  rightFirstTime: number | null;
  /** Done tasks with at least one proof record. */
  proven: number;
  proofRate: number | null;
  /** Mistakes logged as found after done. */
  redone: number;
  /** Mistakes logged this week (withdrawn ones left out). */
  mistakesLogged: number;
  highSeverity: number;
  /** Top 3 causes this week; "environment" is not blamed and left out. */
  topCauses: ScorecardCause[];
  /** Done lines in the bot's journal this week, or null without a bot folder. */
  journalDone: number | null;
  /** Item numbers closed as done, and those without proof. */
  doneItems: number[];
  unproven: number[];
}
export interface ScorecardWeek {
  /** ISO week, e.g. "2026-W50". */
  id: string;
  start: ISOTime;
  end: ISOTime;
  /** True once the week is over. */
  complete: boolean;
  /** True when the numbers come from the frozen snapshot. */
  frozen: boolean;
  frozenAt: ISOTime | '';
  /**
   * Bots whose oldest cached item changed after the week started: Orca lists
   * at most 100 items per bot, so older tasks of that week may be missing.
   */
  partialBots: string[];
}
export interface Readiness {
  state: 'ready' | 'stabilize';
  /** Plain sentences; empty when ready. */
  reasons: string[];
  /** The 2 finished weeks it looks at. */
  weeks: string[];
}
export interface ScorecardRow extends BotReadState {
  bot: LogBot;
  /** False for a bot that only appears in the logs. */
  inOrca: boolean;
  week: BotWeekMetrics;
  previous: BotWeekMetrics;
  readiness: Readiness;
}
/** A fix the owner approved: a draft rule plus a fix-approved record. */
export interface ScorecardFix {
  /** The fix-approved record ID. */
  id: string;
  at: ISOTime;
  /** The mistake it fixes. */
  mistake: string;
  bot: LogBot;
  cause: MistakeCause;
  item: string;
  /** rules/<file>.md or skill:<name>. */
  ruleRef: string;
  rule: string;
  /** The draft file. */
  draft: string;
  /** True once a matching rule or skill shows in the Rules & skills catalog, changed after the approval. */
  applied: boolean;
  appliedAt: ISOTime | '';
  /** Where the matching rule or skill was found: '' for agent-skills, else the place, e.g. "~/.claude/rules". */
  appliedWhere: string;
  /** The text "Copy message for bot" puts on the clipboard. */
  message: string;
}
export interface ScorecardResponse {
  week: ScorecardWeek;
  previous: ScorecardWeek;
  rows: ScorecardRow[];
  thresholds: ReadinessThresholds;
  /** The 2 finished weeks readiness looks at. */
  readinessWeeks: string[];
  fixes: ScorecardFix[];
  /** Weeks that can be shown, newest first. */
  weeks: string[];
  /** The last Orca read the numbers use, or ''. */
  orcaCheckedAt: ISOTime | '';
  /** Where frozen snapshots and fix drafts are kept. */
  folder: string;
  draftsFolder: string;
  generatedAt: ISOTime;
  problems: string[];
}
export interface ApproveFixRequest {
  /** The logged mistake. */
  mistake: string;
  ruleRef: string;
  rule: string;
}
/** A proof attached to an item behind a suggestion: only the kind, path or URL, and note. */
export interface SuggestionProof {
  kind: ProofKind;
  ref: string;
  note: string;
}
/** One time the repeated work was seen: a done item, or a plan with a matching step. */
export interface SuggestionSource {
  kind: 'item' | 'plan';
  /** "#101" for an item, the plan name for a plan. */
  ref: string;
  /** The item title, or the plan's matching step. */
  title: string;
  /** The bot of an item, or the workspace of a plan. */
  owner: string;
  /** When the item was closed, or when the plan last changed. */
  at: ISOTime;
  /** The item's done-means, or ''. */
  doneMeans: string;
  proofs: SuggestionProof[];
}
/** A longer form of the topic that part of the sources share, listed under it. */
export interface SuggestionVariant {
  key: string;
  topic: string;
  /** Refs of the sources that use this form, e.g. ["#101", "#108", "#115"]. */
  refs: string[];
}
/** Repeated work that no skill covers yet: "Make a skill for: <topic>". */
export interface Suggestion {
  /** Longer forms of the topic, shown as sub-lines; part of this suggestion. */
  variants: SuggestionVariant[];
  /** The shared words, folded; Dismiss and Make a skill name the suggestion by it. */
  key: string;
  /** The shared words as the newest title wrote them. */
  topic: string;
  /** Grouped from done items, or from plan steps. */
  from: 'items' | 'plans';
  /** Newest first, one per item or plan. */
  sources: SuggestionSource[];
  /** The owner-facing line, e.g. "Make a skill for: x (seen 3 times: #1, #2, #3)". */
  text: string;
  /** The suggested skill folder name. */
  name: string;
  /** The draft already written under that name, or ''. */
  draft: string;
}
/** A topic the owner dismissed; it stays hidden until `until`. */
export interface SuggestionDismissal {
  key: string;
  topic: string;
  at: ISOTime;
  until: ISOTime;
}
export interface SuggestionsResponse {
  suggestions: Suggestion[];
  /** Dismissed topics still hidden, newest first. */
  dismissed: SuggestionDismissal[];
  /** What was looked at: done items and plans of the last `days` days, and catalog skills. */
  looked: { items: number; plans: number; skills: number; days: number };
  /** Where Make a skill writes: <data folder>/drafts/skills. */
  draftsDir: string;
  /** The last Orca read behind the items, or '' when Orca was never read. */
  orcaCheckedAt: ISOTime | '';
  /** Plain sentences about inputs that could not be read. */
  problems: string[];
  generatedAt: ISOTime;
}
export interface SuggestionMakeRequest {
  key: string;
  /** The skill folder name: a-z, 0-9 and -, at most 64 characters. */
  name: string;
}
export interface SuggestionMakeResult {
  name: string;
  /** The SKILL.md draft. */
  path: string;
  /** False when a draft with this name already existed; nothing was written then. */
  created: boolean;
  /** The message the owner may copy for a bot. The app never sends it. */
  message: string;
}

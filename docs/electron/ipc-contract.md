# Typed IPC contract

Baseline: `38c840b`. This replaces the complete HTTP surface and its single SSE stream;
it does not keep an HTTP compatibility server. [Architecture](architecture.md) defines trust,
module ownership and persistence; [parity matrix](parity-matrix.md) provides source anchors.
Channel identifiers use `domain:action`. Storage/DTO field names retain baseline English names;
UI labels use Workspace / Skills / Tasks.

Current implementation uses these 44 public requests plus private `app:renderer-ready`:
Empty request and `{ ready: true }` success, normal sender/payload/Result validation, and no
public bridge method. Preload invokes it after activation listeners attach; main releases
queued activations only after the reader is ready too. Go source references below are historical
design provenance; matching the beta is no longer an acceptance criterion.

The real main registry and preload now use `src/shared/contracts` and the Result/Empty
contract below. The provisional scaffold adapter and its old channel aliases have been removed.
No HTTP compatibility server or second public API is retained.

## Transport and errors

Each request below is an `ipcMain.handle`/`ipcRenderer.invoke` pair. All responses are
`Promise<Result<ResponseType>>`; tables give the inner success type. Empty requests are exactly
`{}`, not `undefined`/null. Payloads are JSON-compatible DTOs, never Buffer/Date/Error or native
objects. ISO dates serialize as strings; byte revisions are lowercase SHA-256. Request schemas
reject unknown keys, prototype-bearing/non-plain values, unsafe numbers and malformed enums.
Schemas validate on the main side before effects and on the outgoing side before crossing IPC.

```ts
type ISOTime = string;
type PlanKey = string; // project/repo/name, or unambiguous legacy repo/name for lookup
type ProjectId = string; // /^[a-z0-9][a-z0-9-]{0,39}$/; configured id cannot be "tasks"
type TargetId = string; // same pattern; look up in config, never derive a path from input id
type Revision = string; // /^[a-f0-9]{64}$/
type Empty = Record<string, never>;
type ErrorCode =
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
interface AppError {
  code: ErrorCode;
  message: string; // plain owner-facing sentence, not a stack/child output
  retryable: boolean;
  correlationId?: string; // local log lookup, no paths or secret
}
type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };
```

Every channel can return INVALID_REQUEST (400 equivalent), FORBIDDEN (403) or INTERNAL (500).
NOT_FOUND replaces 404; READ_ONLY, BUSY, INSIDE_WORKSPACE, REVISION_CHANGED and CONFLICT replace
distinct 409 causes; TIMEOUT replaces 408; UNAVAILABLE replaces 503; REFRESH_FAILED replaces 502;
IO_ERROR covers persistence/native failures. Do not return raw HTTP codes/bodies to React.
Malformed/foreign callers cannot trigger dialogs or log unbounded payloads. Renderer displays
`message` and uses `code`, never message parsing, to choose a confirmation or retry.

All invokes validate sender webContents **and top-level frame and exact trusted UI URL**.
Normal mutation requests are limited to the baseline 8 KiB of UTF-8 JSON, move-legacy to 1 MiB,
update apply/skip to 1 KiB. Validate before any path access. IDs follow their pattern; request
plan keys are bounded to 1024 UTF-8 bytes and resolved from current main state. Filesystem
paths are bounded Windows paths, must contain no NUL, and undergo service-specific checks.
Move key arrays must also fit their total limit; duplicates are processed once. Response sizes
are bounded by collector/store/diff limits rather than a small generic request cap.

Only the following method-specific bridge is exposed conceptually (no generic channel access):
`agentOps.state.get/refresh/onChanged`, `settings.get/set`, `workspaces.add/edit/remove`,
`tasks.moveLegacy/moveAll`, `skills.list/add/edit/removeTarget/diff/install/update/replace/keep/
removeSkill/instructionsOn/instructionsOff`, `plans.recycle/markDone/undoMarkDone`, `shell.pick/cancelPick/
openFolder/openExternal`, `updates.get/check/apply/skip/onChanged`,
`diagnostics.get/copy/dismissCrash`, `app.getInfo/getInstance/open/onActivate`.
Every event method returns an idempotent unsubscribe function and forwards only validated data.

## Shared overview and state DTOs

```ts
type StepStatus = 'todo' | 'doing' | 'done' | 'partial' | 'blocked';
interface Step {
  status: StepStatus;
  text: string;
  line: number;
  milestone: string;
  index: number;
  executors?: string[]; // canonical names from a trailing <!-- Executors: A, B --> comment; absent when none
}
type RunEvent = 'start' | 'progress' | 'done' | 'blocked' | 'stopped';
interface AgentRun {
  runId: string; // lowercase UUID printed by the start report
  agent: string; // canonical (Claude, Codex, Gemini, Antigravity, Cursor, Copilot) or the reported plain name
  coordinator: string; // '' when not reported
  role: 'coordinator' | 'executor';
  event: RunEvent; // the latest event
  active: boolean; // latest event start/progress within the last 12 hours, as of collection
  startedAt: ISOTime;
  updatedAt: ISOTime;
  step: { line: number; text: string; milestone: string } | null; // mapped onto the plan as it is now
  result: string; // latest non-empty result or blocking reason
}
interface Decision {
  key: string;
  when: string;
  text: string;
}
interface Question {
  key: string;
  when: string;
  ask: string;
  answer: string;
  open: boolean;
}
interface Milestone {
  id: string;
  title: string;
  state: StepStatus | '';
  summary: string;
  progress: { done: number; total: number };
  steps: Step[];
}
interface Plan {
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
  source: 'tasks' | 'legacy';
  workspace: string;
  file: string;
  agent?: string; // canonical name from the Agent: header; absent when none
  runs?: AgentRun[]; // reported runs, newest first, at most 50; absent when none
}
interface ProjectResult {
  id: string;
  name: string;
  path: string;
  kind: 'repo' | 'folder' | 'tasks';
  status: 'ok' | 'missing' | 'error';
  message: string;
  repos: number;
  plans: number;
}
interface Repo {
  project: string;
  name: string;
  root: string;
  gh: string;
  plans: number;
  worktrees: { path: string; branch: string }[];
}
interface PlanDiagnostic {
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
interface Overview {
  generatedAt: ISOTime;
  projects: ProjectResult[];
  repos: Repo[];
  plans: Plan[];
  diagnostics: PlanDiagnostic[];
}
// Baseline initial/no-source envelopes can omit repos/diagnostics/generatedAt.
// Tolerate these only on retained old input; new collector output is Overview.
type OverviewSnapshot =
  | Overview
  | {
      plans: [];
      generatedAt?: ISOTime;
      projects?: ProjectResult[];
      repos?: [];
      diagnostics?: [];
    };
type ActivityKind =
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
  | 'run-started' // actor: the agent; text: the step or 'Whole plan'; extra: the result
  | 'run-finished' // done or stopped
  | 'run-blocked';
interface Activity {
  ts: ISOTime;
  project?: string;
  repo: string;
  plan: string;
  kind: ActivityKind;
  text: string;
  extra?: string;
  actor: string;
}
interface ProjectSummary {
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
interface CrashNotice {
  time: ISOTime;
  kind: string;
  version: string;
  count: number;
}
interface StateResponse {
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
```

Normal collector arrays are always arrays and normal overview strings are always present, even
when empty. Retained old snapshots may lack newly added fields; normalize them without inventing
progress. `Activity.actor` is preserved file-owner/display context, never inferred agent attribution;
for the run kinds it is the agent that reported the run.

Agent fields come from the plan file (`Agent:`, `<!-- Executors: ... -->`) and from run reports the
agents write with `agent-ops.exe --report` (`<data folder>/runs/<runId>.jsonl`, one JSON object per
line, append-only). Runs match a plan by its `file`, case-insensitively, so a moved plan does not take
its runs along. `executors` and the Executors comment never change step text, plan keys or activity.
Unreadable run lines are skipped and listed as an `unreadable` plan diagnostic; a run file that names
no readable plan is one diagnostic without a plan. A report changes `runs` without changing the plan's
`revision`, so a renderer that reuses plans by revision must also compare `runs`. The app never assigns
work and never derives a step's status from runs.
Plan `status` and milestone `state` are recorded/derived under baseline parser rules; completion
does not replace an explicit stage. The renderer never uses `file`, `root` or Git metadata as a
native command authority. `generation` is transport metadata, not written into legacy overview files.

## Settings, config and Tasks DTOs

```ts
type Theme = 'system' | 'light' | 'dark';
interface Project {
  id: ProjectId;
  path: string;
  name: string;
  kind: 'repo' | 'folder';
  enabled: boolean;
  addedAt: ISOTime;
}
interface RepoInfo {
  name: string;
  path: string;
  hasTasks: boolean;
  planCount: number;
}
interface SettingsProject extends Project {
  exists: boolean;
  error?: string;
  repos: RepoInfo[];
}
interface Settings {
  viewLayouts?: ViewLayouts;
  setupRequired: boolean;
  setupComplete: boolean;
  notifications: boolean;
  theme: Theme;
  shortcuts: boolean;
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
interface SettingsPatch {
  viewLayout?: { view: CardView; layout: ViewLayout };
  notifications?: boolean;
  setupComplete?: boolean;
  startWithWindows?: boolean;
  theme?: Theme;
  shortcuts?: boolean;
  tasksDir?: string;
  allowInsideWorkspace?: boolean;
  moveExisting?: boolean;
}
interface PlanMove {
  key: PlanKey;
  from: string;
  to: string;
  ok: boolean;
  error?: string;
}
interface MoveReport {
  results: PlanMove[];
  moved: number;
  failed: number;
  backup: string;
}
type SettingsSetResponse = Settings &
  Partial<MoveReport> & { moveError?: string };
type MoveResponse = MoveReport & { settings: Settings };
interface WorkspaceAddResponse {
  project: Project;
  kind: 'repo' | 'folder';
  name: string;
  repos: RepoInfo[];
  settings: Settings;
}
```

| Channel             | Request TypeScript type                               | Success response           | Additional errors and semantics                                                                                                                                                                                                                | Baseline HTTP/source                                   |
| ------------------- | ----------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `state:get`         | `Empty`                                               | `StateResponse`            | Always returns retained data plus `error`/warnings; no collector run.                                                                                                                                                                          | GET `/api/state`, `main.go:1282`                       |
| `state:refresh`     | `Empty`                                               | `{ refreshedAt: ISOTime }` | UNAVAILABLE while restarting; REFRESH_FAILED on collector failure, with retained state still available. Concurrent UI refreshes share a request.                                                                                               | POST `/api/refresh`, `refresh.go:8`                    |
| `settings:get`      | `Empty`                                               | `Settings`                 | Derived availability, counts, override/read-only information.                                                                                                                                                                                  | GET `/api/settings`, `settings.go:511`                 |
| `settings:set`      | `SettingsPatch`                                       | `SettingsSetResponse`      | READ_ONLY, IO_ERROR, UNAVAILABLE; CONFLICT if startup unmanaged; INSIDE_WORKSPACE requires explicit resubmission with `allowInsideWorkspace: true`; CONTAINS_WORKSPACE when the folder holds a workspace; BUSY for a move.                                                                           | PUT `/api/settings`, `settings.go:520`, `tasks.go:579` |
| `workspaces:add`    | `{ path: string }`                                    | `WorkspaceAddResponse`     | INVALID_REQUEST for missing/unreadable/overlapping folder, READ_ONLY for override/newer config, IO_ERROR, UNAVAILABLE. Stable ID generated in main.                                                                                            | POST `/api/projects`, `settings.go:604`                |
| `workspaces:edit`   | `{ id: ProjectId; name?: string; enabled?: boolean }` | `Settings`                 | NOT_FOUND, READ_ONLY, IO_ERROR, UNAVAILABLE; name trimmed, 1–120 UTF-8 bytes and no controls.                                                                                                                                                  | PATCH `/api/projects/<id>`, `settings.go:657`          |
| `workspaces:remove` | `{ id: ProjectId }`                                   | `Settings`                 | NOT_FOUND, READ_ONLY, IO_ERROR, UNAVAILABLE; removes configuration only, not any source folder.                                                                                                                                                | DELETE `/api/projects/<id>`, `settings.go:657`         |
| `tasks:move-legacy` | `{ keys?: PlanKey[] }`                                | `MoveResponse`             | BUSY, READ_ONLY, UNAVAILABLE; CONFLICT if no Tasks folder/cannot create it; IO_ERROR if backup cannot start. Unknown keys and file failures are **successful reports** with failed rows. Missing keys selects all; `[]` selects none.          | POST `/api/tasks/move-legacy`, `tasks.go:416`          |
| `tasks:move-all`    | `{ from: string }`                                    | `MoveResponse`             | INVALID_REQUEST unless `from` is previousTasksDir; BUSY, READ_ONLY, UNAVAILABLE, CONFLICT on overlap/unreadable old folder, IO_ERROR for backup. File failures stay in report.                                                                 | POST `/api/tasks/move-all`, `tasks.go:479`             |
| `plans:recycle`     | `{ key: PlanKey; revision: Revision; confirm: true }` | `{ recycled: true }`       | NOT_FOUND for missing plan/file, REVISION_CHANGED for changed bytes/identity, CONFLICT for locked/redirected/unsafe/non-recyclable file, UNAVAILABLE during restart. Main resolves from configuration and accepted plan; never accepts a path. | POST `/api/plan-actions/recycle`, `plan_actions.go:26` |
| `plans:mark-done` | `{ key: PlanKey; revision: Revision }` | `MarkDoneResponse` | READ_ONLY, BUSY, UNAVAILABLE; NOT_FOUND for a missing plan/file; REVISION_CHANGED ("This plan changed. Look again before marking it Done.") when the board revision or the file bytes differ, also when re-checked just before the rename; CONFLICT for no top `Status:` line, a locked/redirected/unsafe file; IO_ERROR when the backup cannot be saved. Already Done: `changed: false`, `undo: null`, no write. Main resolves from configuration and the accepted plan; never accepts a path. | none (owner decision 2026-11-11) |
| `plans:set-status` | `{ key: PlanKey; revision: Revision; status: PlanState }` | `MarkDoneResponse` | The same guards and error codes as Mark as Done. `status` is one of shared `PLAN_STATES`; arbitrary strings, paths and extra fields are rejected. A matching current stage is a no-op. Changes only the top Status value; checklist tasks stay unchanged. | none (owner decision 2026-11-12) |
| `plans:undo-mark-done` | `{ key: PlanKey; token: string }` | `UndoMarkDoneResponse` | READ_ONLY, BUSY, UNAVAILABLE; CONFLICT when the token is unknown, used, for another plan or older than 2 minutes; REVISION_CHANGED when the file no longer holds exactly what Mark as Done wrote. Restores the original bytes only. | none (owner decision 2026-11-11) |

`settings:set` is not a distributed transaction: baseline applies Tasks and optional move before
other fields. A valid new Tasks folder remains saved if its move cannot begin (`moveError`) or
some files fail. The baseline can also have committed Tasks before rejecting another field;
callers should send Tasks changes separately from ordinary preferences/startup, then refetch
after any error. A pointer-sync failure leaves saved config intact and is logged; startup will
retry. Do not promise that a saved folder guarantees all environment consumers have refreshed.

Move service reads once, backs up bytes before effects, creates destination exclusively, retains
mtime and checks source again before removal. A changed/failed source stays in place and the new
copy is removed; the backup stays. No overwrite, source-path injection, links outside the root,
or arbitrary `from` folder is allowed. Choosing a new folder without move stops reading the old
folder. Clear previousTasksDir only when it has no remaining plans.

Explicit Plan-state changes are the one plan edit (owner decision 2026-11-12, extending Mark as Done from 2026-11-11). Main finds the top Status line
(the first `Status:` header line before the first level-2 to level-4 heading, outside fenced or indented
code; a legacy `Trạng thái:` label alone does not permit editing) and replaces its value with a whitelisted state on the raw bytes, so the BOM,
line endings, spacing and every other byte stay. Before writing it copies the original to
`<dataDir>\backups\plan-edits\<UTC time>-<id>\<workspace>\<plan>.md` and keeps the newest 50 such
folders; the write is atomic. It records one `status` activity entry, "Marked Done in Agent Ops" for Done or "Plan state changed in Agent Ops" otherwise, with
actor `Agent Ops`, and refreshes the ledger before replying. The existing `plans:undo-mark-done` method undoes either action. Undo tokens live in memory only and
do not survive an app restart. Both actions re-resolve the current plan and its containment before
replacement; Undo also checks expiry at that point. As with Delete, a change in the small interval
between the final check and rename can still be overwritten; there is no cross-process write lock.

```ts
interface MarkedPlan {
  key: PlanKey;
  status: string; // the Status value now in the file
  revision: Revision;
}
interface MarkDoneResponse {
  plan: MarkedPlan;
  changed: boolean; // false when already Done; nothing written
  undo: { token: string; expiresAt: ISOTime } | null; // token: 32 hex characters, valid 2 minutes
}
interface UndoMarkDoneResponse {
  plan: MarkedPlan;
}
```

## Skills/integrations DTOs and channels

```ts
interface IntegrationTarget {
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
interface AppConfig {
  version: 1;
  setupComplete: boolean;
  projects: Project[];
  tasksDir?: string;
  previousTasksDir?: string;
  notifications: boolean;
  theme?: Theme | '';
  shortcuts: boolean;
  pickerDirectory?: string;
  integrations?: IntegrationTarget[];
  integrationsSeeded?: boolean;
}
type SkillState =
  | 'missing-folder'
  | 'not-installed'
  | 'installed'
  | 'update-available'
  | 'modified';
type InstructionState =
  'none' | 'missing-folder' | 'off' | 'on' | 'outdated' | 'modified';
interface TargetStatus {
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
interface IntegrationSuggestion {
  client: 'claude' | 'codex' | 'gemini' | 'orca';
  label: string;
  skillDir: string;
  instructionFile?: string;
}
interface ClientWrite {
  file: string;
  backup?: string;
  before?: string;
  after?: string;
}
interface MigrationResult {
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
interface SkillsResponse {
  skillVersion: number;
  targets: TargetStatus[];
  suggestions: IntegrationSuggestion[];
  migration: MigrationResult | null;
  readOnly: string;
  added?: TargetId;
}
interface TargetInput {
  skillDir?: string;
  instructionFile?: string;
  label?: string;
  enabled?: boolean;
}
interface SkillDiff {
  path: string;
  identical: boolean;
  lines: { op: ' ' | '-' | '+'; text: string }[];
}
```

Target-list removal and skill-file removal are different actions. The target list can be edited
without installing a file. Disabled targets still allow remove-skill and instructions-off.

| Channel                   | Request TypeScript type              | Success response                | Additional errors                                                                                                                              | Baseline HTTP/source                                                  |
| ------------------------- | ------------------------------------ | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `skills:list`             | `Empty`                              | `SkillsResponse`                | No installs/detection writes.                                                                                                                  | GET `/api/integrations`, `integrations.go:851`                        |
| `skills:add`              | `TargetInput & { skillDir: string }` | `SkillsResponse` (with `added`) | INVALID_REQUEST for path/label/duplicate; READ_ONLY, IO_ERROR, UNAVAILABLE.                                                                    | POST `/api/integrations`, `integrations.go:665`                       |
| `skills:edit`             | `TargetInput & { id: TargetId }`     | `SkillsResponse`                | NOT_FOUND, INVALID_REQUEST, CONFLICT while changing instructionFile with reminder on; READ_ONLY, IO_ERROR, UNAVAILABLE.                        | PATCH `/api/integrations/<id>`, `integrations.go:708`                 |
| `skills:remove-target`    | `{ id: TargetId }`                   | `SkillsResponse`                | NOT_FOUND, CONFLICT if reminder on; READ_ONLY, IO_ERROR, UNAVAILABLE. Leaves files.                                                            | DELETE `/api/integrations/<id>`, `integrations.go:756`                |
| `skills:diff`             | `{ id: TargetId }`                   | `SkillDiff`                     | NOT_FOUND, CONFLICT if unreadable/linked. Escaped line diff of on-disk skill vs bundled canonical skill.                                       | GET `/api/integrations/<id>/diff`, `integrations.go:917`              |
| `skills:install`          | `{ id: TargetId }`                   | `SkillsResponse`                | NOT_FOUND, READ_ONLY, CONFLICT, IO_ERROR, UNAVAILABLE.                                                                                         | POST `/api/integrations/<id>/install`, `integrations.go:351`          |
| `skills:update`           | `{ id: TargetId }`                   | `SkillsResponse`                | Same as install; requires managed/unmodified bytes.                                                                                            | POST `/api/integrations/<id>/update`, `integrations.go:351`           |
| `skills:replace`          | `{ id: TargetId }`                   | `SkillsResponse`                | Same errors; explicit replacement accepts locally modified content but still rechecks bytes, backs up and rejects linked/in-workspace targets. | POST `/api/integrations/<id>/replace`, `integrations.go:351`          |
| `skills:keep`             | `{ id: TargetId }`                   | `SkillsResponse`                | Same errors; only a readable locally modified skill can be kept; records its hash without changing it.                                         | POST `/api/integrations/<id>/keep`, `integrations.go:351`             |
| `skills:remove-skill`     | `{ id: TargetId }`                   | `SkillsResponse`                | Same errors; modified files are refused, only managed file and now-empty task-plan directory removed.                                          | POST `/api/integrations/<id>/remove`, `integrations.go:351`           |
| `skills:instructions-on`  | `{ id: TargetId }`                   | `SkillsResponse`                | Same errors; no selected instruction file, missing parent, malformed/modified marker block conflict.                                           | POST `/api/integrations/<id>/instructions-on`, `integrations.go:442`  |
| `skills:instructions-off` | `{ id: TargetId }`                   | `SkillsResponse`                | Same errors; preserves outside text and refuses changed managed block.                                                                         | POST `/api/integrations/<id>/instructions-off`, `integrations.go:442` |

Main checks real paths and file identity (including junctioned parents). Skills live outside all
workspaces; instruction files are plain `.md` files, not links, with existing writable parents,
not shared by two targets. Labels are trimmed, 1–80 Unicode code points, no controls. Changing
skillDir retains hashes and leaves the old copy on disk. A reminder must be off before changing
instructionFile/removing the target. LF-normalized content determines skill/block hashes;
raw bytes determine final optimistic concurrency. Every client overwrite/removal backs up first,
re-reads just before atomic replace/delete, and preserves unrelated text/BOM/line endings where
applicable. A config-save failure after a file effect is reported; do not silently claim rollback.

## Desktop and diagnostics

```ts
type PickPurpose = 'workspace' | 'skills' | 'tasks' | 'instruction-file';
interface PickRequest {
  requestId: string;
  purpose: PickPurpose;
}
type PickResponse =
  { path: string; cancelled?: never } | { cancelled: true; path?: never };
type OpenFolderRequest =
  | { target: 'data' | 'logs' | 'tasks' }
  | { target: 'project'; id: ProjectId }
  | { target: 'plan'; key: PlanKey };
type OpenExternalRequest =
  | { target: 'release'; version: string }
  | { target: 'pull-request'; key: PlanKey; number: number };
```

| Channel                     | Request TypeScript type | Success response                                          | Additional errors / constraints                                                                                                                               | Baseline HTTP/source                                                                                                |
| --------------------------- | ----------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `shell:pick`                | `PickRequest`           | `PickResponse`                                            | BUSY, TIMEOUT, IO_ERROR; requestId bounded ASCII token (1–64), scoped to sender; owner-window dialog, two-minute deadline, cancellation is successful result. | POST `/api/settings/pick-folder`, `settings.go:704`; baseline absent/empty purpose becomes workspace                |
| `shell:cancel-pick`         | `{ requestId: string }` | `{ cancelled: boolean }`                                  | May cancel only sender's active dialog; no-op false if already settled. Complete only after adapter confirms closure.                                         | New IPC equivalent of HTTP request abort, `shell_windows.go:146`                                                    |
| `shell:open-folder`         | `OpenFolderRequest`     | `{ opened: true }`                                        | NOT_FOUND for unknown/missing folder, IO_ERROR for Explorer; logs directory may be created first. No raw path accepted.                                       | POST `/api/settings/open-folder`, `settings.go:747`; this is also **Open logs folder**, no log-read endpoint exists |
| `shell:open-external`       | `OpenExternalRequest`   | `{ opened: true }`                                        | NOT_FOUND for unavailable plan/release; INVALID_REQUEST for invalid positive PR number/stable tag; main builds fixed HTTPS GitHub URL.                        | Existing PR and release-note anchors, `web/index.html:862,1610`; new bridge for external opening                    |
| `diagnostics:get`           | `Empty`                 | `{ text: string }`                                        | Redacted text, no paths/prose. Runtime versions become Electron/Chromium/Node, not Go.                                                                        | GET `/api/diagnostics`, `diagnostics.go:121`                                                                        |
| `diagnostics:copy`          | `Empty`                 | `{ copied: true }`                                        | IO_ERROR; main generates same redacted text and calls clipboard.writeText. Does not accept arbitrary text.                                                    | New bridge for renderer clipboard action, `web/index.html:1928`; test coverage in `web_test.mjs:733`                |
| `diagnostics:dismiss-crash` | `Empty`                 | `{ dismissed: true }`                                     | IO_ERROR removing marker; emits state invalidation.                                                                                                           | POST `/api/diagnostics/dismiss-crash`, `diagnostics.go:130`                                                         |
| `app:get-info`              | `Empty`                 | `{ version: string; dataDir: string; platform: 'win32'; sampleModeAllowed?: boolean }` | Scaffold application information; no file read requested by renderer.                                                                                         | New scaffold `app:getInfo` at `a737966:src/shared/ipc.ts`                                                           |
| `app:get-instance`          | `Empty`                 | `{ pid: number; version: string }`                        | Local renderer only; installer health uses a private receipt, never invokes renderer IPC remotely.                                                            | GET `/api/instance`, `instance.go:227`                                                                              |
| `app:open`                  | `{ plan?: PlanKey }`    | `{ pid: number }`                                         | Invalid/unknown plan retains unavailable-plan route; empty opens Overview. Does not accept URLs or executable arguments.                                      | POST `/api/instance/open`, `instance.go:234`                                                                        |

Picked paths are choices, not authorization to write: the destination service validates again.
Open-folder uses `shell.openPath` and must treat its nonempty result string as an error. External
open uses `shell.openExternal` in main only. Keep the scaffold's trusted-primary-click preload
listener: translate allowed PR/release anchors to the discriminated target request and validate
again in main; do not preserve its arbitrary `{url}` request or expose a generic URL opener.
`agent-ops:open?plan=<encoded key>` is an OS activation,
parsed by main's protocol/second-instance handler with one bounded plan parameter; no commands,
file path or arbitrary URL is executed. Notification clicks activate the existing window directly.

## Update DTOs and channels

```ts
type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'restarting'
  | 'updated'
  | 'error';
interface UpdateState {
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
```

| Channel         | Request TypeScript type | Success response | Additional errors / behavior                                                                                                                         | Baseline HTTP/source                           |
| --------------- | ----------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `updates:get`   | `Empty`                 | `UpdateState`    | UNAVAILABLE if updater not initialized; ordinary availability/error state is a successful DTO.                                                       | GET `/api/updates`, `update.go:748`            |
| `updates:check` | `Empty`                 | `UpdateState`    | BUSY if an operation is active; UNAVAILABLE; starts async check, returns checking (202 equivalent).                                                  | POST `/api/updates/check`, `update.go:763`     |
| `updates:apply` | `{ version: string }`   | `UpdateState`    | BUSY, UNAVAILABLE, CONFLICT unless the currently offered newer stable version matches; starts download/verify/install/restart, returns accepted DTO. | POST `/api/updates/apply`, `update.go:408,763` |
| `updates:skip`  | `{ version: string }`   | `UpdateState`    | BUSY, CONFLICT unless current offered version matches, IO_ERROR saving update-preferences.json, UNAVAILABLE.                                         | POST `/api/updates/skip`, `update.go:388,763`  |

Stable versions use `vMAJOR.MINOR.PATCH` with no leading zeroes; normalize Electron semver to the
compatible display/tag form in the adapter. Development/prerelease versions never auto-offer a
stable upgrade by guessing. No feed/token/download URL is accepted over IPC. A test feed is
injected only at isolated launch. Updater events are normalized to the above phases; do not expose
downloaded executable paths, raw error objects or HTML release notes. Error/skip/dismiss/minimize
and explicit restart behavior follow architecture; automatic Go rollback is dropped.

## Bots (Orca reader) DTOs and channels

Bots are read from Orca and the bot folders under `~/.orca/bots`; the app never changes either.
`src/main/modules/orca/paths.ts` is the only file that names Orca paths. The installed app reads
the real home folder; development reads it only when `AGENT_OPS_ORCA_HOME` is set, and tests and
smoke use temporary folders with a fake CLI runner.

- **Orca CLI:** `orca.exe` from the per-user Orca install is called with `execFile`, no shell, a
  10 s timeout and an 8 MiB output limit, and only these argument lists:
  `bot list --json`; `bot item list --bot <uuid> [--all] --limit 100 --json` (Orca needs the bot
  named; the open-only list is added when open items fall outside the newest 100);
  `bot item show --id <uuid> [--after <eventId>] --json`; `bot chats --bot <uuid> --json`.
  UUIDs and event IDs are validated and come only from earlier answers in the cache.
- **Files:** an allowlist: `bot.json` (id, name and agent only), `SOUL.md`, `MEMORY.md`,
  `memory/**/*.md` and `skills/<name>/SKILL.md`. Hidden names (`.env`), names with credential,
  secret, token, password or key, and the folders `webhook-calls`, `lark-inbox`, `tools` and
  `prompts` are never listed or opened. At most 256 KiB of a file is read; no link is followed.
- **Cache:** `<data folder>/orca/cache.json`, written atomically. It keeps bots, items, newest chat
  activity and item status history (comments, reports and event text are not kept).
- **Refresh:** every 2 minutes while the window is visible and every 10 minutes while hidden.
  History is backfilled in the background with `--after` the last known event, at most 2 calls at
  once. Folder changes are noticed with `fs.watch` plus a 60 s poll of file sizes and times.

```ts
interface OrcaStatus {
  reachable: boolean;
  checkedAt: ISOTime | ''; // last successful read; '' before Orca has answered
  error: string; // plain sentence when the last read failed
}
interface BotJournalEntry {
  date: string;
  item: number | null;
  status: string;
  title: string;
}
interface BotReadState {
  server: string; // the paired Orca server the bot lives on; '' for this PC
  unread: { checkedAt: ISOTime | ''; error: string } | null; // Orca could not read it; when its data is from
}
interface BotSummary extends BotReadState {
  id: string; // Orca bot UUID = bot.json id
  name: string;
  agent: string;
  paused: boolean;
  folder: string; // '' when no folder has this id
  openItems: Record<string, number>; // by status
  newestJournal: BotJournalEntry | null;
  liveSessions: number; // recorded sessions with a cwd inside the bot folder
  lastActivityAt: ISOTime | '';
}
interface OrphanBotFolder {
  folder: string;
  name: string;
  id: string;
}
interface BotsResponse {
  bots: BotSummary[];
  orphans: OrphanBotFolder[];
  orca: OrcaStatus;
}
interface BotItemLink {
  kind: string;
  ref: string;
  title: string;
  state: string;
  agent: string;
}
interface BotItem {
  uid: string;
  number: number;
  title: string;
  status: string;
  doneMeans: string;
  question: string;
  waitingOn: string;
  since: ISOTime;
  updatedAt: ISOTime;
  links: BotItemLink[];
}
interface BotFile {
  path: string;
  text: string;
  truncated: boolean;
}
interface BotDetail {
  bot: BotSummary;
  role: BotFile | null; // SOUL.md
  memory: BotFile[]; // MEMORY.md, then memory/**/*.md outside the journal
  journal: BotJournalEntry[]; // newest first
  skills: { name: string; description: string }[];
  items: BotItem[]; // open items, needs-you first
  orca: OrcaStatus;
}
```

| Channel        | Request          | Success        | Errors and rules                                                                                                                           |
| -------------- | ---------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `bots:list`    | `Empty`          | `BotsResponse` | Read-only. Live bots are the ones Orca lists; folders whose id Orca does not list are `orphans`. Before Orca has ever answered, all folders are bots and there are no orphans. |
| `bots:get`     | `{ id: string }` | `BotDetail`    | `id` is a lowercase UUID. NOT_FOUND when neither Orca nor a folder has it. Orphan folders can be opened (no items).                         |
| `bots:refresh` | `Empty`          | `BotsResponse` | Reads Orca now. A closed Orca is not an error: `orca.reachable` is false and cached data is returned.                                      |

Event `bots:changed` `{ checkedAt: ISOTime | '' }` is sent after each Orca read (good or failed),
after history backfill and when bot files change. The window then calls `bots:list` or `bots:get`.

## Mistakes and proofs DTOs and channels

Agents log mistakes and proofs with `agent-ops.exe --mistake` and `agent-ops.exe --proof`; the
owner can also log, triage and withdraw a mistake in the Mistakes view. Both logs are append-only
JSON Lines, one file per UTC month:

- **Folder:** with the **Agent data folder** setting (`agentDataDir` in config.json and in
  `Settings`/`SettingsPatch`, an absolute local path or `''`), `<agent data folder>/logs/mistakes`
  and `<agent data folder>/logs/proofs`. The Agent data folder must already exist; it is never
  created. Without the setting, `<data folder>/mistakes` and `<data folder>/proofs`. Tests inject
  both folders. No folder or file on the way may be a link, and nothing is written elsewhere.
- **Records:** a mistake is `kind: 'logged'`; a correction is a new record with `kind` `triaged`
  (new cause, severity or a note), `fix-approved` or `withdrawn`, and `ref` naming the
  logged mistake. Lines are never edited. A proof stores the path or URL only, never the file.
- **Guards:** text that looks like a password, key or token is refused, every field is capped
  (what 1,000, why 2,000, rule 1,000, note 1,000, ref 1,000 characters; 16 KiB per line, 8 MiB
  per month file), and the same bot, item, cause, what and why within 10 minutes returns the existing ID.
- **Causes (fixed):** `misread-request`, `wrong-assumption`, `skipped-verification`,
  `incomplete-change`, `regression`, `stale-context`, `tool-misuse`, `rule-not-followed`,
  `unclear-report`, `environment` (never blamed, never recurring), `other`.
- **Recurring:** the same cause 3 or more times in 30 days (`cause-30d`); the same bot and cause
  twice in 14 days (`bot-cause-14d`); a `ruleRef` naming a rule or skill that already exists in the
  Agent data folder (`rule-exists`). Withdrawn mistakes and `environment` mistakes (not the
  agent's fault) never count as recurring; environment mistakes still appear in the counts.

```ts
interface MistakeView {
  id: string; // m-<uuid>
  at: ISOTime;
  bot: { id: string; name: string }; // id '' when only a name is known
  agent: string;
  cause: MistakeCause; // after the newest triage
  severity: 'low' | 'medium' | 'high';
  loggedCause: MistakeCause;
  what: string;
  why: string;
  rule: string;
  ruleRef: string; // 'rules/<file>.md' | 'skill:<name>' | ''
  item: string; // '#42' | ''
  afterDone: boolean;
  foundBy: 'self' | 'owner' | 'other-bot' | 'test' | 'user';
  cwd: string;
  triaged: boolean;
  withdrawn: boolean;
  fixApproved: boolean;
  notes: { at: ISOTime; kind: 'triaged' | 'fix-approved' | 'withdrawn'; text: string }[];
  recurring: ('cause-30d' | 'bot-cause-14d' | 'rule-exists')[];
}
interface CauseGroup {
  cause: MistakeCause;
  thisWeek: number; // since Monday 00:00 local time
  lastWeek: number;
  last30Days: number;
  recurring: boolean;
}
interface ProofView {
  id: string; // p-<uuid>
  at: ISOTime;
  kind: 'test' | 'screenshot' | 'live-url' | 'review' | 'check' | 'other';
  item: string; // '#42'
  ref: string;
  note: string;
  bot: { id: string; name: string };
}
interface MistakesResponse {
  folder: string;
  agentDataFolder: boolean;
  mistakes: MistakeView[]; // newest first, withdrawn included
  groups: CauseGroup[];
  proofs: ProofView[]; // newest first
  generatedAt: ISOTime;
  problems: string[];
}
```

| Channel             | Request                                                                                                       | Response                                | Rule                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `mistakes:list`     | `Empty`                                                                                                       | `MistakesResponse`                      | Read-only. Reads the newest 13 month files of both logs.                                                                     |
| `mistakes:log`      | `{ severity, cause, what, why, rule, bot?, item?, afterDone?, foundBy?, ruleRef? }`                            | `{ id: string; duplicate: boolean }`    | The owner logs by hand; `foundBy` defaults to `owner`. `bot` is a name or Orca ID matched against the Orca cache. Refuses secrets. |
| `mistakes:triage`   | `{ id: string; cause?; severity?; note? }`                                                                    | `{ id: string }`                        | Appends a `triaged` record. Needs a change or a note; the mistake must exist and not be withdrawn.                            |
| `mistakes:withdraw` | `{ id: string; note? }`                                                                                       | `{ id: string }`                        | Appends a `withdrawn` record.                                                                                                |

Writes go through the busy gate. Input problems are `INVALID_REQUEST` with a plain sentence; file
problems are `IO_ERROR`. Event `mistakes:changed` `{ at: ISOTime }` is sent when a log file
changes (checked about every second, so an agent's record shows within 2 s); the window then calls
`mistakes:list`.

Command line (no window, no lock, exit code 0 or 1, messages on stderr):

```text
agent-ops.exe --mistake --severity low|medium|high --cause <cause> --what "..." --why "..." --rule "..."
  [--bot <name or ID>] [--item 42] [--after-done] [--found-by self|owner|other-bot|test|user]
  [--rule-ref rules/<file>.md|skill:<name>] [--agent <name>]      -> prints m-<uuid>
agent-ops.exe --mistake --show [--bot X] [--days 30] [--limit 30]
agent-ops.exe --mistake --causes
agent-ops.exe --mistake --withdraw m-<uuid> [--note "..."]   (from the bot folder only)
agent-ops.exe --proof --item 42 --kind <kind> --ref "<path or URL>" [--note "..."] [--bot X]  -> prints p-<uuid>
agent-ops.exe --proof --show --item 42
```

Without `--bot`, the bot comes from `bot.json` when the command runs inside a bot folder (the
installed app looks under the home folder; development only with `AGENT_OPS_ORCA_HOME`).

## Today (no new channels)

The Today view adds no IPC. The window combines what it already reads: `state:get` (plans and
`stale`), `bots:list` plus `bots:get` per bot (open items and their worker links),
`sessions:list` and `mistakes:list`. It refetches on `bots:changed`, `mistakes:changed` and
`state:changed`, and polls sessions every 15 s like the Sessions view. The rules live in the
pure function `buildToday` (`src/renderer/today.ts`): an item is closed when its status is
`done` or `canceled` and never shows; stuck means in progress with no event for more than 24 h
(`updatedAt`; not on a paused bot), waiting for more than 3 days (`since`), a dispatch link `failed`,
`stopped` or `missing` with no later dispatch link that did not fail, or a plan that is not Done and is Blocked or stale. Needs you lists `needs_you`
items with their question, plans whose status starts "Waiting for owner", sessions in the
`waiting` state and high-severity mistakes from the last 7 days that are not triaged or withdrawn.

## Rules & skills catalog DTOs and channels

The catalog (`src/main/modules/catalog/`) reads every rule and skill file an
agent can load and counts each real file once. Sources: `~/.claude/rules`,
`~/.claude/skills` (including `synced/`), each Orca profile's `home/rules` and
`home/skills` (junctions to `~/.claude`, so de-duplicated by real path), each
bot folder's `skills/`, `%APPDATA%/orca/bot-linked-skills/<botId>/skills` and
the agent-skills folder (`rules/`, `skills/`, `bots/<bot>/skills/`). The
agent-skills folder is `AGENT_OPS_SKILLS_DIR` or `agent-skills` next to the
Tasks folder; a relative `AGENT_OPS_SKILLS_DIR` is taken from the home folder.
Only `SKILL.md` and rule `*.md` files are opened (at most 256 KiB, never hidden,
README or secret-like names). The name is checked as found and again after links
are followed; a file that is itself a link is refused, and its real path must lie
inside the real folder of a catalog root. Folder junctions on the way are
allowed. Hard links cannot be told apart from ordinary files, so only the name
filter guards them. At most 2000 files are read (agent-skills first) and the
`synced/` walk visits at most 2000 folders and skips `node_modules`; `capped`
says when files were left out. Git is called with three fixed argument lists
inside agent-skills, each after `-c core.fsmonitor=false`,
`-c core.untrackedCache=false`, `-c log.showSignature=false` and
`-c core.quotePath=false`: `rev-parse --show-toplevel`,
`status --porcelain=v1 -z --untracked-files=all -- .` and
`log -n 2000 --format=%x1e%cI%x1f%s --name-only -- .`. Git flags stay off
unless the repository root is the agent-skills folder or the folder above it.
Only the installed app, or development with `AGENT_OPS_ORCA_HOME`, reads the
real home folder and calls git; tests and smoke never do.

```ts
interface CatalogItem {
  id: string; // 16 hex characters of a real-path hash
  name: string;
  kind: 'rule' | 'skill';
  description: string;
  version: string; // front matter version: or agent-ops-skill:, or ''
  hash: string; // first 12 hex of SHA-256
  realPath: string;
  locations: { source: string; label: string; path: string }[];
  usedBy: string[]; // "Claude Code", "Orca profile 1a2b3c4d", "Bot <name>"
  lastChanged: ISOTime | ''; // commit time in agent-skills, else file time
  lastReason: string; // CHANGELOG reason or commit subject
  inRepo: boolean;
  flags: {
    duplicate: 'same' | 'differs' | null; // same name and kind, other real path
    outdated: string | null; // "v5; newest is v6", also against the app's task-plan
    changedOutsideGit: boolean; // uncommitted edits in agent-skills
    notInRepo: boolean; // loaded from a folder not linked to agent-skills (synced/ excluded)
    notLinked: boolean; // in agent-skills, but no agent folder loads it
  };
}
interface CatalogResponse {
  items: CatalogItem[];
  agentSkills: { dir: string; found: boolean; git: boolean; error: string };
  capped: boolean; // the 2000-file cap was hit; some files are not shown
  readAt: ISOTime;
}
interface CatalogContent {
  id: string;
  path: string;
  text: string;
  truncated: boolean;
}
```

| Channel           | Request          | Success           | Errors and rules                                                                                           |
| ----------------- | ---------------- | ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `catalog:list`    | `Empty`          | `CatalogResponse` | Read-only. Served from a 15 s cache. A missing agent-skills folder or failed git is not an error.          |
| `catalog:refresh` | `Empty`          | `CatalogResponse` | Reads again now.                                                                                           |
| `catalog:get`     | `{ id: string }` | `CatalogContent`  | `id` is 16 lowercase hex characters from the last read. NOT_FOUND when unknown. Never takes a path.        |

`shell:open-folder` also accepts `{ target: 'catalog', id }`: main resolves the
folder from its own last catalog read, and the path policy allows only those folders.

### MCP servers

The MCP servers section of Rules & skills reads the config files directly and starts nothing:
`~/.claude.json` (user and per-project servers), each Orca profile's `.claude.json`, `.mcp.json` in
known folders (Settings workspaces, Claude and Codex projects, bot folders), Claude Code plugins
(`installed_plugins.json`, each plugin's `.mcp.json` or `plugin.json`, enabled by `settings.json`),
`mcp-needs-auth-cache.json` names for **Needs sign-in**, and Codex `config.toml` (`~/.codex` and Orca's
Codex home). Files are narrowed while they stream through the parser: only the server name, scope,
file, transport, the command's program name or the URL host, and the names of inline values that
look like secrets (`env API_TOKEN`, `args --api-key`, `url user info`) are kept. Env values, headers,
arguments and URL credentials never reach the window, a log or the cache. JSON over 1 MiB (32 MiB
for `.claude.json`) or TOML over 1 MiB is skipped with a fixed note; malformed files get a fixed note.

The approved list is `mcp/servers.json` in the catalog's agent-skills folder (`AGENT_OPS_SKILLS_DIR`,
or `agent-skills` next to the Tasks folder). **Missing** is flagged only for bots an approved server's
`whoShouldHaveIt` names (bot name, id, folder, `agent:<agent>` or `*`).

The Orca check (`orca bot tools --bot <uuid> --json`) starts every MCP server that bot has and takes
about 40 s, so it runs only on `mcp:check` for one bot, one at a time. Orca's output is narrowed while
it streams (names, own or inherited, plugin, transport and a fixed problem category); results are
cached in `<dataDir>/mcp/cache.json`, capped at 256 KiB like the approved list.

```ts
interface McpApprovedServer { name: string; type: 'command' | 'url' | null; scope: 'user' | 'plugin'; purpose: string; whoShouldHaveIt: string[] }
interface McpServer { id: string; name: string; plugin: string; fullName: string; scope: 'user' | 'project' | 'plugin' | 'codex'; where: string; file: string; project: string; transport: 'command' | 'url' | 'plugin' | null; target: string; usedBy: string[]; bots: string[]; approved: boolean; disabled: boolean; needsSignIn: boolean; secrets: string[]; inGitRepo: boolean }
interface McpTokenWarning { file: string; keys: string[] }
interface McpBotServer { name: string; source: 'own' | 'inherited'; plugin: boolean; type: 'command' | 'url' | null; approved: boolean; problem: 'sign-in' | 'not-starting' | '' }
interface McpBot { id: string; name: string; agent: string; servers: string[]; missing: string[]; checkedAt: ISOTime | ''; error: string; checked: McpBotServer[] }
interface McpResponse { servers: McpServer[]; approved: McpApprovedServer[]; approvedError: string; warnings: McpTokenWarning[]; notes: { file: string; error: string }[]; files: string[]; bots: McpBot[]; checking: string; orca: OrcaStatus; readAt: ISOTime }
```

| Channel     | Request          | Success       | Errors and rules |
| ----------- | ---------------- | ------------- | ---------------- |
| `mcp:list`  | `Empty`          | `McpResponse` | Read-only; reads the config files again. Never calls Orca. |
| `mcp:check` | `{ id: BotUuid }` | `McpResponse` | Starts the Orca check for one bot Orca lists and returns at once with `checking` set to its id; ignored while another check runs. A failed check keeps the last answer and sets `error`. |

Event `mcp:changed` `{ checking: boolean }` is sent when a check starts and when it ends.

### Backup (Settings > Backup)

A run saves the Agent data folder and the bots' memory as one commit on a branch that holds only
backups (`agent-ops-backup` unless `backupTarget.branch` names another) in the repository set in
Settings > Backup. It (1) asks GitHub and reads the branch there, (2) copies each bot folder's
`SOUL.md`, `MEMORY.md` and `memory/**/*.md` into a mirror under `<dataDir>/backup/memory/`, (3) builds
the commit with an index and work folder of its own, with the mirror as `bots/<bot folder>/memory-copy/`,
and (4) pushes `<commit>:refs/heads/<branch>` to the repository's https URL, never forced. The rules live
in `src/main/modules/backup/rules.ts`: the
allowlist above, no links or hard links followed or written, 1 MiB per file, strict UTF-8 or
BOM-marked UTF-16. A file named `.env*`, `*.pem` (and other key files), `id_rsa`, `keys`, `credentials`,
`secrets` or `tokens` (as the whole name, any extension), `settings*.json`, `.claude.json`, `auth.json`,
`.mcp.json`, `.npmrc`, `.netrc` or a transcript is never copied or committed anywhere; only the file
name is checked, so a skill or rule about tokens or secrets is still backed up. Bot memory (the copy
step and `bots/*/memory-copy`) also refuses any name or folder containing credential, secret, token,
password or keys, and under `bots/` also `webhook-calls`, `lark-inbox` and `tools`. Every file is
checked, on the bytes that are committed, with the backup's secret pattern (including the Vietnamese
`mật khẩu:` and `mk:` labels) and `looksSecret`, both in the mistakes module (`looksLikeSecret`); a match of either is skipped and
reported as "possible secret". JavaScript has no regex match timeout; every
alternative is bounded per starting position and the text is at most 1 MiB. Copies whose source file
is gone are removed.

Paths come from settings, never from the window: the Agent data folder is the `agentDataDir`
setting and must already exist; its git root must be that folder or the folder just above it. Bot
folders are `<home>/.orca/bots` of the home folder the catalog reads. The owner's HEAD, branches, index,
`FETCH_HEAD` and working files are never written; only objects and the hidden
`refs/agent-ops/backup-pushed/*` ref are added to the repository. The run is refused while
`rebase-merge`, `rebase-apply`, `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD` or `BISECT_LOG` exists
(`rev-parse --git-path`); a detached HEAD is fine. Git runs with fixed argument lists, no shell,
the staging folder's own git folder and attributes (so no conversion changes a byte), `GIT_SAFE_CONFIG`
plus `commit.gpgSign=false`, `gc.auto=0`, `http.followRedirects=false`,
`--literal-pathspecs` and `core.hooksPath=<dataDir>/backup/no-hooks` (an empty folder made fresh for
each run), so the repository's own hooks never run; network calls run with `GCM_INTERACTIVE=never` and
`GIT_TERMINAL_PROMPT=0`. Writes are never killed by closing or an update install; only their time limit
stops them. A run with no change makes no commit. The commit carries git's own identity, or
`Agent Ops <agent-ops@localhost>` when git has none.

Nothing is pushed when no repository is set, when a `url.*.insteadOf` setting rewrites its address, or
when `gh api repos/<owner>/<name>` does not say private, same name and push access. A branch that holds
any commit that is not a backup is refused. The new commit goes on top of the branch as it is on GitHub;
if it moves during the run, git rejects the push, nothing is overwritten and the next run builds on it.
A run stops with `lastRun.confirm` before anything is committed when it would remove a file under
`logs/`, `rules/` or `drafts/`, lines of a `logs/**/*.jsonl`, more than 10 other files, or any file while
the branch's tip is not this PC's last push; and when this PC pushed before but the branch is gone. The
ID is a hash of the question (kind, tip or ref, full file list, every lost log line). Bot memory
counts too while the tip is not this PC's own. A file whose content the commit holds under another name is not removed.
`uncommitted` is set when agent-skills has uncommitted changes. Its PowerShell commands name each
safe file; what the backup refuses is in `leftOut` with the reason. `overdue` is true when safe files
have waited over 7 days, counted from when the app first saw them or the newest commit in the folder
(`<dataDir>/backup/uncommitted.json`).
A run counts as done only when it pushed or found nothing new on GitHub (`lastReachedAt`); otherwise
`BackupStatus.problem` says why.

The backup is available only when main passes git and gh runners (the installed app, or development
with `AGENT_OPS_ORCA_HOME`); the daily run is on only in the installed app: two minutes after start,
then every 30 minutes it runs when the last run that reached GitHub started 24 hours ago or more, or
when the last run did not reach GitHub and started 25 minutes ago or more. Before an update installs no new run
starts and a running one stops after its current git step. The last run is written atomically to
`<dataDir>/backup/last-run.json`. Tests use temp repositories, a bare remote and a fake `gh`.
```ts
interface BackupSkip { path: string; reason: string } // path relative to the Agent data folder
type BackupPushState = 'pushed' | 'refused' | 'failed' | 'nothing' | 'skipped';
interface BackupRun { trigger: 'manual' | 'daily'; startedAt: ISOTime; finishedAt: ISOTime; bots: number; copied: number; unchanged: number; removed: number; skipped: BackupSkip[]; skippedTotal: number; commit: string; committedFiles: number; push: BackupPushState; pushMessage: string; error: string; confirm?: BackupConfirm; lastReachedAt: ISOTime | '' }
interface BackupConfirm { id: string; kind: 'remove' | 'restart'; files: string[]; total: number; lines?: { file: string; lines: string[]; total: number }[] } // files: at most 200; lines: at most 50 per log
interface BackupUncommitted { files: number; since: ISOTime; overdue: boolean; commands: string[]; leftOut: BackupSkip[]; leftOutTotal: number } // leftOut: at most 200
interface BackupStatus { available: boolean; reason: string; folder: string; botsFolder: string; daily: boolean; running: boolean; lastRun: BackupRun | null; nextRunAt: ISOTime | ''; problem: string; uncommitted: BackupUncommitted | null }
```

| Channel      | Request | Success        | Errors and rules |
| ------------ | ------- | -------------- | ---------------- |
| `backup:get` | `Empty` | `BackupStatus` | Read-only. |
| `backup:run` | `Empty` | `BackupStatus` | Starts a run and returns at once with `running: true`; joins a run already going. `UNAVAILABLE` with the reason when backup is off or the Agent data folder is not set. Takes no path. |
| `backup:confirm` | `{ id: string }` | `BackupStatus` | The owner's yes to the question that stopped the last run (`lastRun.confirm`). Starts a run that may do exactly that and stops again when it would do more. `CONFLICT` when the last run asks something else or a run is going. |

Event `backup:changed` `{ running: boolean }` is sent when a run starts and when it ends.

## Weekly scorecard DTOs and channels

The scorecard (`src/main/modules/scorecard/`) gives one row per bot for a calendar week (Monday
00:00 to Monday 00:00, local time, the same rule as the Mistakes view and the Orca plugin), next
to the week before. It reads only what Agent Ops already keeps: the Orca cache (items, their
cached status events and worker links), the mistake and proof logs, and bot journals through the
bot-folder allowlist. The metric math is pure (`metrics.ts`) and tested on synthetic data:

- **Done / canceled:** an item counts in the week of a status event that moved it to `done`
  (`canceled`/`cancelled`); with no such event cached, an item that is done now counts in the week
  of its `closedAt`. **Opened:** `createdAt` in the week. **Journal done:** `done` journal lines
  that week, shown only when it differs.
- **Median cycle time:** hours from `createdAt` to done, over the week's done items.
- **Needed you:** `needs_you` periods (from the status event that set `needs_you` to the next status
  event, or now) that started in the week, and hours spent in `needs_you` inside the week.
- **Worker failures:** dispatch links `failed`, `stopped` or `missing`. Links carry no time, so
  they count in the week the item closed, or last changed while open.
- **Right first time:** done items with no mistake logged against their item number (withdrawn and
  `environment` mistakes left out) and no failed worker. **Proof:** done items with at least one
  proof record. Both are percentages, `null` with no done item, and the window shows "mistakes
  logged" next to every rate.
- **Redone:** mistakes logged that week with `afterDone`. **Top causes:** the 3 most frequent
  causes that week (`environment` left out) with up to 2 newest examples each.
- **Readiness:** "Ready for more" when, over the last 2 finished weeks, every week has at least
  `minDonePerWeek` done tasks, right first time and proof meet their percentages (over both weeks
  together) and there are at most `maxHighSeverity` high-severity mistakes; otherwise "Stabilize
  first" with one sentence per failed threshold. The thresholds are the `readiness` setting
  (`Settings.readiness`, `SettingsPatch.readiness`, `readiness` in config.json; whole numbers 0 to
  100; defaults 5, 80, 90, 0 are not saved; a bad saved value falls back to its default).
- **Rows:** every bot Orca lists, then bots that appear only in that week's mistakes
  (`inOrca: false`). Mistakes with no bot are reported in `problems`. A bot filter that matches no
  row is `INVALID_REQUEST`.
- Rates are compared unrounded; a reason shows one decimal when the rate is within 1 of its
  threshold. With no task done in the 2 weeks a bot is never Ready, even with a threshold of 0.

**Frozen snapshots:** `<agent data folder>/logs/scorecards/YYYY-Www.json` (without the setting,
`<data folder>/scorecards`). A finished week stays live and "not final" for 7 days after it ends, so
mistakes and proofs logged late still count. It is frozen the first time it is read once the grace
period is over, Orca was read after the grace period (and at most 28 days after the week ended) and
every cached item's event history has been read up to its newest event. The snapshot is written
atomically (a temporary file, then a link or rename into place); a valid snapshot is never
rewritten and a damaged one is replaced. Later reads use the snapshot. Orca lists at most 100 items
per bot: when a bot hit that limit and its oldest cached closed item changed after the week
started, the week names that bot in `partialBots` (kept in the snapshot) and a note says older
tasks may be missing. Older weeks without a snapshot are computed from what the cache still holds,
with a note.

**Approve a fix** (owner action): writes `drafts/fix-<date>-<rule>-<id>.md` in the Agent data folder
(without the setting, `<data folder>/drafts`) and appends a `fix-approved` correction with
`note` (the rule), `ruleRef` and `draft` (file name) to the mistake log. Nothing else is written,
and nothing is sent: **Copy message for bot** only writes the clipboard. A fix shows as applied
once the Rules & skills catalog has a rule (`rules/<name>.md`) or skill (`skill:<name>`) of that
name with a known change time at or after the approval. A match in agent-skills wins; a match
elsewhere is still applied and `appliedWhere` names its place. The draft is created first and
removed again if the record cannot be appended; approvals run one at a time and re-check the log,
so a mistake gets at most one approved fix.

```ts
interface ReadinessThresholds { minDonePerWeek: number; rightFirstTime: number; proofRate: number; maxHighSeverity: number }
interface ScorecardExample { id: string; what: string; item: string; severity: Severity; rule: string; ruleRef: string; fixApproved: boolean }
interface ScorecardCause { cause: MistakeCause; count: number; examples: ScorecardExample[] }
interface BotWeekMetrics {
  done: number; canceled: number; opened: number;
  medianCycleHours: number | null;
  needsYouTimes: number; needsYouHours: number;
  workerFailures: number;
  rightFirstTimeCount: number; rightFirstTime: number | null; // percent
  proven: number; proofRate: number | null; // percent
  redone: number; mistakesLogged: number; highSeverity: number;
  topCauses: ScorecardCause[];
  journalDone: number | null; // null without a bot folder
  doneItems: number[]; unproven: number[];
}
interface ScorecardWeek { id: string; start: ISOTime; end: ISOTime; complete: boolean; frozen: boolean; frozenAt: ISOTime | ''; partialBots: string[] }
interface Readiness { state: 'ready' | 'stabilize'; reasons: string[]; weeks: string[] }
interface ScorecardRow extends BotReadState { bot: { id: string; name: string }; inOrca: boolean; week: BotWeekMetrics; previous: BotWeekMetrics; readiness: Readiness }
interface ScorecardFix { id: string; at: ISOTime; mistake: string; bot: { id: string; name: string }; cause: MistakeCause; item: string; ruleRef: string; rule: string; draft: string; applied: boolean; appliedAt: ISOTime | ''; appliedWhere: string; message: string }
interface ScorecardResponse { week: ScorecardWeek; previous: ScorecardWeek; rows: ScorecardRow[]; thresholds: ReadinessThresholds; readinessWeeks: string[]; fixes: ScorecardFix[]; weeks: string[]; orcaCheckedAt: ISOTime | ''; folder: string; draftsFolder: string; generatedAt: ISOTime; problems: string[] }
```

| Channel                  | Request                                          | Success             | Errors and rules |
| ------------------------ | ------------------------------------------------ | ------------------- | ---------------- |
| `scorecard:get`          | `{ week?: 'this' \| 'last' \| 'YYYY-Www' }`      | `ScorecardResponse` | Reads; may create the frozen snapshot of a finished week. `INVALID_REQUEST` for a week that is not valid or has not started. |
| `scorecard:approve-fix`  | `{ mistake: m-<uuid>; ruleRef: string; rule: string }` | `ScorecardFix` | Owner action through the busy gate. `ruleRef` is `rules/<file>.md` or `skill:<name>`; the rule is at most 1,000 characters and refused when it looks like a secret. `INVALID_REQUEST` for an unknown or withdrawn mistake or a second approval; `IO_ERROR` when the Agent data folder is missing. Sends `mistakes:changed`. |
| `scorecard:copy-message` | `{ id: m-<uuid> }` (the fix-approved record)     | `{ copied: true }`  | Writes the fix's message to the clipboard; never sends it. `NOT_FOUND` for an unknown fix. |

Command line, for the Monday review automation (no window, no lock, exit code 0 or 1, messages on
stderr; the app schedules nothing):

```text
agent-ops.exe --scorecard [--week this|last|2026-W50] [--bot <name or ID>] [--format text|json]
```

It prints the same scorecard (JSON leaves out the clipboard message) and may freeze a finished
week, like `scorecard:get`. With a home folder (the installed app, or development with
`AGENT_OPS_ORCA_HOME`) it also runs a read-only Rules & skills catalog scan, so approved fixes show
as applied. A `--bot` with no row exits 1.

## Suggestions DTOs and channels

Repeated work that no skill covers yet. Main reads done items closed in the last 30 days from the
Orca cache (`<dataDir>/orca/cache.json`, all bots), plans changed in the last 30 days from the
ledger, skills from the Rules & skills catalog and proofs from the proof log. Grouping is pure
(`src/main/modules/suggestions/group.ts`): titles become words (accents folded like the window's
`fold()`, lower case for matching; numbers, one-letter, over-40-letter and a few English and
Vietnamese filler words left out), neighbouring words make word pairs, and the pair shared by the
most different items (or plans) starts a group that grows into the longest phrase they all share.
An item joins only when that phrase covers at least a third of its own pairs, and each item is in
one suggestion at most. A smaller group with a longer phrase mostly inside a bigger one ("send
weekly sales report march" inside "send weekly sales report") is a **variant**: it is listed under
the bigger suggestion (`variants`) and counts once toward the cap. It is a suggestion of its own,
taken first, only when it holds at least a quarter of the bigger group or the bigger phrase is
generic (2 words or fewer), and not when another group with a specific phrase would list it as a
variant. Dismissing a suggestion, or a skill covering it, hides its variants too. The topic keeps
at most 12 words and its key at most 190 characters; it is the whole phrase as most titles wrote it
(`SKU`, `Báo cáo`), never mixed word by word. A group
of 3 or more becomes a suggestion unless a catalog skill's name shares a word pair with it, every
word of a skill name of 2 or more words is in it, or a skill's description holds half of its
pairs; a skipped (matched or dismissed) group takes no items, and the 30-suggestion cap counts
only shown suggestions. Proofs are attached when both the item number and the bot (Orca ID, else
name) match. 8000 titles group in well under a second on the main process.
The only writes: **Dismiss** stores the topic in
`<dataDir>/suggestions/dismissed.json` (written atomically; hidden for 90 days, also any longer or
shorter form of it), and **Make a skill** creates `<dataDir>/drafts/skills/<name>/SKILL.md`, built
from the items' cleaned titles, done-means and proofs. The window sends only the suggestion key and
a skill name; main finds the suggestion again, checks the name (a-z, 0-9 and single dashes, at most
64, no device names), refuses links on every folder below the data folder, checks the real folder
stays inside the data folder, writes a temporary file and hard-links it into place (`wx` copy on
drives without links), so a draft appears whole and an existing draft is never replaced
(`created: false`, nothing written). A corrupt `dismissed.json` is copied to
`dismissed.json.<UTC time>.bad` before the next Dismiss replaces it, and `problems` says so. Text that looks like a secret is left out. "Copy message for
bot" only copies text to the clipboard; the app never sends anything.

```ts
interface SuggestionProof { kind: ProofKind; ref: string; note: string }
interface SuggestionSource { kind: 'item' | 'plan'; ref: string; title: string; owner: string; at: ISOTime; doneMeans: string; proofs: SuggestionProof[] }
interface SuggestionVariant { key: string; topic: string; refs: string[] }
interface Suggestion { key: string; topic: string; from: 'items' | 'plans'; sources: SuggestionSource[]; variants: SuggestionVariant[]; text: string; name: string; draft: string }
interface SuggestionDismissal { key: string; topic: string; at: ISOTime; until: ISOTime }
interface SuggestionsResponse { suggestions: Suggestion[]; dismissed: SuggestionDismissal[]; looked: { items: number; plans: number; skills: number; days: number }; draftsDir: string; orcaCheckedAt: ISOTime | ''; problems: string[]; generatedAt: ISOTime }
interface SuggestionMakeRequest { key: string; name: string }
interface SuggestionMakeResult { name: string; path: string; created: boolean; message: string }
```

| Channel               | Request                 | Success                | Errors and rules |
| --------------------- | ----------------------- | ---------------------- | ---------------- |
| `suggestions:list`    | `Empty`                 | `SuggestionsResponse`  | Read-only. Inputs that cannot be read are left out and named in `problems`. |
| `suggestions:dismiss` | `{ key }`               | `SuggestionsResponse`  | `key` is a-z words separated by single spaces, at most 200 bytes. INVALID_REQUEST when the suggestion is no longer shown. Busy gate. |
| `suggestions:restore` | `{ key }`               | `SuggestionsResponse`  | Removes the dismissal; nothing happens when there is none. Busy gate. |
| `suggestions:make`    | `SuggestionMakeRequest` | `SuggestionMakeResult` | INVALID_REQUEST for a name that is not a-z, 0-9 and single dashes, a suggestion no longer shown, or a link below the data folder. Never a path from the window. Busy gate. |

Command line for the Monday automation: `agent-ops.exe --suggestions [--format text|json]`, in
the same headless command mode as `--mistake` (no lock, no window). It reads the Orca cache and the
plan overview the app last saved, the catalog (the real home only in the installed app), the proof
log and the dismissals, and writes nothing. Text lists one `Make a skill for: …` line per
suggestion; JSON is `SuggestionsResponse`. Exit code 1 with a plain message for other options.

## Main-to-renderer events and resynchronization

```ts
interface EventMap {
  'state:changed': { generation: number };
  'settings:changed': Settings;
  'updates:changed': UpdateState;
  'bots:changed': { checkedAt: ISOTime | '' };
  'mistakes:changed': { at: ISOTime };
  'mcp:changed': { checking: boolean };
  'backup:changed': { running: boolean };
  'app:activate': {
    plan: PlanKey | null;
    route: 'overview' | 'plan' | 'settings';
  };
}
```

| Baseline stream/action                                                 | Target event and rule                                                                                                                                                                   |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/events` unnamed `data: change` (`main.go:1271`)                      | `state:changed`; no plan data in invalidation. Main coalesces repeated changes; renderer calls state:get and accepts newest generation. Settings/refresh/crash changes trigger it.      |
| `/events` `retry: 3000`                                                | Dropped transport control. Electron renderer recovery subscribes again, then gets a complete state/settings/update snapshot.                                                            |
| `/events` comment `: ping` every 25 seconds                            | Dropped transport keepalive. No fake activity/notification event; renderer fallback reads state every 30 seconds.                                                                       |
| Update UI polls `/api/updates` (there is **no update SSE event**)      | `updates:changed` is a target extension; also call updates:get initially and after recreation. Event DTO equals get response.                                                           |
| Settings updates invalidate state in Go; scaffold has a settings event | Keep `settings:changed` with full Settings after a committed settings change; paired state invalidations still refetch state. Settings consumers subscribe before initial settings:get. |
| Instance open, toast/protocol and tray Settings activation             | `app:activate`, queued until trusted top frame finishes loading; renderer routes then focuses. The second-instance path calls the same main service directly.                           |

Activity kinds are persisted state entries, **not** independent IPC channels or baseline SSE event
names. Event subscriptions have no renderer-selected topic, arbitrary payload or generic IPC
event object. Main sends only to registered UI webContents and removes listeners on destruction.
Subscribe before fetching to avoid missed changes, serialize/refetch when an invalidation arrives
during a fetch, and always fetch a new snapshot after a main-process restart.

## HTTP paths with no IPC equivalent

`GET/HEAD /`, `/icons/*`, `/fonts/*` become packaged protocol assets (unknown assets fail closed).
`/open` is the retired one-time cookie exchange. `/events` is replaced as above. Method errors
and security failures are transport validation, not additional channels. Unknown `/api/*` routes
remain unavailable; specifically do not restore plan status writes, drag/drop updates, execution,
agent assignment or retired run endpoints. Uninstall is an NSIS owner action, not an app IPC
channel. It uses the same guarded Skills cleanup service when explicitly selected, retains data
by default and never removes Tasks plans.

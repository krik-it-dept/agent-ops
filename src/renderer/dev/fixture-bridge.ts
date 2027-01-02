import {
  createBridge,
  type Invoker,
  type Subscriber,
} from '../../shared/contracts/bridge';
import type {
  AgentOpsBridge,
  BackupStatus,
  BotDetail,
  BotWeekMetrics,
  ScorecardResponse,
  BotsResponse,
  CatalogItem,
  CatalogResponse,
  McpResponse,
  McpServer,
  EventMap,
  FoundBy,
  MistakeCause,
  MistakesResponse,
  MistakeView,
  Plan,
  Severity,
  Settings,
  SkillsResponse,
  StateResponse,
  SuggestionsResponse,
  TargetStatus,
  UpdateState,
  SettingsPatch,
  PlanMove,
  TargetInput,
  AppError,
  RequestMap,
  ResponseMap,
  Result,
} from '../../shared/contracts';
import { DEFAULT_READINESS, PLAN_STATES } from '../../shared/contracts';

export type FixtureMode =
  | 'demo'
  | 'setup'
  | 'empty'
  | 'hidden'
  | 'error'
  | 'loading'
  | 'update'
  /** The demo with more than one List page of tasks. */
  | 'large';
const now = '2026-11-10T09:30:00.000Z';
export function samplePlan(
  name = 'Improve search',
  repo = 'Ledger',
  project = 'studio',
): Plan {
  const steps: Plan['steps'] = [
    {
      status: 'done',
      text: 'Keep accented text in results',
      line: 10,
      milestone: 'M1',
      index: 0,
    },
    {
      status: 'done',
      text: 'Compare existing content',
      line: 11,
      milestone: 'M1',
      index: 1,
    },
    {
      status: 'doing',
      text: 'Test search',
      line: 18,
      milestone: 'M2',
      index: 0,
    },
    {
      status: 'todo',
      text: 'Verify result #12',
      line: 19,
      milestone: 'M2',
      index: 1,
    },
    {
      status: 'blocked',
      text: 'Wait for sample data from the owner',
      line: 24,
      milestone: '',
      index: 4,
    },
  ];
  return {
    project,
    projectName: project === 'studio' ? 'Studio' : 'Personal',
    repo,
    root: 'C:/Sample/Workspace/' + repo,
    gh: 'https://github.com/example/sample',
    name,
    owner: 'Minh',
    goal: 'Find the right work and keep the recorded evidence.',
    spec: name + '.md',
    next: 'Check results against real data',
    status: 'Implementing',
    tone: 'doing',
    step: 1,
    mtime: now,
    revision: 'a'.repeat(64),
    decisions: [
      {
        key: '202611100900',
        when: '10/11 09:00',
        text: 'Keep accented text and source order',
      },
    ],
    questions: [
      {
        key: '202611100915',
        when: '10/11 09:15',
        ask: 'Lock the sample data set?',
        answer: '',
        open: true,
      },
    ],
    milestones: [
      {
        id: 'M1',
        title: 'Prepare the source',
        state: 'done',
        summary: 'Existing content has been compared.',
        progress: { done: 2, total: 2 },
        steps: steps.slice(0, 2),
      },
      {
        id: 'M2',
        title: 'Release and verify',
        state: 'doing',
        summary: 'Keep changes small and check each step.',
        progress: { done: 0, total: 2 },
        steps: steps.slice(2, 4),
      },
    ],
    steps,
    source: 'tasks',
    workspace: repo,
    file: `C:/Sample/Tasks/${repo}/${name}.md`,
  };
}
export function fixtureData(mode: FixtureMode = 'demo'): {
  snapshot: StateResponse;
  settings: Settings;
  skills: SkillsResponse;
  update: UpdateState;
} {
  const plans = [
    samplePlan(),
    {
      ...samplePlan('Content awaiting review'),
      status: 'Waiting for owner - Please confirm the release wording',
      tone: 'pending' as const,
    },
    {
      ...samplePlan('Fix sync', 'Services'),
      status: 'Blocked - The sample service is unavailable',
      tone: 'bad' as const,
    },
    {
      ...samplePlan('Finish the sample'),
      status: 'Done',
      tone: 'ok' as const,
      questions: [],
    },
    {
      ...samplePlan('Kế hoạch cũ', 'Ledger', 'personal'),
      source: 'legacy' as const,
    },
  ];
  for (let i = 1; i <= 12; i++)
    plans.push({
      ...samplePlan(
        `Plan ${i}`,
        `Workspace ${i}`,
        i % 2 ? 'studio' : 'personal',
      ),
      status: i % 3 ? 'Testing' : 'Planning',
      tone: i % 3 ? 'review' : 'idle',
      questions: [],
      steps:
        mode === 'large'
          ? Array.from({ length: 20 }, (_, n) => {
              const base = samplePlan().steps;
              return {
                ...base[n % base.length]!,
                text: `${base[n % base.length]!.text} ${n + 1}`,
                line: 100 + n,
                index: n,
              };
            })
          : samplePlan().steps.slice(0, 4),
    });
  const agents = [
    'Claude',
    'Codex',
    'Gemini',
    'Antigravity',
    'Cursor',
    'Copilot',
  ];
  for (const [index, plan] of plans.entries()) {
    if (index === 4 || index === 8) continue;
    if (index === 3) {
      plan.steps = plan.steps.map((step) => ({ ...step, status: 'done' }));
      plan.next = 'The sample is finished and checked';
    }
    plan.agent = index === 1 ? '' : agents[index % agents.length]!;
    const executor = agents[(index + 1) % agents.length]!;
    plan.steps = plan.steps.map((step, i) => ({
      ...step,
      ...(i === 3 ? {} : { executors: [i === 0 ? 'Claude' : executor] }),
    }));
    plan.milestones = plan.milestones.map((m) => ({
      ...m,
      ...(index === 3 ? { state: 'done' as const } : {}),
      progress: {
        done: plan.steps.filter(
          (s) => s.milestone === m.id && s.status === 'done',
        ).length,
        total: plan.steps.filter((s) => s.milestone === m.id).length,
      },
      steps: plan.steps.filter((step) => step.milestone === m.id),
    }));
    plan.runs = plan.steps
      .filter((step) => step.status !== 'todo')
      .map((step, i) => ({
        runId: `sample-${index}-${i}`,
        agent: step.executors?.[0] || executor,
        coordinator: plan.agent || 'Claude',
        role: 'executor',
        event:
          step.status === 'blocked'
            ? 'blocked'
            : step.status === 'done'
              ? 'done'
              : 'progress',
        active: step.status === 'doing' && index !== 3,
        startedAt: '2026-11-10T08:00:00.000Z',
        updatedAt: i === 0 ? '2026-11-10T08:30:00.000Z' : now,
        step: { line: step.line, text: step.text, milestone: step.milestone },
        result:
          step.status === 'blocked'
            ? 'Waiting for the owner to provide sample data'
            : step.status === 'done'
              ? 'Checked accented text and compared results'
              : 'Testing search on sample data',
      }));
  }
  const empty = ['empty', 'hidden', 'setup'].includes(mode);
  const settings: Settings = {
    setupRequired: mode === 'setup',
    setupComplete: mode !== 'setup',
    notifications: true,
    theme: 'system',
    textSize: 'default',
    shortcuts: true,
    claudeHooks: true,
    agentDataDir: '',
    readiness: { ...DEFAULT_READINESS },
    startWithWindows: false,
    startupManaged: true,
    dataDir: 'C:\\Sample\\AgentOps',
    configFile: 'C:\\Sample\\AgentOps\\config.json',
    tasksDir: empty ? '' : 'C:\\Sample\\Tasks',
    tasksDirSuggested: 'C:\\Sample\\Tasks',
    legacyPlanCount: empty ? 0 : 1,
    previousTasksDir: 'C:\\Sample\\PreviousTasks',
    previousPlanCount: empty ? 0 : 2,
    projectsOverridden: '',
    warning: '',
    readOnly: '',
    version: 'v0.5.0',
    projects:
      empty && mode !== 'hidden'
        ? []
        : ['Studio', 'Personal'].map((name, i) => ({
            id: name.toLowerCase(),
            path: `C:\\Sample\\${name}`,
            name,
            kind: 'folder',
            enabled: mode !== 'hidden',
            addedAt: now,
            exists: true,
            repos: [
              {
                name: i ? 'Ledger' : 'Services',
                path: `C:\\Sample\\${name}\\Work`,
                hasTasks: true,
                planCount: 3,
              },
            ],
          })),
  };
  const snapshot: StateResponse = {
    generation: 1,
    appVersion: settings.version,
    state: {
      generatedAt: now,
      projects: [],
      repos: [],
      plans: empty ? [] : plans,
      diagnostics: empty
        ? []
        : [
            {
              project: 'personal',
              repo: 'Ledger',
              plan: 'Kế hoạch cũ',
              file: 'C:/Sample/Workspace/old.md',
              kind: 'unclosed-fence',
              message:
                'A code fence does not close. Later lines could not be read.',
            },
          ],
    },
    activity: empty
      ? []
      : [
          {
            ts: now,
            project: 'studio',
            repo: 'Ledger',
            plan: plans[0]!.name,
            kind: 'done',
            text: 'Keep accented text in results',
            actor: 'Minh',
          },
        ],
    now,
    error: mode === 'error' ? 'The sample folder could not be read.' : '',
    stale: { 'studio/Services/Fix sync': true },
    setupRequired: settings.setupRequired,
    projects: settings.projects.map((p) => ({
      ...p,
      status: p.enabled ? 'ok' : 'disabled',
      repos: p.repos.length,
      plans: 3,
    })),
    warnings: empty
      ? []
      : ['One older plan has a warning. Its readable steps are still shown.'],
    crash: null,
  };
  const target = (
    id: string,
    label: string,
    state: TargetStatus['state'],
  ): TargetStatus => ({
    id,
    label,
    state,
    enabled: true,
    source: 'custom',
    skillDir: `C:\\Sample\\AI tools\\${id}\\skills`,
    skillFile: `C:\\Sample\\AI tools\\${id}\\skills\\task-plan\\SKILL.md`,
    installedVersion: state === 'not-installed' ? 0 : 1,
    kept: false,
    instructions: {
      path: `C:\\Sample\\AI tools\\${id}\\AGENTS.md`,
      state: 'off',
      line: '',
    },
  });
  return {
    snapshot,
    settings,
    skills: {
      skillVersion: 2,
      targets: [
        target('claude', 'Claude Code', 'installed'),
        target('codex', 'Codex', 'modified'),
        target('gemini', 'Gemini', 'update-available'),
      ],
      suggestions: [
        {
          client: 'orca',
          label: 'Orca',
          skillDir: 'C:\\Sample\\Orca\\skills',
          instructionFile: 'C:\\Sample\\Orca\\AGENTS.md',
        },
      ],
      migration: {
        version: 1,
        at: now,
        done: false,
        backup: 'C:\\Sample\\AgentOps\\backups\\migration',
        nextRetryAt: '2026-11-11T09:30:00Z',
        kept: ['Your edited instruction file was kept.'],
        checklist: [
          {
            file: 'C:\\Sample\\AI tools\\notes.md',
            line: 7,
            text: 'Review your earlier instructions here.',
          },
        ],
        errors: ['An instruction file is currently locked.'],
      },
      readOnly: '',
    },
    update: {
      current: 'v0.5.0',
      commit: '',
      processId: 1,
      latest: 'v0.5.1',
      notes:
        'Small improvements. Your plans and settings are kept.\n<release notes are plain text>',
      available: true,
      skipped: false,
      phase:
        mode === 'update'
          ? 'downloading'
          : mode === 'error'
            ? 'error'
            : 'available',
      error: mode === 'error' ? 'The sample update could not be verified.' : '',
      message: '',
      checkedAt: now,
    },
  };
}

export function createFixtureBridge(
  mode: FixtureMode = 'demo',
  initial: Partial<
    Pick<Settings, 'theme' | 'textSize' | 'shortcuts' | 'viewLayouts'>
  > = {},
): AgentOpsBridge {
  const data = fixtureData(mode);
  Object.assign(data.settings, initial);
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const picks = new Map<string, (value: unknown) => void>();
  let nextId = 0;
  let updateBusy = false;
  /** Mark as Done undo tokens: token -> plan key, previous status and revision. */
  const undos = new Map<
    string,
    { key: string; status: string; tone: Plan['tone']; revision: string }
  >();
  const logs = sampleMistakes();
  const backup = sampleBackup(mode);
  let backupRuns = 0;
  const card = sampleScorecard();
  const suggestions = sampleSuggestions(mode);
  const emit = <C extends keyof EventMap>(channel: C, value: EventMap[C]) => {
    listeners
      .get(channel)
      ?.forEach((listener) => listener(structuredClone(value)));
  };
  const publish = () => {
    data.snapshot.generation++;
    data.snapshot.setupRequired = data.settings.setupRequired;
    emit('state:changed', { generation: data.snapshot.generation });
    emit('settings:changed', data.settings);
  };
  const fail = (code: AppError['code'], message: string): never => {
    throw { code, message, retryable: true };
  };
  const skill = (id: string) =>
    data.skills.targets.find((t) => t.id === id) ??
    fail('NOT_FOUND', 'This Skills folder is no longer in the list.');
  function progressUpdate() {
    if (updateBusy) return;
    updateBusy = true;
    const phases: UpdateState['phase'][] = [
      'verifying',
      'installing',
      'restarting',
      'updated',
    ];
    phases.forEach((phase, i) =>
      setTimeout(
        () => {
          data.update.phase = phase;
          if (phase === 'updated') {
            data.update.current = data.update.latest;
            data.update.available = false;
            updateBusy = false;
          }
          emit('updates:changed', data.update);
        },
        (i + 1) * 800,
      ),
    );
  }
  const subscribe: Subscriber = (channel, listener) => {
    const set = listeners.get(channel) ?? new Set();
    listeners.set(channel, set);
    const callback = listener as (value: unknown) => void;
    set.add(callback);
    if (mode === 'update' && channel === 'updates:changed') progressUpdate();
    return () => {
      set.delete(callback);
    };
  };
  const invoke: Invoker = async <C extends keyof RequestMap>(
    channel: C,
    request: RequestMap[C],
  ): Promise<Result<ResponseMap[C]>> => {
    const input = request as Record<string, unknown>;
    try {
      let value: unknown;
      switch (channel) {
        case 'app:get-info':
          value = {
            version: data.settings.version,
            dataDir: data.settings.dataDir,
            platform: 'win32',
          };
          break;
        case 'state:get':
          if (mode === 'loading') return new Promise(() => undefined);
          value = data.snapshot;
          break;
        case 'state:refresh':
          if (mode === 'error')
            fail('REFRESH_FAILED', 'The sample folder could not be read.');
          if (data.snapshot.state.plans[1]) {
            data.snapshot.state.plans[1] = {
              ...data.snapshot.state.plans[1],
              next: 'Fresh source summary',
              revision: (data.snapshot.generation % 2 ? 'b' : 'c').repeat(64),
            };
          }
          data.snapshot.state.generatedAt = new Date().toISOString();
          publish();
          value = { refreshedAt: data.snapshot.state.generatedAt };
          break;
        case 'settings:get':
          value = data.settings;
          break;
        case 'settings:set': {
          const patch = request as SettingsPatch;
          if (/[\\/]projects[\\/]?$/i.test(patch.tasksDir ?? ''))
            fail(
              'CONTAINS_WORKSPACE',
              'This folder contains the workspace “Studio”, so its files would be read as plans. Use a new folder inside it instead.',
            );
          if (
            patch.tasksDir?.toLowerCase().includes('inside') &&
            !patch.allowInsideWorkspace
          )
            fail(
              'INSIDE_WORKSPACE',
              'This folder is inside a workspace. Plans there could be shared with your work.',
            );
          if (
            patch.tasksDir !== undefined &&
            !/^[a-z]:[\\/].+/i.test(patch.tasksDir)
          )
            fail('INVALID_REQUEST', 'Enter a full Tasks folder path.');
          const {
            allowInsideWorkspace: _allow,
            moveExisting: _move,
            viewLayout,
            readOnlyTaskSources,
            ...prefs
          } = patch;
          void _allow;
          void _move;
          if (viewLayout)
            data.settings.viewLayouts = {
              ...data.settings.viewLayouts,
              [viewLayout.view]: viewLayout.layout,
            };
          if (patch.tasksDir && patch.tasksDir !== data.settings.tasksDir) {
            data.settings.previousTasksDir = data.settings.tasksDir;
            data.settings.previousPlanCount = 2;
          }
          if (readOnlyTaskSources)
            data.settings.readOnlyTaskSources = readOnlyTaskSources.map(
              (source) => ({ ...source, status: 'missing' as const }),
            );
          const { readiness, ...rest } = prefs;
          Object.assign(data.settings, rest);
          if (readiness)
            data.settings.readiness = {
              ...data.settings.readiness,
              ...readiness,
            };
          data.settings.setupRequired = !data.settings.setupComplete;
          publish();
          value = data.settings;
          break;
        }
        case 'workspaces:add': {
          const path = String(input.path).trim();
          if (!/^[a-z]:[\\/].+/i.test(path))
            fail('INVALID_REQUEST', 'Enter a full workspace folder path.');
          if (
            data.settings.projects.some(
              (p) => p.path.toLowerCase() === path.toLowerCase(),
            )
          )
            fail('CONFLICT', 'This workspace is already added.');
          const project = {
            id: `sample-${++nextId}`,
            name: path.split(/[\\/]/).pop() || 'Workspace',
            path,
            kind: 'folder' as const,
            enabled: true,
            addedAt: now,
            exists: true,
            repos: [],
          };
          data.settings.projects.push(project);
          publish();
          value = {
            project,
            kind: project.kind,
            name: project.name,
            repos: [],
            settings: data.settings,
          };
          break;
        }
        case 'workspaces:edit':
          Object.assign(
            data.settings.projects.find((p) => p.id === input.id) ??
              fail('NOT_FOUND', 'Workspace not found.'),
            input,
          );
          publish();
          value = data.settings;
          break;
        case 'workspaces:remove':
          data.settings.projects = data.settings.projects.filter(
            (p) => p.id !== input.id,
          );
          publish();
          value = data.settings;
          break;
        case 'plans:recycle': {
          const plan =
            data.snapshot.state.plans.find(
              (p) => `${p.project}/${p.repo}/${p.name}` === input.key,
            ) ?? fail('NOT_FOUND', 'The plan is no longer available.');
          if (input.revision !== plan.revision)
            fail(
              'REVISION_CHANGED',
              'This plan changed. Refresh it before moving it to the Recycle Bin.',
            );
          if (input.confirm !== true)
            fail(
              'INVALID_REQUEST',
              'Confirm moving this plan to the Recycle Bin.',
            );
          data.snapshot.state.plans = data.snapshot.state.plans.filter(
            (p) => p !== plan,
          );
          publish();
          value = { recycled: true };
          break;
        }
        case 'plans:mark-done':
        case 'plans:set-status': {
          const status =
            channel === 'plans:set-status' ? String(input.status) : 'Done';
          if (!PLAN_STATES.includes(status as (typeof PLAN_STATES)[number]))
            fail('INVALID_REQUEST', 'Choose a supported Plan state.');
          const key = String(input.key);
          const plan =
            data.snapshot.state.plans.find(
              (p) => `${p.project}/${p.repo}/${p.name}` === key,
            ) ?? fail('NOT_FOUND', 'The plan is no longer available.');
          if (input.revision !== plan.revision)
            fail(
              'REVISION_CHANGED',
              'This plan changed. Look again before marking it Done.',
            );
          // The sample keeps one plan whose file is locked, to show a refusal.
          if (plan.name === 'Fix sync')
            fail(
              'CONFLICT',
              'This plan could not be changed. The file may be locked or unavailable.',
            );
          if (
            plan.status.split(' - ')[0]!.trim().toLowerCase() ===
            status.toLowerCase()
          ) {
            value = {
              plan: { key, status: plan.status, revision: plan.revision },
              changed: false,
              undo: null,
            };
            break;
          }
          const token = (++nextId).toString(16).padStart(32, '0');
          undos.set(token, {
            key,
            status: plan.status,
            tone: plan.tone,
            revision: plan.revision,
          });
          plan.status = status;
          plan.tone =
            status === 'Done'
              ? 'ok'
              : status === 'Blocked'
                ? 'bad'
                : status.startsWith('Waiting')
                  ? 'pending'
                  : 'doing';
          plan.revision = token.padStart(64, 'd');
          data.snapshot.activity.unshift({
            ts: new Date().toISOString(),
            project: plan.project,
            repo: plan.repo,
            plan: plan.name,
            kind: 'status',
            text:
              status === 'Done'
                ? 'Marked Done in Agent Ops'
                : 'Plan state changed in Agent Ops',
            extra: `${undos.get(token)!.status.split(' - ')[0]} → ${status}`,
            actor: 'Agent Ops',
          });
          publish();
          value = {
            plan: { key, status: plan.status, revision: plan.revision },
            changed: true,
            undo: {
              token,
              expiresAt: new Date(Date.now() + 120_000).toISOString(),
            },
          };
          break;
        }
        case 'plans:undo-mark-done': {
          const entry = undos.get(String(input.token));
          if (!entry || entry.key !== input.key)
            fail(
              'CONFLICT',
              'Undo is no longer available. It works for 2 minutes after marking a plan Done.',
            );
          const plan =
            data.snapshot.state.plans.find(
              (p) => `${p.project}/${p.repo}/${p.name}` === entry!.key,
            ) ?? fail('NOT_FOUND', 'The plan is no longer available.');
          undos.delete(String(input.token));
          plan.status = entry!.status;
          plan.tone = entry!.tone;
          plan.revision = entry!.revision;
          publish();
          value = {
            plan: {
              key: entry!.key,
              status: plan.status,
              revision: plan.revision,
            },
          };
          break;
        }
        case 'tasks:move-legacy':
        case 'tasks:move-all': {
          const results: PlanMove[] = [
            {
              key: 'personal/Ledger/Kế hoạch cũ',
              from: 'C:\\Sample\\Workspace\\old.md',
              to: data.settings.tasksDir + '\\Ledger\\old.md',
              ok: true,
            },
            {
              key: 'personal/Ledger/locked',
              from: 'C:\\Sample\\PreviousTasks\\locked.md',
              to: '',
              ok: false,
              error: 'The file is locked. It was left in place.',
            },
          ];
          data.settings.legacyPlanCount = 0;
          if (channel === 'tasks:move-all') data.settings.previousPlanCount = 1;
          publish();
          value = {
            results,
            moved: 1,
            failed: 1,
            backup: 'C:\\Sample\\AgentOps\\backups\\move',
            settings: data.settings,
          };
          break;
        }
        case 'skills:list':
          value = data.skills;
          break;
        case 'skills:add': {
          const info = request as TargetInput & { skillDir: string };
          if (!info.skillDir.trim())
            fail('INVALID_REQUEST', 'Enter a full Skills folder path.');
          const id = `tool-${++nextId}`;
          data.skills.targets.push({
            id,
            label: info.label || 'AI tool',
            skillDir: info.skillDir,
            skillFile: info.skillDir + '\\task-plan\\SKILL.md',
            enabled: true,
            source: 'custom',
            state: 'not-installed',
            installedVersion: 0,
            kept: false,
            instructions: {
              path: info.instructionFile || '',
              state: info.instructionFile ? 'off' : 'none',
              line: '',
            },
          });
          data.skills.added = id;
          value = data.skills;
          break;
        }
        case 'skills:edit': {
          const target = skill(String(input.id));
          if (typeof input.instructionFile === 'string')
            target.instructions.path = input.instructionFile;
          for (const key of ['label', 'skillDir', 'enabled'] as const)
            if (input[key] !== undefined)
              Object.assign(target, { [key]: input[key] });
          value = data.skills;
          break;
        }
        case 'skills:remove-target':
          data.skills.targets = data.skills.targets.filter(
            (t) => t.id !== input.id,
          );
          value = data.skills;
          break;
        case 'skills:diff':
          value = {
            path: skill(String(input.id)).skillFile,
            identical: false,
            lines: [
              { op: '-', text: '<owner-written instruction>' },
              { op: '+', text: 'Read the shared task-plan format.' },
            ],
          };
          break;
        case 'skills:keep':
          skill(String(input.id)).kept = true;
          value = data.skills;
          break;
        case 'skills:instructions-on':
        case 'skills:instructions-off':
          skill(String(input.id)).instructions.state = channel.endsWith('-on')
            ? 'on'
            : 'off';
          value = data.skills;
          break;
        case 'skills:remove-skill':
          skill(String(input.id)).state = 'not-installed';
          value = data.skills;
          break;
        case 'skills:install':
        case 'skills:update':
        case 'skills:replace':
          skill(String(input.id)).state = 'installed';
          skill(String(input.id)).installedVersion = 2;
          value = data.skills;
          break;
        case 'shell:pick':
          value = await new Promise((resolve) => {
            picks.set(String(input.requestId), resolve);
            setTimeout(() => {
              if (!picks.has(String(input.requestId))) return;
              picks.delete(String(input.requestId));
              resolve({
                path:
                  input.purpose === 'instruction-file'
                    ? 'C:\\Sample\\AI tools\\INSTRUCTIONS.md'
                    : `C:\\Sample\\Chosen-${String(input.purpose)}`,
              });
            }, 300);
          });
          break;
        case 'shell:cancel-pick': {
          const pick = picks.get(String(input.requestId));
          pick?.({ cancelled: true });
          picks.delete(String(input.requestId));
          value = { cancelled: !!pick };
          break;
        }
        case 'shell:open-folder':
        case 'shell:open-external':
          value = { opened: true };
          break;
        case 'diagnostics:get':
          value = {
            text:
              'Agent Ops v0.5.0\nPlans: ' + data.snapshot.state.plans.length,
          };
          break;
        case 'diagnostics:copy':
          value = { copied: true };
          break;
        case 'diagnostics:dismiss-crash':
          data.snapshot.crash = null;
          publish();
          value = { dismissed: true };
          break;
        case 'app:get-instance':
          value = { pid: 1, version: data.settings.version };
          break;
        case 'app:open':
          emit('app:activate', {
            plan: typeof input.plan === 'string' ? input.plan : null,
            route: input.plan ? 'plan' : 'overview',
          });
          value = { pid: 1 };
          break;
        case 'updates:get':
          value = data.update;
          break;
        case 'sessions:list':
          value = {
            readAt: new Date().toISOString(),
            sessions: [
              {
                id: 'sample-session',
                agent: 'Claude',
                cwd: 'C:/Work/sample',
                workspace: 'sample',
                startedAt: new Date(Date.now() - 3_600_000).toISOString(),
                lastAt: new Date(Date.now() - 60_000).toISOString(),
                state: 'waiting',
                waiting: 'Claude needs your permission to use Bash',
                lastPrompt: 'Add the sessions page',
                todos: [
                  { text: 'Write the reader', state: 'completed' },
                  { text: 'Build the page', state: 'in_progress' },
                  { text: 'Update the skill', state: 'pending' },
                ],
                notes: [
                  {
                    at: new Date(Date.now() - 1_800_000).toISOString(),
                    agent: 'Claude',
                    text: 'Done: reader. Next: page, then skill.',
                    auto: false,
                  },
                ],
                compactions: 1,
              },
            ],
          };
          break;
        case 'mistakes:list':
          value = logs;
          break;
        case 'mistakes:log': {
          const at = new Date().toISOString();
          const id = `m-0b0b0b0b-0000-4000-8000-${String(logs.mistakes.length + 1).padStart(12, '0')}`;
          const cause = input.cause as MistakeCause;
          logs.mistakes.unshift({
            id,
            at,
            bot: {
              id: '',
              name: typeof input.bot === 'string' ? input.bot : '',
            },
            agent: '',
            cause,
            loggedCause: cause,
            severity: input.severity as Severity,
            what: String(input.what),
            why: String(input.why ?? ''),
            rule: String(input.rule ?? ''),
            ruleRef: '',
            item: input.item ? `#${String(input.item).replace(/^#/, '')}` : '',
            afterDone: input.afterDone === true,
            foundBy: (input.foundBy as FoundBy | undefined) ?? 'owner',
            cwd: '',
            triaged: false,
            withdrawn: false,
            fixApproved: false,
            notes: [],
            recurring: [],
          });
          const group = logs.groups.find((g) => g.cause === cause);
          if (group) {
            group.thisWeek++;
            group.last30Days++;
          } else
            logs.groups.push({
              cause,
              thisWeek: 1,
              lastWeek: 0,
              last30Days: 1,
              recurring: false,
            });
          value = { id, duplicate: false };
          emit('mistakes:changed', { at });
          break;
        }
        case 'mistakes:triage':
        case 'mistakes:withdraw': {
          const m =
            logs.mistakes.find((x) => x.id === input.id) ??
            fail(
              'INVALID_REQUEST',
              `No mistake ${String(input.id)} in the log.`,
            );
          const at = new Date().toISOString();
          const kind = channel === 'mistakes:triage' ? 'triaged' : 'withdrawn';
          if (kind === 'triaged') {
            m.triaged = true;
            if (input.cause) m.cause = input.cause as MistakeCause;
            if (input.severity) m.severity = input.severity as Severity;
          } else m.withdrawn = true;
          m.notes.push({
            at,
            kind,
            text: typeof input.note === 'string' ? input.note : '',
          });
          value = { id: m.id };
          emit('mistakes:changed', { at });
          break;
        }
        case 'bots:list':
        case 'bots:refresh':
          value = sampleBots(mode === 'error');
          break;
        case 'backup:get':
          value = backup;
          break;
        case 'backup:run':
          if (!backup.available) fail('UNAVAILABLE', backup.reason);
          backup.running = true;
          emit('backup:changed', { running: true });
          setTimeout(() => {
            const at = new Date().toISOString();
            backup.running = false;
            backup.lastRun = {
              ...backup.lastRun!,
              trigger: 'manual',
              startedAt: at,
              finishedAt: at,
              copied: 0,
              unchanged: mode === 'error' ? 0 : 14,
              commit: '',
              committedFiles: 0,
              ...(mode === 'error'
                ? {
                    bots: 0,
                    skipped: [],
                    skippedTotal: 0,
                    removed: 0,
                    push: 'skipped' as const,
                    pushMessage: 'Nothing was pushed.',
                    error:
                      'The repository is in the middle of a rebase, so nothing was backed up. Finish or abort it; the backup tries again later.',
                  }
                : {
                    push: 'nothing' as const,
                    pushMessage:
                      'Nothing new: sample-owner/private-backup branch agent-ops-backup already holds everything.',
                  }),
            };
            if (mode === 'error' && ++backupRuns > 1) {
              const files = [
                'bots/sample-director/memory-copy/memory/notes.md',
                'logs/mistakes/2026-12.jsonl (2 lines)',
                'logs/scorecards/2026-W50.json',
                'rules/sample-rule.md',
              ];
              backup.lastRun.error = `The backup was stopped because it would remove 4 files or log lines that this PC does not have, and the newest backup was not made by this PC: ${files.join(', ')}. Nothing was removed or pushed.`;
              backup.lastRun.confirm = {
                id: 'a'.repeat(64),
                kind: 'remove',
                files,
                total: 4,
                lines: [
                  {
                    file: 'logs/mistakes/2026-12.jsonl',
                    lines: [
                      '{"v":1,"id":"m-sample-1","what":"Skipped a check"}',
                      '{"v":1,"id":"m-sample-2","what":"Wrong branch"}',
                    ],
                    total: 2,
                  },
                ],
              };
            }
            backup.problem = backup.lastRun.error;
            backup.nextRunAt = new Date(
              Date.now() + (mode === 'error' ? 25 * 60_000 : 86_400_000),
            ).toISOString();
            if (!backup.problem) backup.lastRun.lastReachedAt = at;
            emit('backup:changed', { running: false });
          }, 400);
          value = backup;
          break;
        case 'backup:confirm': {
          const asked = backup.lastRun?.confirm;
          if (asked?.id !== input.id)
            fail('CONFLICT', 'This changed. Look at the last run again.');
          const last = backup.lastRun!;
          // The second question is the other kind, so both can be looked at.
          if (asked!.kind === 'remove')
            backup.lastRun = {
              ...last,
              error:
                'Branch agent-ops-backup is gone from sample-owner/private-backup, but this PC backed up to it before. Nothing was pushed.',
              confirm: {
                id: 'b'.repeat(64),
                kind: 'restart',
                files: [],
                total: 0,
              },
            };
          else {
            const { confirm: _asked, ...rest } = last;
            void _asked;
            backup.lastRun = {
              ...rest,
              error: '',
              push: 'pushed',
              pushMessage:
                'Pushed to sample-owner/private-backup branch agent-ops-backup (private) as sample-owner.',
              lastReachedAt: new Date().toISOString(),
            };
          }
          backup.problem = backup.lastRun.error;
          emit('backup:changed', { running: false });
          value = backup;
          break;
        }
        case 'backup:set-target': {
          const repo = String(input.repo ?? '').trim();
          backup.target = {
            repo,
            branch: String(input.branch ?? '').trim(),
            defaultBranch: 'agent-ops-backup',
            signInAs: String(input.signInAs ?? '').trim(),
            account:
              String(input.signInAs ?? '').trim() || repo.split('/')[0] || '',
            suggested: '',
            editable: true,
          };
          value = backup;
          break;
        }
        case 'backup:sign-in':
          value = {
            account: 'sample-owner',
            restored: 'sample-other',
            message:
              "Signed in to gh as sample-owner. gh's active account is sample-other again, as before. Click Check to see that the backup can push.",
          };
          break;
        case 'backup:check':
          value = {
            checkedAt: new Date().toISOString(),
            repo: backup.target.repo,
            account: backup.target.account,
            signedIn: mode !== 'error',
            repoFound: mode === 'error' ? null : true,
            private: mode === 'error' ? null : true,
            push: mode === 'error' ? null : true,
            message:
              mode === 'error'
                ? `GitHub account ${backup.target.account} is not signed in to gh. Click Sign in and sign in as ${backup.target.account}.`
                : `Ready: ${backup.target.repo} is private and ${backup.target.account} may push to it.`,
          };
          break;
        case 'mcp:list':
        case 'mcp:check':
          value = sampleMcp(mode === 'error');
          break;
        case 'bots:get': {
          const detail = sampleBot(String(input.id), mode === 'error');
          if (!detail)
            fail('NOT_FOUND', 'This bot is not in Orca or in the bot folders.');
          value = detail;
          break;
        }
        case 'catalog:list':
        case 'catalog:refresh':
          value = sampleCatalog();
          break;
        case 'scorecard:get': {
          const week = typeof input.week === 'string' ? input.week : 'this';
          value =
            week === 'this' || week === card.week.id
              ? { ...card, thresholds: data.settings.readiness }
              : {
                  ...card,
                  thresholds: data.settings.readiness,
                  week: { ...card.previous, frozen: true, frozenAt: now },
                  previous: {
                    ...card.previous,
                    id: card.weeks[2] ?? card.previous.id,
                    frozen: true,
                    frozenAt: now,
                  },
                  rows: card.rows.map((r) => ({
                    ...r,
                    week: r.previous,
                    previous: r.previous,
                  })),
                };
          break;
        }
        case 'scorecard:approve-fix': {
          const ruleRef = String(input.ruleRef).trim();
          if (
            !/^(?:rules\/[A-Za-z0-9._-]+\.md|skill:[A-Za-z0-9._-]+)$/.test(
              ruleRef,
            )
          )
            fail(
              'INVALID_REQUEST',
              'Name the rule as rules/<file>.md or the skill as skill:<name>.',
            );
          const example = card.rows
            .flatMap((r) =>
              r.week.topCauses.flatMap((c) =>
                c.examples.map((e) => ({ e, r, c })),
              ),
            )
            .find((x) => x.e.id === input.mistake);
          if (!example)
            fail('INVALID_REQUEST', `No mistake ${String(input.mistake)}.`);
          const { e, r, c } = example!;
          if (card.fixes.some((f) => f.mistake === e.id))
            fail(
              'INVALID_REQUEST',
              'A fix for this mistake is already approved.',
            );
          e.fixApproved = true;
          const id = `m-0c0c0c0c-0000-4000-8000-${String(card.fixes.length + 1).padStart(12, '0')}`;
          const fix = {
            id,
            at: new Date().toISOString(),
            mistake: e.id,
            bot: r.bot,
            cause: c.cause,
            item: e.item,
            ruleRef,
            rule: String(input.rule),
            draft: `${card.draftsFolder}\\fix-sample-${card.fixes.length + 1}.md`,
            applied: false,
            appliedAt: '',
            appliedWhere: '',
            message: `Agent Ops: the owner approved a fix for mistake ${e.id}.\n\nRule (${ruleRef}):\n${String(input.rule)}`,
          };
          card.fixes.unshift(fix);
          value = fix;
          break;
        }
        case 'scorecard:copy-message':
          if (!card.fixes.some((f) => f.id === input.id))
            fail('NOT_FOUND', 'This approved fix is not in the log.');
          value = { copied: true };
          break;
        case 'suggestions:list':
          value = suggestions;
          break;
        case 'suggestions:dismiss': {
          const index = suggestions.suggestions.findIndex(
            (s) => s.key === input.key,
          );
          if (index < 0)
            fail(
              'INVALID_REQUEST',
              'This suggestion is no longer shown. Read the suggestions again.',
            );
          const [gone] = suggestions.suggestions.splice(index, 1);
          const at = new Date().toISOString();
          suggestions.dismissed.unshift({
            key: gone!.key,
            topic: gone!.topic,
            at,
            until: new Date(Date.parse(at) + 90 * 86_400_000).toISOString(),
          });
          value = suggestions;
          break;
        }
        case 'suggestions:restore': {
          const index = suggestions.dismissed.findIndex(
            (d) => d.key === input.key,
          );
          if (index >= 0) {
            const [back] = suggestions.dismissed.splice(index, 1);
            const again = sampleSuggestions(mode).suggestions.find(
              (s) => s.key === back!.key,
            );
            if (again) suggestions.suggestions.push(again);
          }
          value = suggestions;
          break;
        }
        case 'suggestions:make': {
          const s =
            suggestions.suggestions.find((x) => x.key === input.key) ??
            fail(
              'INVALID_REQUEST',
              'This suggestion is no longer shown. Read the suggestions again.',
            );
          const name = String(input.name);
          const path = `${suggestions.draftsDir}\\${name}\\SKILL.md`;
          const created = !s.draft || s.name !== name;
          if (created && s.name === name) s.draft = path;
          value = {
            name,
            path,
            created,
            message: `Agent Ops found repeated work with no skill for it: ${s.text}.\nIt wrote a skill draft at ${path}.\nPlease finish the draft (when to use it, the steps, how to check the result), save it as agent-skills/skills/${name}/SKILL.md, add a CHANGELOG line with the reason, commit it, and tell me when it is done.`,
          };
          break;
        }
        case 'catalog:get': {
          const item =
            sampleCatalog().items.find((i) => i.id === input.id) ??
            fail('NOT_FOUND', 'This rule or skill is no longer where it was.');
          value = {
            id: item.id,
            path: item.locations[0]!.path,
            text: `---\nname: ${item.name}\ndescription: ${item.description}\n---\n\n# ${item.name}\n\nSample content.\n`,
            truncated: false,
          };
          break;
        }
        case 'updates:check':
          if (mode === 'error')
            fail('UNAVAILABLE', 'The sample update check could not finish.');
          data.update.phase = 'available';
          data.update.available = true;
          data.update.skipped = false;
          value = data.update;
          emit('updates:changed', data.update);
          break;
        case 'updates:skip':
          data.update.skipped = true;
          value = data.update;
          emit('updates:changed', data.update);
          break;
        case 'updates:apply':
          data.update.phase = 'downloading';
          emit('updates:changed', data.update);
          progressUpdate();
          value = data.update;
          break;
      }
      return structuredClone({ ok: true, value }) as Result<ResponseMap[C]>;
    } catch (error) {
      return { ok: false, error: error as AppError };
    }
  };
  return createBridge(invoke, subscribe);
}

/** Synthetic suggestions: one from items with done-means and a proof, one from plans, one dismissed. */
export function sampleSuggestions(
  mode: FixtureMode = 'demo',
): SuggestionsResponse {
  const day = (n: number) =>
    new Date(Date.UTC(2026, 11, 16 - n, 9)).toISOString();
  const draftsDir =
    'C:\\Users\\sample\\AppData\\Local\\AgentOps\\drafts\\skills';
  const item = (
    ref: string,
    title: string,
    n: number,
    doneMeans = '',
    proofs: SuggestionsResponse['suggestions'][number]['sources'][number]['proofs'] = [],
  ) => ({
    kind: 'item' as const,
    ref,
    title,
    owner: 'Sample bot',
    at: day(n),
    doneMeans,
    proofs,
  });
  const plan = (ref: string, title: string, n: number) => ({
    kind: 'plan' as const,
    ref,
    title,
    owner: 'sample-workspace',
    at: day(n),
    doneMeans: '',
    proofs: [],
  });
  const sales = [
    item('#120', 'Send the weekly sales report', 1),
    item(
      '#115',
      'Weekly sales report for store A',
      8,
      'The report is in the shared folder and the team was told',
      [
        {
          kind: 'screenshot' as const,
          ref: 'C:\\proofs\\sales-report.png',
          note: 'the sent report',
        },
      ],
    ),
    item('#108', 'Weekly sales report for store B', 15),
    item('#101', 'Weekly sales report for store C', 22),
  ];
  const installer = [
    plan('release-1-6', 'Build the installer and smoke test it', 3),
    plan('release-1-5', 'Build installer and smoke test', 12),
    plan('hotfix-login', 'Build the installer, smoke test', 20),
  ];
  return {
    suggestions:
      mode === 'empty'
        ? []
        : [
            {
              key: 'weekly sales report',
              topic: 'weekly sales report',
              from: 'items',
              sources: sales,
              text: 'Make a skill for: weekly sales report (seen 4 times: #120, #115, #108, #101)',
              variants: [
                {
                  key: 'weekly sales report store',
                  topic: 'Weekly sales report for store',
                  refs: ['#115', '#108', '#101'],
                },
              ],
              name: 'weekly-sales-report',
              draft: '',
            },
            {
              key: 'build installer smoke test',
              topic: 'build installer smoke test',
              from: 'plans',
              sources: installer,
              text: 'Make a skill for: build installer smoke test (seen in 3 plans: release-1-6, release-1-5, hotfix-login)',
              variants: [],
              name: 'build-installer-smoke-test',
              draft: `${draftsDir}\\build-installer-smoke-test\\SKILL.md`,
            },
          ],
    dismissed:
      mode === 'empty'
        ? []
        : [
            {
              key: 'agent ops',
              topic: 'agent ops',
              at: day(5),
              until: new Date(
                Date.parse(day(5)) + 90 * 86_400_000,
              ).toISOString(),
            },
          ],
    looked: {
      items: mode === 'empty' ? 0 : 23,
      plans: 6,
      skills: 12,
      days: 30,
    },
    draftsDir,
    orcaCheckedAt: day(0),
    problems:
      mode === 'error'
        ? [
            'The Rules & skills catalog could not be read, so existing skills do not hide suggestions.',
          ]
        : [],
    generatedAt: day(0),
  };
}

/** A synthetic last backup with each kind of skipped file; no real paths or bots. */
export function sampleBackup(mode: FixtureMode = 'demo'): BackupStatus {
  const failed = mode === 'error';
  if (mode === 'empty')
    return {
      available: false,
      reason:
        'Set the Agent data folder (the agent-skills folder of your private repo) in Settings > General first.',
      folder: '',
      botsFolder: 'C:\\Users\\sample\\.orca\\bots',
      daily: true,
      running: false,
      nextRunAt: '',
      problem: '',
      uncommitted: null,
      lastRun: null,
      target: {
        repo: '',
        branch: '',
        defaultBranch: 'agent-ops-backup',
        signInAs: '',
        account: '',
        suggested: '',
        editable: false,
      },
    };
  const at = new Date(Date.now() - 3 * 3_600_000);
  const iso = (ms: number) => new Date(at.getTime() + ms).toISOString();
  const notPrivate =
    'GitHub says sample-owner/private-backup is not private. Only a private repository is pushed, so nothing was pushed.';
  return {
    available: true,
    reason: '',
    folder: 'C:\\Sample\\private-repo\\agent-skills',
    botsFolder: 'C:\\Users\\sample\\.orca\\bots',
    daily: true,
    running: false,
    nextRunAt: failed
      ? new Date(Date.now() + 25 * 60_000).toISOString()
      : iso(86_400_000),
    problem: failed ? notPrivate : '',
    uncommitted: failed
      ? null
      : {
          files: 3,
          since: iso(-9 * 86_400_000),
          overdue: true,
          commands: [
            "git --literal-pathspecs -C 'C:\\Sample\\private-repo\\agent-skills' add -- 'rules/new-rule.md'",
            "git --literal-pathspecs -C 'C:\\Sample\\private-repo\\agent-skills' commit -m 'Update agent-skills' -- 'logs/mistakes/2026-12.jsonl' 'rules/new-rule.md' 'rules/sample-rule.md'",
          ],
          leftOut: [
            { path: 'rules/api-notes.md', reason: 'possible secret' },
            { path: 'settings.json', reason: 'excluded name' },
          ],
          leftOutTotal: 2,
        },
    lastRun: {
      trigger: 'daily',
      startedAt: iso(0),
      finishedAt: iso(6_000),
      bots: 3,
      copied: 4,
      unchanged: 10,
      removed: 1,
      skipped: [
        {
          path: 'bots/sample-developer/memory/api-notes.md',
          reason: 'possible secret',
          keptCopy: true,
        },
        {
          path: 'bots/sample-developer/memory/.env.md',
          reason: 'excluded name',
        },
        {
          path: 'bots/sample-director/memory/old-export.md',
          reason: 'over 1 MiB',
        },
        { path: 'bots/sample-tester/memory/shared', reason: 'link' },
        { path: 'settings.json', reason: 'excluded name' },
      ],
      skippedTotal: 5,
      commit: failed ? '' : '3f9c2a71d0b84e6a9c55e1f0a7b2c4d8e6f10293',
      committedFiles: failed ? 0 : 6,
      push: failed ? 'refused' : 'pushed',
      pushMessage: failed
        ? notPrivate
        : 'Pushed to sample-owner/private-backup branch agent-ops-backup (private) as sample-owner.',
      error: '',
      lastReachedAt: failed ? iso(-2 * 86_400_000) : iso(6_000),
    },
    target: {
      repo: 'sample-owner/private-backup',
      branch: '',
      defaultBranch: 'agent-ops-backup',
      signInAs: '',
      account: 'sample-owner',
      suggested: '',
      editable: true,
    },
  };
}

const SAMPLE_BOT_IDS = [
  '0a0a0a0a-0000-4000-8000-000000000001',
  '0a0a0a0a-0000-4000-8000-000000000002',
  '0a0a0a0a-0000-4000-8000-000000000003',
];
/** A bot the last sample Orca read could not get. */
const SAMPLE_UNREAD = {
  checkedAt: '2026-12-15T09:00:00.000Z',
  error: 'Orca refused the request: The sample bot is locked',
};
const SAMPLE_ORPHAN_ID = '0a0a0a0a-0000-4000-8000-0000000000ff';

/** Synthetic bots for the sample and test modes; no real bot data. */
export function sampleBots(stale = false): BotsResponse {
  const day = (n: number) => new Date(Date.now() - n * 86_400_000);
  const iso = (n: number) => day(n).toISOString();
  const date = (n: number) => iso(n).slice(0, 10);
  return {
    bots: [
      {
        id: SAMPLE_BOT_IDS[0]!,
        server: '',
        unread: null,
        name: 'Sample Director',
        agent: 'claude',
        paused: false,
        folder: 'sample-director',
        openItems: { needs_you: 1, in_progress: 1, waiting: 1 },
        newestJournal: {
          date: date(0),
          item: 12,
          status: 'done',
          title: 'Weekly summary for the owner',
        },
        liveSessions: 1,
        lastActivityAt: iso(0.01),
      },
      {
        id: SAMPLE_BOT_IDS[1]!,
        server: '',
        unread: SAMPLE_UNREAD,
        name: 'Sample Developer',
        agent: 'codex',
        paused: false,
        folder: 'sample-developer',
        openItems: { planned: 2 },
        newestJournal: {
          date: date(1),
          item: 9,
          status: 'done',
          title: 'Fix the sample build',
        },
        liveSessions: 0,
        lastActivityAt: iso(1),
      },
      {
        id: SAMPLE_BOT_IDS[2]!,
        server: 'sample-laptop',
        unread: null,
        name: 'Sample Coach',
        agent: 'antigravity',
        paused: true,
        folder: 'sample-coach',
        openItems: {},
        newestJournal: null,
        liveSessions: 0,
        lastActivityAt: '',
      },
    ],
    orphans: [
      { folder: 'old-sample', name: 'Old Sample', id: SAMPLE_ORPHAN_ID },
    ],
    orca: stale
      ? {
          reachable: false,
          checkedAt: iso(0.02),
          error: 'Orca is not reachable. Is Orca running?',
        }
      : { reachable: true, checkedAt: iso(0.001), error: '' },
  };
}

export function sampleBot(id: string, stale = false): BotDetail | null {
  const list = sampleBots(stale);
  const bot = list.bots.find((b) => b.id === id);
  const orphan = list.orphans.find((o) => o.id === id);
  if (!bot && !orphan) return null;
  const iso = (n: number) =>
    new Date(Date.now() - n * 86_400_000).toISOString();
  const summary = bot ?? {
    id,
    name: orphan!.name,
    agent: 'claude',
    paused: false,
    server: '',
    unread: null,
    folder: orphan!.folder,
    openItems: {},
    newestJournal: null,
    liveSessions: 0,
    lastActivityAt: '',
  };
  const main = bot?.id === SAMPLE_BOT_IDS[0];
  return {
    bot: summary,
    role: {
      path: 'SOUL.md',
      text: `# ${summary.name}\n\nA sample role: answers the owner's questions and hands work to other bots.\n`,
      truncated: false,
    },
    memory: [
      {
        path: 'MEMORY.md',
        text: '# Memory\n\n- The owner prefers short reports.\n- Plans live in the Tasks folder.\n',
        truncated: false,
      },
      {
        path: 'memory/sample-topic.md',
        text: 'Notes about a sample topic.\n',
        truncated: false,
      },
    ],
    journal: summary.newestJournal
      ? [
          summary.newestJournal,
          {
            date: iso(2).slice(0, 10),
            item: 7,
            status: 'canceled',
            title: 'Old sample request',
          },
        ]
      : [],
    skills: [{ name: 'sample-skill', description: 'A sample bot skill.' }],
    items: main
      ? [
          {
            uid: '0b0b0b0b-0000-4000-8000-000000000001',
            number: 14,
            title: 'Choose the sample release date',
            status: 'needs_you',
            doneMeans: 'The owner picked a date and the plan shows it.',
            question: 'Release on Monday or Thursday?',
            waitingOn: '',
            since: iso(0.2),
            updatedAt: iso(0.2),
            links: [],
          },
          {
            uid: '0b0b0b0b-0000-4000-8000-000000000002',
            number: 13,
            title: 'Build the sample report',
            status: 'in_progress',
            doneMeans: 'The report is built and reviewed.',
            question: '',
            waitingOn: '',
            since: iso(0.5),
            updatedAt: iso(0.1),
            links: [
              {
                kind: 'dispatch',
                ref: 'ctx_sample1',
                title: 'Draft the sample report',
                state: 'running',
                agent: 'claude',
              },
              {
                kind: 'dispatch',
                ref: 'ctx_sample2',
                title: 'Check the sample numbers',
                state: 'failed',
                agent: 'codex',
              },
            ],
          },
          {
            uid: '0b0b0b0b-0000-4000-8000-000000000003',
            number: 11,
            title: 'Sample vendor reply',
            status: 'waiting',
            doneMeans: 'The vendor confirmed the order.',
            question: '',
            waitingOn: 'A reply from the sample vendor',
            since: iso(4),
            updatedAt: iso(4),
            links: [],
          },
        ]
      : [],
    orca: list.orca,
  };
}

/** Synthetic mistakes and proofs for the sample and test modes; no real bot data. */
export function sampleMistakes(): MistakesResponse {
  const ago = (hours: number) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();
  const bot = (n: 1 | 2 | 3) => ({
    id: SAMPLE_BOT_IDS[n - 1]!,
    name: ['Sample Planner', 'Sample Builder', 'Sample Reviewer'][n - 1]!,
  });
  const base = {
    agent: 'Claude',
    ruleRef: '',
    cwd: 'C:/Work/sample',
    triaged: false,
    withdrawn: false,
    fixApproved: false,
    notes: [],
  } satisfies Partial<MistakeView>;
  const mistakes: MistakeView[] = [
    {
      ...base,
      id: 'm-0b0b0b0b-0000-4000-8000-000000000001',
      at: ago(3),
      bot: bot(2),
      cause: 'skipped-verification',
      loggedCause: 'skipped-verification',
      severity: 'high',
      what: 'Reported the export as done, but the sample file had no rows.',
      why: 'Checked only that the command exited without an error.',
      rule: 'Open the output and check it has the expected rows before saying done.',
      item: '#21',
      afterDone: true,
      foundBy: 'owner',
      recurring: ['cause-30d', 'bot-cause-14d'],
    },
    {
      ...base,
      id: 'm-0b0b0b0b-0000-4000-8000-000000000002',
      at: ago(30),
      bot: bot(2),
      cause: 'skipped-verification',
      loggedCause: 'skipped-verification',
      severity: 'medium',
      what: 'Closed the page change without a screenshot of the narrow layout.',
      why: 'Assumed the layout was unchanged on small windows.',
      rule: 'Attach a screenshot of every changed screen size.',
      item: '#19',
      afterDone: false,
      foundBy: 'other-bot',
      recurring: ['cause-30d', 'bot-cause-14d'],
    },
    {
      ...base,
      id: 'm-0b0b0b0b-0000-4000-8000-000000000003',
      at: ago(200),
      bot: bot(1),
      cause: 'skipped-verification',
      loggedCause: 'skipped-verification',
      severity: 'low',
      what: 'Said the plan file was updated before saving it.',
      why: 'Wrote the report first.',
      rule: 'Report only after the file is saved.',
      ruleRef: 'rules/verify-before-done.md',
      item: '#15',
      afterDone: false,
      foundBy: 'self',
      recurring: ['cause-30d', 'rule-exists'],
    },
    {
      ...base,
      id: 'm-0b0b0b0b-0000-4000-8000-000000000004',
      at: ago(50),
      bot: bot(1),
      cause: 'misread-request',
      loggedCause: 'wrong-assumption',
      severity: 'medium',
      what: 'Built a weekly summary when a daily one was asked for.',
      why: 'Read "every report" as the existing weekly report.',
      rule: 'Repeat the request back in one line before starting.',
      item: '#18',
      afterDone: false,
      foundBy: 'owner',
      triaged: true,
      notes: [
        {
          at: ago(40),
          kind: 'triaged',
          text: 'It was a misread, not an assumption.',
        },
      ],
      recurring: [],
    },
    {
      ...base,
      id: 'm-0b0b0b0b-0000-4000-8000-000000000005',
      at: ago(80),
      bot: bot(3),
      agent: 'Codex',
      cause: 'environment',
      loggedCause: 'environment',
      severity: 'low',
      what: 'The sample service timed out during the review run.',
      why: 'The test server was restarting.',
      rule: 'Retry once before reporting a failed review.',
      item: '',
      afterDone: false,
      foundBy: 'test',
      recurring: [],
    },
  ];
  return {
    folder: 'C:/Work/agent-skills',
    agentDataFolder: true,
    mistakes,
    groups: [
      {
        cause: 'skipped-verification',
        thisWeek: 2,
        lastWeek: 1,
        last30Days: 3,
        recurring: true,
      },
      {
        cause: 'misread-request',
        thisWeek: 1,
        lastWeek: 0,
        last30Days: 1,
        recurring: false,
      },
      {
        cause: 'environment',
        thisWeek: 1,
        lastWeek: 0,
        last30Days: 1,
        recurring: false,
      },
    ],
    proofs: [
      {
        id: 'p-0c0c0c0c-0000-4000-8000-000000000001',
        at: ago(2),
        kind: 'test',
        item: '#21',
        ref: 'C:/Work/sample/test-output.txt',
        note: 'Export test with 3 sample rows passes',
        bot: bot(2),
      },
      {
        id: 'p-0c0c0c0c-0000-4000-8000-000000000002',
        at: ago(20),
        kind: 'live-url',
        item: '#20',
        ref: 'https://example.test/sample-page',
        note: 'The page shows the new header',
        bot: bot(1),
      },
    ],
    generatedAt: new Date().toISOString(),
    problems: [],
  };
}

function sampleItem(
  partial: Partial<CatalogItem> & Pick<CatalogItem, 'id' | 'name' | 'kind'>,
): CatalogItem {
  const folder = partial.kind === 'rule' ? 'rules' : 'skills';
  const path =
    partial.kind === 'rule'
      ? `C:/Work/agent-skills/rules/${partial.name}.md`
      : `C:/Work/agent-skills/skills/${partial.name}/SKILL.md`;
  return {
    copies: 1,
    description: '',
    version: '',
    hash: partial.id.slice(0, 12),
    realPath: path,
    locations: [
      { source: 'claude-' + folder, label: `~/.claude/${folder}`, path },
    ] as CatalogItem['locations'],
    usedBy: ['Claude Code', 'Orca profile 0a0a0a0a'],
    lastChanged: '2026-11-09T15:00:00.000Z',
    lastReason: '',
    inRepo: true,
    ...partial,
    flags: {
      duplicate: null,
      outdated: null,
      changedOutsideGit: false,
      notInRepo: false,
      notLinked: false,
      ...partial.flags,
    },
  };
}

/** A synthetic catalog with one item for each flag the table shows. */
export function sampleCatalog(): CatalogResponse {
  return {
    readAt: now,
    agentSkills: {
      dir: 'C:/Work/agent-skills',
      found: true,
      git: true,
      error: '',
    },
    capped: false,
    items: [
      sampleItem({
        id: 'a000000000000001',
        name: 'plain-language',
        kind: 'rule',
        description: 'Write reports in plain English.',
        lastReason: '2026-11-09: Reports were hard to read',
      }),
      sampleItem({
        id: 'a000000000000002',
        name: 'review-before-merge',
        kind: 'rule',
        flags: { changedOutsideGit: true } as CatalogItem['flags'],
      }),
      sampleItem({
        id: 'a000000000000003',
        name: 'task-plan',
        kind: 'skill',
        version: '5',
        description: 'Keep plan files up to date.',
        realPath: 'C:/Users/sample/.claude/skills/task-plan/SKILL.md',
        locations: [
          {
            source: 'claude-skills',
            label: '~/.claude/skills',
            path: 'C:/Users/sample/.claude/skills/task-plan/SKILL.md',
          },
        ],
        inRepo: false,
        flags: {
          outdated: 'v5; newest is v6',
          notInRepo: true,
        } as CatalogItem['flags'],
      }),
      sampleItem({
        id: 'a000000000000004',
        name: 'release-notes',
        kind: 'skill',
        description: 'Draft release notes from merged work.',
        usedBy: ['Bot Sample Helper'],
        locations: [
          {
            source: 'bot-skills',
            label: 'Bot Sample Helper skills',
            path: 'C:/Users/sample/.orca/bots/helper/skills/release-notes/SKILL.md',
          },
        ],
        flags: { duplicate: 'differs' } as CatalogItem['flags'],
      }),
      sampleItem({
        id: 'a000000000000005',
        name: 'release-notes',
        kind: 'skill',
        description: 'Draft release notes from merged work.',
        flags: { duplicate: 'differs' } as CatalogItem['flags'],
      }),
      sampleItem({
        id: 'a000000000000006',
        name: 'weekly-summary',
        kind: 'skill',
        usedBy: [],
        locations: [
          {
            source: 'repo-skills',
            label: 'agent-skills/skills',
            path: 'C:/Work/agent-skills/skills/weekly-summary/SKILL.md',
          },
        ],
        flags: { notLinked: true } as CatalogItem['flags'],
      }),
      sampleItem({
        id: 'a000000000000007',
        name: 'sample-synced',
        kind: 'skill',
        description: 'Managed by the Claude app.',
        inRepo: false,
        usedBy: ['Claude Code'],
        locations: [
          {
            source: 'synced',
            label: '~/.claude/skills/synced',
            path: 'C:/Users/sample/.claude/skills/synced/x/sample-synced/SKILL.md',
          },
        ],
      }),
    ],
  };
}

/** Synthetic MCP data for the sample and test modes; no real names or settings. */
export function sampleMcp(stale = false): McpResponse {
  const checkedAt = new Date(Date.now() - 3_600_000).toISOString();
  const bots = sampleBots(stale);
  const names = bots.bots.map((b) => b.name);
  const server = (
    s: Partial<McpServer> &
      Pick<McpServer, 'name' | 'scope' | 'where' | 'file'>,
  ): McpServer => ({
    id: `${s.scope}:${s.where}:${s.name}`,
    plugin: '',
    fullName: s.name,
    project: '',
    transport: 'command',
    target: '',
    usedBy: [],
    bots: [],
    approved: true,
    disabled: false,
    needsSignIn: false,
    secrets: [],
    inGitRepo: false,
    ...s,
  });
  const servers: McpServer[] = [
    server({
      name: 'sample-browser',
      scope: 'user',
      where: 'Claude Code',
      file: '~/.claude.json',
      target: 'npx',
      usedBy: ['Claude Code'],
    }),
    server({
      name: 'sample-browser',
      scope: 'user',
      where: 'Orca profile 0000aaaa',
      file: '~/AppData/Roaming/orca/claude-profiles/0000aaaa/home/.claude.json',
      target: 'npx',
      usedBy: ['Orca profile 0000aaaa'],
      bots: names,
    }),
    server({
      name: 'sample-database',
      scope: 'project',
      where: 'C:\\Sample\\app',
      file: 'C:\\Sample\\app\\.mcp.json',
      project: 'C:\\Sample\\app',
      target: 'npx',
      usedBy: ['Claude sessions in C:\\Sample\\app'],
      approved: false,
      secrets: ['env SAMPLE_ACCESS_TOKEN', 'args --access-token'],
      inGitRepo: true,
    }),
    server({
      name: 'sample-deploy',
      plugin: 'sample-deploy',
      fullName: 'plugin:sample-deploy:sample-deploy',
      scope: 'plugin',
      where: 'sample-deploy',
      file: '~/.claude/plugins/cache/sample/sample-deploy/1.0.0/.mcp.json',
      transport: 'url',
      target: 'mcp.deploy.example.test',
      usedBy: ['Claude Code', 'Orca profile 0000aaaa'],
      bots: names.slice(0, 1),
      needsSignIn: true,
    }),
    server({
      name: 'sample-notes',
      scope: 'codex',
      where: 'Codex',
      file: '~/.codex/config.toml',
      target: 'notes-mcp',
      usedBy: ['Codex'],
      approved: false,
      disabled: true,
    }),
  ];
  return {
    servers,
    approved: [
      {
        name: 'sample-browser',
        type: 'command',
        scope: 'user',
        purpose: 'Browser inspection for sample agents.',
        whoShouldHaveIt: ['agent:claude'],
      },
      {
        name: 'sample-deploy',
        type: null,
        scope: 'plugin',
        purpose: 'Sample deployment workflows.',
        whoShouldHaveIt: names.slice(0, 2),
      },
    ],
    approvedError: '',
    warnings: [
      {
        file: 'C:\\Sample\\app\\.mcp.json',
        keys: [
          'sample-database env SAMPLE_ACCESS_TOKEN',
          'sample-database args --access-token',
        ],
      },
    ],
    notes: [],
    files: ['~/.claude.json', '~/.codex/config.toml'],
    checking: '',
    orca: bots.orca,
    readAt: new Date().toISOString(),
    bots: bots.bots.map((b, i) => ({
      id: b.id,
      name: b.name,
      agent: b.agent,
      servers:
        i === 0
          ? ['plugin:sample-deploy:sample-deploy', 'sample-browser']
          : i === 1
            ? ['sample-browser']
            : [],
      missing: i === 1 ? ['sample-deploy'] : [],
      checkedAt: i === 0 ? checkedAt : '',
      error: '',
      checked:
        i === 0
          ? [
              {
                name: 'sample-browser',
                source: 'inherited',
                plugin: false,
                type: 'command',
                approved: true,
                problem: '',
              },
              {
                name: 'plugin:sample-deploy:sample-deploy',
                source: 'inherited',
                plugin: true,
                type: 'url',
                approved: true,
                problem: 'sign-in',
              },
            ]
          : [],
    })),
  };
}

/** Synthetic scorecard for the sample and test modes; no real bot data. */
export function sampleScorecard(): ScorecardResponse {
  const metrics = (m: Partial<BotWeekMetrics>): BotWeekMetrics => ({
    done: 0,
    canceled: 0,
    opened: 0,
    medianCycleHours: null,
    needsYouTimes: 0,
    needsYouHours: 0,
    workerFailures: 0,
    rightFirstTimeCount: 0,
    rightFirstTime: null,
    proven: 0,
    proofRate: null,
    redone: 0,
    mistakesLogged: 0,
    highSeverity: 0,
    topCauses: [],
    journalDone: null,
    doneItems: [],
    unproven: [],
    ...m,
  });
  const example = (
    n: number,
    what: string,
    item: string,
    rule: string,
    ruleRef = '',
    severity: Severity = 'medium',
  ) => ({
    id: `m-0d0d0d0d-0000-4000-8000-${String(n).padStart(12, '0')}`,
    what,
    item,
    severity,
    rule,
    ruleRef,
    fixApproved: false,
  });
  const folder = 'C:\\Sample\\agent-skills';
  return {
    week: {
      id: '2026-W51',
      start: '2026-12-13T17:00:00.000Z',
      end: '2026-12-20T17:00:00.000Z',
      complete: false,
      frozen: false,
      frozenAt: '',
      partialBots: [],
    },
    previous: {
      id: '2026-W50',
      start: '2026-12-06T17:00:00.000Z',
      end: '2026-12-13T17:00:00.000Z',
      complete: true,
      frozen: true,
      frozenAt: '2026-12-14T02:00:00.000Z',
      partialBots: [],
    },
    rows: [
      {
        bot: { id: SAMPLE_BOT_IDS[0]!, name: 'Sample Director' },
        inOrca: true,
        server: '',
        unread: null,
        week: metrics({
          done: 7,
          canceled: 1,
          opened: 6,
          medianCycleHours: 18.5,
          needsYouTimes: 2,
          needsYouHours: 3.5,
          rightFirstTimeCount: 6,
          rightFirstTime: 85.7,
          proven: 7,
          proofRate: 100,
          mistakesLogged: 1,
          journalDone: 7,
          topCauses: [
            {
              cause: 'unclear-report',
              count: 1,
              examples: [
                example(
                  1,
                  'The weekly summary left out the blocked item.',
                  '#12',
                  'List blocked items first in every summary.',
                ),
              ],
            },
          ],
          doneItems: [10, 11, 12, 13, 14, 15, 16],
        }),
        previous: metrics({
          done: 6,
          opened: 5,
          medianCycleHours: 22,
          needsYouTimes: 1,
          needsYouHours: 1,
          rightFirstTimeCount: 6,
          rightFirstTime: 100,
          proven: 6,
          proofRate: 100,
          journalDone: 6,
          doneItems: [4, 5, 6, 7, 8, 9],
        }),
        readiness: {
          state: 'ready',
          reasons: [],
          weeks: ['2026-W50', '2026-W49'],
        },
      },
      {
        bot: { id: SAMPLE_BOT_IDS[1]!, name: 'Sample Developer' },
        inOrca: true,
        server: '',
        unread: SAMPLE_UNREAD,
        week: metrics({
          done: 4,
          opened: 5,
          medianCycleHours: 30.2,
          needsYouTimes: 3,
          needsYouHours: 9.5,
          workerFailures: 1,
          rightFirstTimeCount: 2,
          rightFirstTime: 50,
          proven: 2,
          proofRate: 50,
          redone: 1,
          mistakesLogged: 3,
          highSeverity: 1,
          journalDone: 4,
          topCauses: [
            {
              cause: 'skipped-verification',
              count: 2,
              examples: [
                example(
                  2,
                  'Reported the build fixed before the tests ran.',
                  '#21',
                  'Run the tests before saying done.',
                  'rules/verify-before-done.md',
                  'high',
                ),
                example(
                  3,
                  'Missed a failing lint check.',
                  '#22',
                  'Run lint with the tests.',
                ),
              ],
            },
            {
              cause: 'stale-context',
              count: 1,
              examples: [
                example(
                  4,
                  'Worked from an old copy of the plan.',
                  '#23',
                  'Read the plan again before each step.',
                  'skill:sample-plan',
                ),
              ],
            },
          ],
          doneItems: [20, 21, 22, 24],
          unproven: [22, 24],
        }),
        previous: metrics({
          done: 3,
          opened: 4,
          medianCycleHours: 26,
          needsYouTimes: 1,
          needsYouHours: 2,
          rightFirstTimeCount: 2,
          rightFirstTime: 66.7,
          proven: 3,
          proofRate: 100,
          mistakesLogged: 1,
          journalDone: 3,
          doneItems: [17, 18, 19],
        }),
        readiness: {
          state: 'stabilize',
          reasons: [
            'Done 3 tasks in 2026-W50; needs at least 5 a week.',
            'Right first time 67% is below 80%.',
          ],
          weeks: ['2026-W50', '2026-W49'],
        },
      },
      {
        bot: { id: SAMPLE_BOT_IDS[2]!, name: 'Sample Coach' },
        inOrca: true,
        server: 'sample-laptop',
        unread: null,
        week: metrics({}),
        previous: metrics({}),
        readiness: {
          state: 'stabilize',
          reasons: [
            'Done 0 tasks in 2026-W50; needs at least 5 a week.',
            'Done 0 tasks in 2026-W49; needs at least 5 a week.',
          ],
          weeks: ['2026-W50', '2026-W49'],
        },
      },
    ],
    thresholds: { ...DEFAULT_READINESS },
    readinessWeeks: ['2026-W50', '2026-W49'],
    fixes: [
      {
        id: 'm-0e0e0e0e-0000-4000-8000-000000000001',
        at: '2026-12-08T03:00:00.000Z',
        mistake: 'm-0d0d0d0d-0000-4000-8000-000000000009',
        bot: { id: SAMPLE_BOT_IDS[0]!, name: 'Sample Director' },
        cause: 'misread-request',
        item: '#5',
        ruleRef: 'rules/confirm-scope.md',
        rule: 'Repeat the request in one line before starting.',
        draft: `${folder}\\drafts\\fix-2026-12-08-rule-confirm-scope-0e0e0e0e.md`,
        applied: true,
        appliedAt: '2026-12-09T08:00:00.000Z',
        appliedWhere: '',
        message: 'Agent Ops: the owner approved a fix.',
      },
    ],
    weeks: ['2026-W51', '2026-W50', '2026-W49', '2026-W48'],
    orcaCheckedAt: '2026-12-16T09:00:00.000Z',
    folder: `${folder}\\logs\\scorecards`,
    draftsFolder: `${folder}\\drafts`,
    generatedAt: '2026-12-16T09:00:00.000Z',
    problems: [],
  };
}

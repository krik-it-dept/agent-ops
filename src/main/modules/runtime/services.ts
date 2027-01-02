import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import skill from '../../../../skills/task-plan/SKILL.md?raw';
import {
  FileOverviewCache,
  LedgerService,
  workerCollector,
  type ActivityPort,
  type LedgerConfiguration,
  type OverviewCache,
  type Collector,
} from '../ledger';
import type { WorkerFactory } from '../ledger/worker-runner';
import {
  SkillsService,
  type SkillsConfigStore,
  type SkillAction,
} from '../skills';
import type { ServiceHandlers } from '../../ipc/registry';
import { ServiceFault } from '../../ipc/errors';
import { CoreServices, unwrap, type CoreOptions } from './core';
import { activityAdapter } from './activity';
import type { ActivityEvent } from '../activity';
import { assertNoLegacyInstance } from './legacy-instance';
import { MutationGate } from './mutation-gate';
import { updateHandlers, type UpdaterPort } from './updates';
import type { Channel, Request } from '../../ipc/requests';
import { pruneRuns, RUNS_DIR_NAME, syncReportPointers } from '../runs';
import {
  pruneSessions,
  readSessions,
  SESSIONS_DIR_NAME,
  syncClaudeHooks,
} from '../sessions';
import { OrcaService, type OrcaRunner } from '../orca';
import { MistakeLog } from '../mistakes';
import { agentSkillsFolder, CatalogService } from '../catalog';
import { frontMatter } from '../catalog/scan';
import type { GitRunner } from '../plans/git';
import { McpService, type ToolsRunner } from '../mcp';
import { BackupService, type GhLogin, type GhRunner } from '../backup';
import { botsDir } from '../catalog/paths';
import { ScorecardService } from '../scorecard';
import {
  planInputs,
  SuggestionError,
  SuggestionsService,
} from '../suggestions';

export interface RuntimeOptions {
  dataDir: string;
  profileDir: string;
  defaultTaskLists?: CoreOptions['defaultTaskLists'];
  version: string;
  worker: WorkerFactory;
  collector?: Collector;
  changed(event: { generation: number }): void;
  /** Settings owner plugs in its validated current configuration and shared transaction store. */
  configuration?: () => Promise<LedgerConfiguration>;
  skillsConfig?: SkillsConfigStore;
  activity?: ActivityPort;
  cache?: OverviewCache;
  handlers?:
    | ServiceHandlers
    | ((context: {
        core: CoreServices;
        ledger: LedgerService;
      }) => ServiceHandlers);
  log?: (category: string, error?: unknown) => void;
  settingsChanged?: CoreOptions['settingsChanged'];
  startup?: CoreOptions['startup'];
  environment?: CoreOptions['environment'];
  trash?: CoreOptions['trash'];
  notify?: (events: ActivityEvent[]) => void;
  updater?: UpdaterPort;
  updateChanged?: (state: ReturnType<UpdaterPort['getState']>) => void;
  crash?: () => import('../logging/crash').CrashNotice | null;
  legacy?: CoreOptions['legacy'];
  sampleModeAllowed?: boolean;
  /** The full path of the executable agents run with --report; only packaged builds pass it. */
  reportCommand?: string;
  /**
   * Where Claude Code settings live. Only the installed app passes it (with
   * reportCommand); dev, test and smoke never touch real AI client settings.
   */
  claudeHooks?: { homeDir: string; roamingAppData: string };
  /**
   * Where bot folders are read (home folder holding .orca/bots) and how orca.exe
   * is called. Without it, bots are read from profileDir and Orca is not called.
   */
  orca?: { homeDir: string; runner: OrcaRunner | null };
  /**
   * The opt-in Orca check of the MCP servers section (`orca bot tools`, which
   * starts every server a bot has). Without it the check is off. Config files
   * are read from the same folders as the catalog.
   */
  mcp?: { runner: ToolsRunner | null };
  mcpChanged?: (event: { checking: boolean }) => void;
  botsChanged?: (event: { checkedAt: string }) => void;
  mistakesChanged?: (event: { at: string }) => void;
  /**
   * Where the Rules & skills catalog reads (home folder and %APPDATA%) and how
   * git is called. Without it, rules and skills are read from profileDir, no
   * agent-skills folder is looked at and git is not called.
   */
  catalog?: { homeDir: string; roamingAppData: string; git: GitRunner | null };
  /**
   * How the daily backup calls git and gh, and whether it runs once a day.
   * Without it, Settings > Backup says backup is off and nothing is copied,
   * committed or pushed. Bot folders are read from the catalog's home folder.
   */
  backup?: {
    git: GitRunner;
    gh: GhRunner;
    daily: boolean;
    /** gh's sign-in in a console window (Settings > Backup > Sign in). */
    ghLogin?: GhLogin;
  };
  backupChanged?: (event: { running: boolean }) => void;
  /** The clipboard for "Copy message for bot"; without it copying is refused. */
  clipboard?: { writeText(text: string): void };
}

/** Composition adapters only: no duplicate settings, activity or platform business logic. */
export function createRuntime(options: RuntimeOptions) {
  const gate = new MutationGate();
  const core: CoreServices = new CoreServices({
    dataDir: options.dataDir,
    profileDir: options.profileDir,
    version: options.version,
    ...(options.defaultTaskLists
      ? { defaultTaskLists: options.defaultTaskLists }
      : {}),
    ledger: () => ledger,
    changed: () => ledger.invalidate(),
    ...(options.settingsChanged
      ? { settingsChanged: options.settingsChanged }
      : {}),
    ...(options.startup ? { startup: options.startup } : {}),
    ...(options.environment ? { environment: options.environment } : {}),
    ...(options.trash ? { trash: options.trash } : {}),
    ...(options.log ? { log: options.log } : {}),
    ...(options.legacy ? { legacy: options.legacy } : {}),
  });
  const runsDir = join(options.dataDir, RUNS_DIR_NAME);
  const sessionsDir = join(options.dataDir, SESSIONS_DIR_NAME);
  const baseConfiguration =
    options.configuration ?? (async () => core.configuration());
  // Reported runs are read with the plans and their folder is watched with them.
  const configuration = async (): Promise<LedgerConfiguration> => ({
    ...(await baseConfiguration()),
    runsDir,
  });
  const activity =
    options.activity ?? activityAdapter(options.dataDir, core, options.notify);
  const ledger: LedgerService = new LedgerService({
    version: options.version,
    configuration,
    collect: options.collector ?? workerCollector(options.worker),
    cache: options.cache ?? new FileOverviewCache(options.dataDir),
    changed: options.changed,
    activity,
    ...(options.log ? { log: options.log } : {}),
  });
  const skills = new SkillsService({
    dataDir: options.dataDir,
    config: options.skillsConfig ?? core.skillsConfig(),
    skill: { content: skill },
    detection: {
      homeDir: options.profileDir,
      roamingAppData: join(options.profileDir, 'AppData', 'Roaming'),
    },
    workspaces: async () =>
      (await configuration()).projects.map((p) => ({
        name: p.name ?? p.path,
        path: p.path,
      })),
  });
  const orca = new OrcaService({
    dataDir: options.dataDir,
    homeDir: options.orca?.homeDir ?? options.profileDir,
    runner: options.orca?.runner ?? null,
    sessions: async () =>
      (await readSessions(sessionsDir, new Date())).sessions,
    changed: (event) => options.botsChanged?.(event),
    ...(options.log ? { log: options.log } : {}),
  });
  const mistakes = new MistakeLog({
    dataDir: options.dataDir,
    agentDataDir: () => core.store.get().agentDataDir,
    changed: (event) => options.mistakesChanged?.(event),
    ...(options.log ? { log: options.log } : {}),
  });
  const homes = async () =>
    options.catalog
      ? {
          homeDir: options.catalog.homeDir,
          roamingAppData: options.catalog.roamingAppData,
          agentSkillsDir: agentSkillsFolder(
            core.store.get().tasksDir,
            process.env,
            options.catalog.homeDir,
          ),
        }
      : {
          homeDir: options.profileDir,
          roamingAppData: join(options.profileDir, 'AppData', 'Roaming'),
          agentSkillsDir: '',
        };
  const catalog = new CatalogService({
    homes,
    git: options.catalog?.git ?? null,
    shipped: { 'task-plan': frontMatter(skill).version },
    ...(options.log ? { log: options.log } : {}),
  });
  const mcp: McpService = new McpService({
    dataDir: options.dataDir,
    runner: options.mcp?.runner ?? null,
    homes,
    workspaces: async () => (await configuration()).projects.map((p) => p.path),
    bots: () => orca.list(),
    changed: () => options.mcpChanged?.({ checking: mcp.checkingBot() !== '' }),
    ...(options.log ? { log: options.log } : {}),
  });
  const backup = new BackupService({
    dataDir: options.dataDir,
    agentSkillsDir: () => core.store.get().agentDataDir,
    botsDir: () =>
      botsDir({
        homeDir: options.catalog?.homeDir ?? options.profileDir,
        roamingAppData: '',
        agentSkillsDir: '',
      }),
    git: options.backup?.git ?? null,
    gh: options.backup?.gh ?? null,
    ghLogin: options.backup?.ghLogin ?? null,
    daily: options.backup?.daily ?? false,
    target: () => core.store.get().backupTarget,
    saveTarget: async (setting) => {
      unwrap(
        await core.store.mutate((draft) => {
          draft.backupTarget = { ...setting };
        }),
      );
    },
    changed: (event) => options.backupChanged?.(event),
    ...(options.log ? { log: options.log } : {}),
  });
  const scorecard = new ScorecardService({
    dataDir: options.dataDir,
    agentDataDir: () => core.store.get().agentDataDir,
    thresholds: () => core.store.get().readiness,
    homeDir: options.orca?.homeDir ?? options.profileDir,
    catalog: async () => (await catalog.list()).items,
    ...(options.clipboard ? { clipboard: options.clipboard } : {}),
    changed: (event) => options.mistakesChanged?.(event),
  });
  const suggestions = new SuggestionsService({
    dataDir: options.dataDir,
    plans: async () => planInputs(ledger.getState().state.plans),
    skills: async () =>
      (await catalog.list()).items.filter((i) => i.kind === 'skill'),
    proofs: async () => (await mistakes.list()).proofs,
    ...(options.log ? { log: options.log } : {}),
  });
  const suggestionFault = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      if (e instanceof SuggestionError)
        throw new ServiceFault('INVALID_REQUEST', e.message);
      throw e;
    }
  };
  const skillsResponse = async () => ({
    ...(await skills.listTargets()),
    suggestions: await skills.suggestTargets(),
    migration: null,
  });
  const action =
    (kind: SkillAction) =>
    async ({ id }: { id: string }) => {
      await skills.runAction(id, kind);
      return skillsResponse();
    };
  const handlers: ServiceHandlers = {
    'state:get': () => ({
      ...ledger.getState(),
      crash: options.crash?.() ?? null,
    }),
    'state:refresh': async () => {
      await ledger.refresh();
      const state = ledger.getState();
      if (state.error)
        throw new ServiceFault('REFRESH_FAILED', state.error, true);
      return { refreshedAt: state.state.generatedAt };
    },
    'skills:list': skillsResponse,
    'skills:add': async (input) => {
      const added = await skills.addTarget(input);
      return { ...(await skillsResponse()), added: added.id };
    },
    'skills:edit': async ({ id, ...input }) => {
      await skills.updateTarget(id, input);
      return skillsResponse();
    },
    'skills:remove-target': async ({ id }) => {
      await skills.removeTarget(id);
      return skillsResponse();
    },
    'skills:diff': ({ id }) => skills.diffTarget(id),
    'skills:install': action('install'),
    'skills:update': action('update'),
    'skills:replace': action('replace'),
    'skills:keep': action('keep'),
    'skills:remove-skill': action('remove'),
    'skills:instructions-on': action('instructions-on'),
    'skills:instructions-off': action('instructions-off'),
    'app:get-info': () => ({
      version: options.version,
      dataDir: options.dataDir,
      platform: 'win32' as const,
      sampleModeAllowed: options.sampleModeAllowed === true,
    }),
    'app:get-instance': () => ({ pid: process.pid, version: options.version }),
    'sessions:list': () => readSessions(sessionsDir, new Date()),
    'bots:list': () => orca.list(),
    'bots:get': async ({ id }) => {
      const detail = await orca.get(id);
      if (!detail)
        throw new ServiceFault(
          'NOT_FOUND',
          'This bot is not in Orca or in the bot folders.',
        );
      return detail;
    },
    'bots:refresh': async () => {
      await orca.refresh();
      return orca.list();
    },
    'mistakes:list': () => mistakes.list(),
    'mistakes:log': (request) => mistakes.log(request),
    'mistakes:triage': (request) => mistakes.triage(request),
    'mistakes:withdraw': (request) => mistakes.withdraw(request),
    'catalog:list': () => catalog.list(),
    'catalog:refresh': () => catalog.list(true),
    'catalog:get': async ({ id }) => {
      const content = await catalog.content(id);
      if (!content)
        throw new ServiceFault(
          'NOT_FOUND',
          'This rule or skill is no longer where it was.',
        );
      return content;
    },
    'mcp:list': () => mcp.list(),
    'mcp:check': ({ id }) => {
      mcp.check(id);
      return mcp.list();
    },
    'suggestions:list': () => suggestions.list(),
    'suggestions:dismiss': (request) =>
      suggestionFault(() => suggestions.dismiss(request)),
    'suggestions:restore': (request) =>
      suggestionFault(() => suggestions.restore(request)),
    'suggestions:make': (request) =>
      suggestionFault(() => suggestions.make(request)),
    'backup:get': () => backup.status(),
    'backup:run': async () => {
      const reason = backup.reason();
      if (reason) throw new ServiceFault('UNAVAILABLE', reason);
      // The run goes on in the background; backup:changed says when it ends.
      void backup
        .run('manual')
        .catch((e: unknown) => options.log?.('Backup', e));
      return backup.status();
    },
    'backup:confirm': async ({ id }) => {
      // Loads the last run, whose question this answers.
      const status = await backup.status();
      if (status.running || status.lastRun?.confirm?.id !== id)
        throw new ServiceFault(
          'CONFLICT',
          'This changed. Look at the last run again.',
        );
      void backup.confirm(id).catch((e: unknown) => options.log?.('Backup', e));
      return backup.status();
    },
    'backup:set-target': async (request) => {
      try {
        return await backup.setTarget(request);
      } catch (e) {
        if (e instanceof ServiceFault) throw e;
        throw new ServiceFault(
          'INVALID_REQUEST',
          e instanceof Error
            ? e.message
            : 'The backup repository was not saved.',
        );
      }
    },
    'backup:sign-in': async () => {
      try {
        return await backup.signIn();
      } catch (e) {
        throw new ServiceFault(
          'UNAVAILABLE',
          e instanceof Error ? e.message : 'Sign in could not start.',
        );
      }
    },
    'backup:check': () => backup.check(),
    'scorecard:get': ({ week }) => scorecard.get(week),
    'scorecard:approve-fix': (request) => scorecard.approveFix(request),
    'scorecard:copy-message': ({ id }) => scorecard.copyMessage(id),
    ...core.handlers(),
    ...(options.updater ? updateHandlers(options.updater) : {}),
    ...(typeof options.handlers === 'function'
      ? options.handlers({ core, ledger })
      : options.handlers),
  };
  const setSettings = handlers['settings:set'];
  if (setSettings)
    handlers['settings:set'] = async (request) => {
      const result = await setSettings(request);
      if (request.claudeHooks !== undefined) await syncHooks();
      return result;
    };
  /** Keep Agent Ops' hooks in Claude Code settings as the owner's setting says. */
  async function syncHooks(): Promise<void> {
    if (!options.reportCommand || !options.claudeHooks) return;
    try {
      const settings = await core.settings();
      if (settings.readOnly) return;
      const { problems } = await syncClaudeHooks(
        settings.claudeHooks ? options.reportCommand : null,
        { dataDir: options.dataDir, ...options.claudeHooks },
      );
      for (const problem of problems)
        options.log?.('Claude Code hooks', problem);
    } catch (e) {
      options.log?.('Claude Code hooks', e);
    }
  }
  const guarded: ServiceHandlers = {};
  function bind<C extends Channel>(channel: C): void {
    const handler = handlers[channel];
    if (!handler) return;
    const readOnly = [
      'state:get',
      'settings:get',
      'skills:list',
      'skills:diff',
      'shell:cancel-pick',
      'app:get-info',
      'app:renderer-ready',
      'app:get-instance',
      'app:open',
      'diagnostics:get',
      'diagnostics:copy',
      'updates:get',
      'updates:check',
      'updates:apply',
      'sessions:list',
      'bots:list',
      'bots:get',
      'bots:refresh',
      'mistakes:list',
      'catalog:list',
      'catalog:refresh',
      'catalog:get',
      'mcp:list',
      'mcp:check',
      'backup:get',
      // Sign in and Check change nothing of Agent Ops; Sign in waits for the
      // owner, so it must not hold the gate that every write waits for.
      'backup:sign-in',
      'backup:check',
      'scorecard:get',
      'scorecard:copy-message',
      'suggestions:list',
    ].includes(channel);
    Object.assign(guarded, {
      [channel]: (request: Request<C>) =>
        readOnly ? handler(request) : gate.run(() => handler(request)),
    });
  }
  for (const channel of Object.keys(handlers) as Channel[]) bind(channel);
  const unsubscribeUpdate = options.updater?.onState((state) => {
    if (state.phase === 'error') {
      gate.reopen();
      backup.resume();
      ledger.resumeAfterInstallFailure();
    }
    options.updateChanged?.(state);
  });
  let initialized: Promise<void> | undefined;
  const initialize = () =>
    (initialized ??= Promise.resolve().then(async () => {
      assertNoLegacyInstance(options.dataDir);
      await core.initialize();
      if (options.reportCommand)
        for (const warning of await syncReportPointers(options.reportCommand, {
          dataDir: options.dataDir,
          env: options.environment,
        }))
          options.log?.('Report command pointer', warning);
      await syncHooks();
    }));
  return {
    ledger,
    skills,
    core,
    orca,
    mistakes,
    catalog,
    mcp,
    backup,
    scorecard,
    suggestions,
    handlers: guarded,
    initialize,
    start: async () => {
      await initialize();
      try {
        await mkdir(runsDir, { recursive: true });
        await pruneRuns(runsDir, new Date());
      } catch (e) {
        options.log?.('Old agent reports could not be removed', e);
      }
      try {
        await pruneSessions(sessionsDir, new Date());
      } catch (e) {
        options.log?.('Old session records could not be removed', e);
      }
      await ledger.start();
      await orca.start();
      mistakes.start();
      backup.start();
      await options.updater?.start();
    },
    prepareForInstall: async () => {
      await gate.drain();
      // backup:run returns before its run ends, so the gate does not cover it.
      await backup.pause();
      await ledger.suspend();
    },
    afterInstallFailed: () => {
      gate.reopen();
      backup.resume();
      ledger.resumeAfterInstallFailure();
    },
    stop: async () => {
      options.updater?.stop();
      unsubscribeUpdate?.();
      await gate.drain();
      await mcp.stop();
      await backup.stop();
      await orca.stop();
      mistakes.stop();
      await ledger.stop();
    },
  };
}

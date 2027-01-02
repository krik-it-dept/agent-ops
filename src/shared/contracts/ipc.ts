import type * as D from './dto';

export interface RequestMap {
  /** Private preload handshake after activation listeners are attached. */
  'app:renderer-ready': D.Empty;
  'app:get-info': D.Empty;
  'state:get': D.Empty;
  'state:refresh': D.Empty;
  'settings:get': D.Empty;
  'settings:set': D.SettingsPatch;
  'workspaces:add': { path: string };
  'workspaces:edit': { id: D.ProjectId; name?: string; enabled?: boolean };
  'workspaces:remove': { id: D.ProjectId };
  'tasks:move-legacy': { keys?: D.PlanKey[] };
  'tasks:move-all': { from: string };
  'plans:recycle': { key: D.PlanKey; revision: D.Revision; confirm: true };
  'plans:mark-done': { key: D.PlanKey; revision: D.Revision };
  'plans:set-status': {
    key: D.PlanKey;
    revision: D.Revision;
    status: D.PlanState;
  };
  'plans:undo-mark-done': { key: D.PlanKey; token: string };
  'skills:list': D.Empty;
  'skills:add': D.TargetInput & { skillDir: string };
  'skills:edit': D.TargetInput & { id: D.TargetId };
  'skills:remove-target': { id: D.TargetId };
  'skills:diff': { id: D.TargetId };
  'skills:install': { id: D.TargetId };
  'skills:update': { id: D.TargetId };
  'skills:replace': { id: D.TargetId };
  'skills:keep': { id: D.TargetId };
  'skills:remove-skill': { id: D.TargetId };
  'skills:instructions-on': { id: D.TargetId };
  'skills:instructions-off': { id: D.TargetId };
  'shell:pick': D.PickRequest;
  'shell:cancel-pick': { requestId: string };
  'shell:open-folder': D.OpenFolderRequest;
  'shell:open-external': D.OpenExternalRequest;
  'diagnostics:get': D.Empty;
  'diagnostics:copy': D.Empty;
  'diagnostics:dismiss-crash': D.Empty;
  'app:get-instance': D.Empty;
  'app:open': { plan?: D.PlanKey };
  'updates:get': D.Empty;
  'updates:check': D.Empty;
  'updates:apply': { version: string };
  'updates:skip': { version: string };
  'sessions:list': D.Empty;
  'bots:list': D.Empty;
  'bots:get': { id: string };
  'bots:refresh': D.Empty;
  'mistakes:list': D.Empty;
  'mistakes:log': D.MistakeLogRequest;
  'mistakes:triage': D.MistakeTriageRequest;
  'mistakes:withdraw': { id: string; note?: string };
  'catalog:list': D.Empty;
  'catalog:refresh': D.Empty;
  'catalog:get': { id: string };
  'mcp:list': D.Empty;
  'mcp:check': { id: string };
  'backup:get': D.Empty;
  'backup:run': D.Empty;
  'backup:confirm': D.BackupConfirmRequest;
  'backup:set-target': D.BackupTargetRequest;
  'backup:sign-in': D.Empty;
  'backup:check': D.Empty;
  'scorecard:get': { week?: string };
  'scorecard:approve-fix': D.ApproveFixRequest;
  'scorecard:copy-message': { id: string };
  'suggestions:list': D.Empty;
  'suggestions:dismiss': { key: string };
  'suggestions:restore': { key: string };
  'suggestions:make': D.SuggestionMakeRequest;
}
export interface ResponseMap {
  'app:renderer-ready': { ready: true };
  'app:get-info': {
    version: string;
    dataDir: string;
    platform: 'win32';
    sampleModeAllowed?: boolean;
  };
  'state:get': D.StateResponse;
  'state:refresh': { refreshedAt: D.ISOTime };
  'settings:get': D.Settings;
  'settings:set': D.SettingsSetResponse;
  'workspaces:add': D.WorkspaceAddResponse;
  'workspaces:edit': D.Settings;
  'workspaces:remove': D.Settings;
  'tasks:move-legacy': D.MoveResponse;
  'tasks:move-all': D.MoveResponse;
  'plans:recycle': { recycled: true };
  'plans:mark-done': D.MarkDoneResponse;
  'plans:set-status': D.MarkDoneResponse;
  'plans:undo-mark-done': D.UndoMarkDoneResponse;
  'skills:list': D.SkillsResponse;
  'skills:add': D.SkillsResponse;
  'skills:edit': D.SkillsResponse;
  'skills:remove-target': D.SkillsResponse;
  'skills:diff': D.SkillDiff;
  'skills:install': D.SkillsResponse;
  'skills:update': D.SkillsResponse;
  'skills:replace': D.SkillsResponse;
  'skills:keep': D.SkillsResponse;
  'skills:remove-skill': D.SkillsResponse;
  'skills:instructions-on': D.SkillsResponse;
  'skills:instructions-off': D.SkillsResponse;
  'shell:pick': D.PickResponse;
  'shell:cancel-pick': { cancelled: boolean };
  'shell:open-folder': { opened: true };
  'shell:open-external': { opened: true };
  'diagnostics:get': { text: string };
  'diagnostics:copy': { copied: true };
  'diagnostics:dismiss-crash': { dismissed: true };
  'app:get-instance': { pid: number; version: string };
  'app:open': { pid: number };
  'updates:get': D.UpdateState;
  'updates:check': D.UpdateState;
  'updates:apply': D.UpdateState;
  'updates:skip': D.UpdateState;
  'sessions:list': D.SessionsResponse;
  'bots:list': D.BotsResponse;
  'bots:get': D.BotDetail;
  'bots:refresh': D.BotsResponse;
  'mistakes:list': D.MistakesResponse;
  'mistakes:log': D.MistakeLogResult;
  'mistakes:triage': { id: string };
  'mistakes:withdraw': { id: string };
  'catalog:list': D.CatalogResponse;
  'catalog:refresh': D.CatalogResponse;
  'catalog:get': D.CatalogContent;
  'mcp:list': D.McpResponse;
  'mcp:check': D.McpResponse;
  'backup:get': D.BackupStatus;
  'backup:run': D.BackupStatus;
  'backup:confirm': D.BackupStatus;
  'backup:set-target': D.BackupStatus;
  'backup:sign-in': D.BackupSignIn;
  'backup:check': D.BackupCheck;
  'scorecard:get': D.ScorecardResponse;
  'scorecard:approve-fix': D.ScorecardFix;
  'scorecard:copy-message': { copied: true };
  'suggestions:list': D.SuggestionsResponse;
  'suggestions:dismiss': D.SuggestionsResponse;
  'suggestions:restore': D.SuggestionsResponse;
  'suggestions:make': D.SuggestionMakeResult;
}
type Call<C extends keyof RequestMap> = (
  request: RequestMap[C],
) => Promise<D.Result<ResponseMap[C]>>;
type Subscribe<C extends keyof D.EventMap> = (
  listener: (event: D.EventMap[C]) => void,
) => () => void;
export interface AgentOpsBridge {
  state: {
    get: Call<'state:get'>;
    refresh: Call<'state:refresh'>;
    onChanged: Subscribe<'state:changed'>;
  };
  settings: {
    get: Call<'settings:get'>;
    set: Call<'settings:set'>;
    onChanged: Subscribe<'settings:changed'>;
  };
  workspaces: {
    add: Call<'workspaces:add'>;
    edit: Call<'workspaces:edit'>;
    remove: Call<'workspaces:remove'>;
  };
  tasks: {
    moveLegacy: Call<'tasks:move-legacy'>;
    moveAll: Call<'tasks:move-all'>;
  };
  plans: {
    recycle: Call<'plans:recycle'>;
    markDone: Call<'plans:mark-done'>;
    setStatus: Call<'plans:set-status'>;
    undoMarkDone: Call<'plans:undo-mark-done'>;
  };
  skills: {
    list: Call<'skills:list'>;
    add: Call<'skills:add'>;
    edit: Call<'skills:edit'>;
    removeTarget: Call<'skills:remove-target'>;
    diff: Call<'skills:diff'>;
    install: Call<'skills:install'>;
    update: Call<'skills:update'>;
    replace: Call<'skills:replace'>;
    keep: Call<'skills:keep'>;
    removeSkill: Call<'skills:remove-skill'>;
    instructionsOn: Call<'skills:instructions-on'>;
    instructionsOff: Call<'skills:instructions-off'>;
  };
  shell: {
    pick: Call<'shell:pick'>;
    cancelPick: Call<'shell:cancel-pick'>;
    openFolder: Call<'shell:open-folder'>;
    openExternal: Call<'shell:open-external'>;
  };
  diagnostics: {
    get: Call<'diagnostics:get'>;
    copy: Call<'diagnostics:copy'>;
    dismissCrash: Call<'diagnostics:dismiss-crash'>;
  };
  app: {
    getInfo: Call<'app:get-info'>;
    getInstance: Call<'app:get-instance'>;
    open: Call<'app:open'>;
    onActivate: Subscribe<'app:activate'>;
  };
  updates: {
    get: Call<'updates:get'>;
    check: Call<'updates:check'>;
    apply: Call<'updates:apply'>;
    skip: Call<'updates:skip'>;
    onChanged: Subscribe<'updates:changed'>;
  };
  sessions: {
    list: Call<'sessions:list'>;
  };
  bots: {
    list: Call<'bots:list'>;
    get: Call<'bots:get'>;
    refresh: Call<'bots:refresh'>;
    onChanged: Subscribe<'bots:changed'>;
  };
  mistakes: {
    list: Call<'mistakes:list'>;
    log: Call<'mistakes:log'>;
    triage: Call<'mistakes:triage'>;
    withdraw: Call<'mistakes:withdraw'>;
    onChanged: Subscribe<'mistakes:changed'>;
  };
  catalog: {
    list: Call<'catalog:list'>;
    refresh: Call<'catalog:refresh'>;
    get: Call<'catalog:get'>;
  };
  mcp: {
    list: Call<'mcp:list'>;
    check: Call<'mcp:check'>;
    onChanged: Subscribe<'mcp:changed'>;
  };
  backup: {
    get: Call<'backup:get'>;
    run: Call<'backup:run'>;
    confirm: Call<'backup:confirm'>;
    setTarget: Call<'backup:set-target'>;
    signIn: Call<'backup:sign-in'>;
    check: Call<'backup:check'>;
    onChanged: Subscribe<'backup:changed'>;
  };
  scorecard: {
    get: Call<'scorecard:get'>;
    approveFix: Call<'scorecard:approve-fix'>;
    copyMessage: Call<'scorecard:copy-message'>;
  };
  suggestions: {
    list: Call<'suggestions:list'>;
    dismiss: Call<'suggestions:dismiss'>;
    restore: Call<'suggestions:restore'>;
    make: Call<'suggestions:make'>;
  };
}

export type Client<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => Promise<D.Result<infer V>>
    ? (...args: A) => Promise<V>
    : T[K] extends object
      ? T[K] extends (...args: never[]) => unknown
        ? T[K]
        : Client<T[K]>
      : T[K];
};
export type AgentOpsClient = Client<AgentOpsBridge>;

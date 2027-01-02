import type { EventMap, RequestMap, ResponseMap, Result } from './index';

function record(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}
function json(value: unknown, depth = 0): boolean {
  if (depth > 60) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value))
    return value.every((v: unknown) => json(v, depth + 1));
  return record(value) && Object.values(value).every((v) => json(v, depth + 1));
}
const phases = [
  'idle',
  'checking',
  'available',
  'downloading',
  'verifying',
  'installing',
  'restarting',
  'updated',
  'error',
];
const codes = [
  'INVALID_REQUEST',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'READ_ONLY',
  'BUSY',
  'INSIDE_WORKSPACE',
  'CONTAINS_WORKSPACE',
  'REVISION_CHANGED',
  'UNAVAILABLE',
  'TIMEOUT',
  'IO_ERROR',
  'REFRESH_FAILED',
  'INTERNAL',
];
function update(value: unknown): boolean {
  return (
    record(value) &&
    [
      'current',
      'commit',
      'latest',
      'notes',
      'error',
      'message',
      'checkedAt',
    ].every((key) => typeof value[key] === 'string') &&
    typeof value.processId === 'number' &&
    typeof value.available === 'boolean' &&
    typeof value.skipped === 'boolean' &&
    phases.includes(String(value.phase))
  );
}
function settings(value: unknown): boolean {
  return (
    record(value) &&
    ['system', 'light', 'dark'].includes(String(value.theme)) &&
    Array.isArray(value.projects) &&
    typeof value.tasksDir === 'string' &&
    typeof value.setupComplete === 'boolean'
  );
}
function skills(value: unknown): boolean {
  return (
    record(value) &&
    Array.isArray(value.targets) &&
    Array.isArray(value.suggestions) &&
    typeof value.skillVersion === 'number' &&
    typeof value.readOnly === 'string'
  );
}
function markedPlan(value: unknown): boolean {
  return (
    record(value) &&
    typeof value.key === 'string' &&
    typeof value.status === 'string' &&
    typeof value.revision === 'string'
  );
}
function orcaStatus(value: unknown): boolean {
  return (
    record(value) &&
    typeof value.reachable === 'boolean' &&
    typeof value.checkedAt === 'string' &&
    typeof value.error === 'string'
  );
}
function botReadState(value: Record<string, unknown>): boolean {
  return (
    typeof value.server === 'string' &&
    (value.unread === null ||
      (record(value.unread) &&
        typeof value.unread.checkedAt === 'string' &&
        typeof value.unread.error === 'string'))
  );
}
function bot(value: unknown): boolean {
  return (
    record(value) &&
    botReadState(value) &&
    ['id', 'name', 'agent', 'folder', 'lastActivityAt'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    typeof value.paused === 'boolean' &&
    record(value.openItems) &&
    Number.isSafeInteger(value.liveSessions)
  );
}
function botFile(value: unknown): boolean {
  return (
    record(value) &&
    typeof value.path === 'string' &&
    typeof value.text === 'string' &&
    typeof value.truncated === 'boolean'
  );
}
function bots(value: Record<string, unknown>): boolean {
  return (
    Array.isArray(value.bots) &&
    value.bots.every(bot) &&
    Array.isArray(value.orphans) &&
    value.orphans.every(
      (o) =>
        record(o) && typeof o.folder === 'string' && typeof o.id === 'string',
    ) &&
    orcaStatus(value.orca)
  );
}
function botDetail(value: Record<string, unknown>): boolean {
  return (
    bot(value.bot) &&
    (value.role === null || botFile(value.role)) &&
    Array.isArray(value.memory) &&
    value.memory.every(botFile) &&
    Array.isArray(value.journal) &&
    Array.isArray(value.skills) &&
    Array.isArray(value.items) &&
    value.items.every(
      (i) =>
        record(i) &&
        typeof i.uid === 'string' &&
        Number.isSafeInteger(i.number) &&
        typeof i.status === 'string' &&
        Array.isArray(i.links),
    ) &&
    orcaStatus(value.orca)
  );
}
function mistakes(value: Record<string, unknown>): boolean {
  return (
    typeof value.folder === 'string' &&
    typeof value.agentDataFolder === 'boolean' &&
    typeof value.generatedAt === 'string' &&
    Array.isArray(value.mistakes) &&
    value.mistakes.every(
      (m) =>
        record(m) &&
        ['id', 'at', 'cause', 'severity', 'what', 'why', 'rule', 'item'].every(
          (key) => typeof m[key] === 'string',
        ) &&
        record(m.bot) &&
        typeof m.withdrawn === 'boolean' &&
        Array.isArray(m.notes) &&
        Array.isArray(m.recurring),
    ) &&
    Array.isArray(value.groups) &&
    value.groups.every(
      (g) =>
        record(g) &&
        typeof g.cause === 'string' &&
        Number.isSafeInteger(g.thisWeek) &&
        Number.isSafeInteger(g.lastWeek) &&
        Number.isSafeInteger(g.last30Days),
    ) &&
    Array.isArray(value.proofs) &&
    value.proofs.every(
      (p) =>
        record(p) &&
        ['id', 'at', 'kind', 'item', 'ref', 'note'].every(
          (key) => typeof p[key] === 'string',
        ),
    ) &&
    Array.isArray(value.problems)
  );
}
function catalogItem(value: unknown): boolean {
  return (
    record(value) &&
    [
      'id',
      'name',
      'description',
      'version',
      'hash',
      'realPath',
      'lastChanged',
      'lastReason',
    ].every((key) => typeof value[key] === 'string') &&
    (value.kind === 'rule' || value.kind === 'skill') &&
    typeof value.inRepo === 'boolean' &&
    Array.isArray(value.usedBy) &&
    value.usedBy.every((u) => typeof u === 'string') &&
    Array.isArray(value.locations) &&
    value.locations.every(
      (l) =>
        record(l) &&
        typeof l.source === 'string' &&
        typeof l.label === 'string' &&
        typeof l.path === 'string',
    ) &&
    record(value.flags) &&
    typeof value.flags.changedOutsideGit === 'boolean' &&
    typeof value.flags.notInRepo === 'boolean' &&
    typeof value.flags.notLinked === 'boolean'
  );
}
function catalog(value: Record<string, unknown>): boolean {
  return (
    Array.isArray(value.items) &&
    value.items.every(catalogItem) &&
    record(value.agentSkills) &&
    typeof value.agentSkills.dir === 'string' &&
    typeof value.agentSkills.found === 'boolean' &&
    typeof value.agentSkills.git === 'boolean' &&
    typeof value.agentSkills.error === 'string' &&
    typeof value.capped === 'boolean' &&
    typeof value.readAt === 'string'
  );
}
function mcp(value: Record<string, unknown>): boolean {
  const strings = (v: unknown) =>
    Array.isArray(v) && v.every((x) => typeof x === 'string');
  return (
    Array.isArray(value.servers) &&
    value.servers.every(
      (s) =>
        record(s) &&
        typeof s.id === 'string' &&
        typeof s.name === 'string' &&
        typeof s.file === 'string' &&
        typeof s.target === 'string' &&
        strings(s.usedBy) &&
        strings(s.bots) &&
        strings(s.secrets),
    ) &&
    Array.isArray(value.approved) &&
    value.approved.every((s) => record(s) && typeof s.name === 'string') &&
    typeof value.approvedError === 'string' &&
    Array.isArray(value.warnings) &&
    value.warnings.every(
      (w) => record(w) && typeof w.file === 'string' && strings(w.keys),
    ) &&
    Array.isArray(value.notes) &&
    strings(value.files) &&
    typeof value.checking === 'string' &&
    typeof value.readAt === 'string' &&
    Array.isArray(value.bots) &&
    value.bots.every(
      (b) =>
        record(b) &&
        typeof b.id === 'string' &&
        typeof b.name === 'string' &&
        strings(b.servers) &&
        strings(b.missing) &&
        Array.isArray(b.checked),
    ) &&
    orcaStatus(value.orca)
  );
}
function backupRun(value: unknown): boolean {
  return (
    record(value) &&
    ['manual', 'daily'].includes(String(value.trigger)) &&
    [
      'startedAt',
      'finishedAt',
      'commit',
      'pushMessage',
      'error',
      'lastReachedAt',
    ].every((key) => typeof value[key] === 'string') &&
    [
      'bots',
      'copied',
      'unchanged',
      'removed',
      'skippedTotal',
      'committedFiles',
    ].every((key) => Number.isSafeInteger(value[key])) &&
    ['pushed', 'refused', 'failed', 'nothing', 'skipped'].includes(
      String(value.push),
    ) &&
    (value.confirm === undefined ||
      (record(value.confirm) &&
        typeof value.confirm.id === 'string' &&
        ['remove', 'restart'].includes(String(value.confirm.kind)) &&
        Array.isArray(value.confirm.files) &&
        value.confirm.files.every((f) => typeof f === 'string') &&
        Number.isSafeInteger(value.confirm.total) &&
        (value.confirm.lines === undefined ||
          (Array.isArray(value.confirm.lines) &&
            value.confirm.lines.every(
              (l) =>
                record(l) &&
                typeof l.file === 'string' &&
                Array.isArray(l.lines) &&
                l.lines.every((line) => typeof line === 'string') &&
                Number.isSafeInteger(l.total),
            ))))) &&
    Array.isArray(value.skipped) &&
    value.skipped.every(
      (s) =>
        record(s) &&
        typeof s.path === 'string' &&
        typeof s.reason === 'string' &&
        (s.keptCopy === undefined || typeof s.keptCopy === 'boolean'),
    )
  );
}
function backup(value: Record<string, unknown>): boolean {
  return (
    typeof value.available === 'boolean' &&
    typeof value.reason === 'string' &&
    typeof value.folder === 'string' &&
    typeof value.botsFolder === 'string' &&
    typeof value.daily === 'boolean' &&
    typeof value.running === 'boolean' &&
    typeof value.nextRunAt === 'string' &&
    typeof value.problem === 'string' &&
    (value.uncommitted === null ||
      (record(value.uncommitted) &&
        Number.isSafeInteger(value.uncommitted.files) &&
        typeof value.uncommitted.since === 'string' &&
        typeof value.uncommitted.overdue === 'boolean' &&
        Array.isArray(value.uncommitted.commands) &&
        value.uncommitted.commands.every((c) => typeof c === 'string') &&
        Number.isSafeInteger(value.uncommitted.leftOutTotal) &&
        Array.isArray(value.uncommitted.leftOut) &&
        value.uncommitted.leftOut.every(
          (s) =>
            record(s) &&
            typeof s.path === 'string' &&
            typeof s.reason === 'string',
        ))) &&
    (value.lastRun === null || backupRun(value.lastRun)) &&
    record(value.target) &&
    [
      'repo',
      'branch',
      'defaultBranch',
      'signInAs',
      'account',
      'suggested',
    ].every(
      (key) =>
        typeof (value.target as Record<string, unknown>)[key] === 'string',
    ) &&
    typeof value.target.editable === 'boolean'
  );
}
function backupCheck(value: Record<string, unknown>): boolean {
  const maybe = (v: unknown) => v === null || typeof v === 'boolean';
  return (
    ['checkedAt', 'repo', 'account', 'message'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    typeof value.signedIn === 'boolean' &&
    maybe(value.repoFound) &&
    maybe(value.private) &&
    maybe(value.push)
  );
}
function scorecardFix(value: unknown): boolean {
  return (
    record(value) &&
    [
      'id',
      'at',
      'mistake',
      'cause',
      'item',
      'ruleRef',
      'rule',
      'draft',
      'appliedAt',
      'message',
    ].every((key) => typeof value[key] === 'string') &&
    record(value.bot) &&
    typeof value.applied === 'boolean'
  );
}
function scorecardWeek(value: unknown): boolean {
  return (
    record(value) &&
    ['id', 'start', 'end', 'frozenAt'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    typeof value.complete === 'boolean' &&
    typeof value.frozen === 'boolean'
  );
}
function weekMetrics(value: unknown): boolean {
  const rate = (v: unknown) => v === null || typeof v === 'number';
  return (
    record(value) &&
    [
      'done',
      'canceled',
      'opened',
      'needsYouTimes',
      'workerFailures',
      'rightFirstTimeCount',
      'proven',
      'redone',
      'mistakesLogged',
      'highSeverity',
    ].every((key) => Number.isSafeInteger(value[key])) &&
    typeof value.needsYouHours === 'number' &&
    rate(value.medianCycleHours) &&
    rate(value.rightFirstTime) &&
    rate(value.proofRate) &&
    rate(value.journalDone) &&
    Array.isArray(value.topCauses) &&
    value.topCauses.every(
      (c) =>
        record(c) &&
        typeof c.cause === 'string' &&
        Number.isSafeInteger(c.count) &&
        Array.isArray(c.examples),
    ) &&
    Array.isArray(value.doneItems) &&
    Array.isArray(value.unproven)
  );
}
function scorecard(value: Record<string, unknown>): boolean {
  return (
    scorecardWeek(value.week) &&
    scorecardWeek(value.previous) &&
    Array.isArray(value.rows) &&
    value.rows.every(
      (r) =>
        record(r) &&
        record(r.bot) &&
        typeof r.inOrca === 'boolean' &&
        botReadState(r) &&
        weekMetrics(r.week) &&
        weekMetrics(r.previous) &&
        record(r.readiness) &&
        (r.readiness.state === 'ready' || r.readiness.state === 'stabilize') &&
        Array.isArray(r.readiness.reasons),
    ) &&
    record(value.thresholds) &&
    Array.isArray(value.fixes) &&
    value.fixes.every(scorecardFix) &&
    Array.isArray(value.weeks) &&
    ['orcaCheckedAt', 'folder', 'draftsFolder', 'generatedAt'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    Array.isArray(value.problems)
  );
}
function suggestions(value: Record<string, unknown>): boolean {
  const strings = (v: Record<string, unknown>, keys: string[]) =>
    keys.every((key) => typeof v[key] === 'string');
  return (
    Array.isArray(value.suggestions) &&
    value.suggestions.every(
      (s) =>
        record(s) &&
        strings(s, ['key', 'topic', 'text', 'name', 'draft']) &&
        Array.isArray(s.variants) &&
        s.variants.every(
          (v) =>
            record(v) &&
            strings(v, ['key', 'topic']) &&
            Array.isArray(v.refs) &&
            v.refs.every((r) => typeof r === 'string'),
        ) &&
        (s.from === 'items' || s.from === 'plans') &&
        Array.isArray(s.sources) &&
        s.sources.every(
          (src) =>
            record(src) &&
            (src.kind === 'item' || src.kind === 'plan') &&
            strings(src, ['ref', 'title', 'owner', 'at', 'doneMeans']) &&
            Array.isArray(src.proofs) &&
            src.proofs.every(
              (p) => record(p) && strings(p, ['kind', 'ref', 'note']),
            ),
        ),
    ) &&
    Array.isArray(value.dismissed) &&
    value.dismissed.every(
      (d) => record(d) && strings(d, ['key', 'topic', 'at', 'until']),
    ) &&
    record(value.looked) &&
    ['items', 'plans', 'skills', 'days'].every((key) =>
      Number.isSafeInteger((value.looked as Record<string, unknown>)[key]),
    ) &&
    strings(value, ['draftsDir', 'orcaCheckedAt', 'generatedAt']) &&
    Array.isArray(value.problems) &&
    value.problems.every((p) => typeof p === 'string')
  );
}
function response(channel: keyof RequestMap, value: unknown): boolean {
  if (!record(value)) return false;
  if (
    channel === 'suggestions:list' ||
    channel === 'suggestions:dismiss' ||
    channel === 'suggestions:restore'
  )
    return suggestions(value);
  if (channel === 'suggestions:make')
    return (
      typeof value.name === 'string' &&
      typeof value.path === 'string' &&
      typeof value.created === 'boolean' &&
      typeof value.message === 'string'
    );
  if (
    channel === 'backup:get' ||
    channel === 'backup:run' ||
    channel === 'backup:confirm' ||
    channel === 'backup:set-target'
  )
    return backup(value);
  if (channel === 'backup:check') return backupCheck(value);
  if (channel === 'backup:sign-in')
    return ['account', 'restored', 'message'].every(
      (key) => typeof value[key] === 'string',
    );
  if (channel === 'scorecard:get') return scorecard(value);
  if (channel === 'scorecard:approve-fix') return scorecardFix(value);
  if (channel === 'scorecard:copy-message') return value.copied === true;
  if (channel === 'mistakes:list') return mistakes(value);
  if (channel === 'mistakes:log')
    return typeof value.id === 'string' && typeof value.duplicate === 'boolean';
  if (channel === 'mistakes:triage' || channel === 'mistakes:withdraw')
    return typeof value.id === 'string';
  if (channel === 'bots:list' || channel === 'bots:refresh') return bots(value);
  if (channel === 'bots:get') return botDetail(value);
  if (channel === 'catalog:list' || channel === 'catalog:refresh')
    return catalog(value);
  if (channel === 'catalog:get')
    return (
      typeof value.id === 'string' &&
      typeof value.path === 'string' &&
      typeof value.text === 'string' &&
      typeof value.truncated === 'boolean'
    );
  if (channel === 'mcp:list' || channel === 'mcp:check') return mcp(value);
  if (channel === 'app:renderer-ready') return value.ready === true;
  if (channel === 'app:get-info')
    return (
      typeof value.version === 'string' &&
      typeof value.dataDir === 'string' &&
      value.platform === 'win32'
    );
  if (channel.startsWith('updates:')) return update(value);
  if (channel === 'sessions:list')
    return (
      Array.isArray(value.sessions) &&
      value.sessions.every(
        (s) =>
          record(s) &&
          typeof s.id === 'string' &&
          typeof s.agent === 'string' &&
          typeof s.cwd === 'string' &&
          typeof s.workspace === 'string' &&
          typeof s.state === 'string' &&
          Array.isArray(s.todos) &&
          Array.isArray(s.notes),
      ) &&
      typeof value.readAt === 'string'
    );
  if (channel === 'state:get')
    return (
      Number.isSafeInteger(value.generation) &&
      record(value.state) &&
      Array.isArray(value.state.plans) &&
      Array.isArray(value.activity) &&
      Array.isArray(value.warnings) &&
      typeof value.error === 'string'
    );
  if (
    [
      'settings:get',
      'settings:set',
      'workspaces:edit',
      'workspaces:remove',
    ].includes(channel)
  )
    return settings(value);
  if (channel === 'workspaces:add')
    return (
      record(value.project) &&
      Array.isArray(value.repos) &&
      settings(value.settings)
    );
  if (channel.startsWith('tasks:'))
    return (
      Array.isArray(value.results) &&
      Number.isSafeInteger(value.moved) &&
      Number.isSafeInteger(value.failed) &&
      settings(value.settings)
    );
  if (channel === 'skills:diff')
    return (
      typeof value.path === 'string' &&
      Array.isArray(value.lines) &&
      typeof value.identical === 'boolean'
    );
  if (channel.startsWith('skills:')) return skills(value);
  if (channel === 'shell:pick')
    return value.cancelled === true || typeof value.path === 'string';
  if (channel === 'shell:cancel-pick')
    return typeof value.cancelled === 'boolean';
  if (channel.startsWith('shell:open-')) return value.opened === true;
  if (channel === 'plans:recycle') return value.recycled === true;
  if (channel === 'plans:mark-done' || channel === 'plans:set-status')
    return (
      markedPlan(value.plan) &&
      typeof value.changed === 'boolean' &&
      (value.undo === null ||
        (record(value.undo) &&
          typeof value.undo.token === 'string' &&
          typeof value.undo.expiresAt === 'string'))
    );
  if (channel === 'plans:undo-mark-done') return markedPlan(value.plan);
  if (channel === 'diagnostics:get') return typeof value.text === 'string';
  if (channel === 'diagnostics:copy') return value.copied === true;
  if (channel === 'diagnostics:dismiss-crash') return value.dismissed === true;
  if (channel === 'state:refresh') return typeof value.refreshedAt === 'string';
  return (
    Number.isSafeInteger(value.pid) &&
    (channel !== 'app:get-instance' || typeof value.version === 'string')
  );
}
export function parseResult<C extends keyof RequestMap>(
  channel: C,
  value: unknown,
): Result<ResponseMap[C]> {
  if (!json(value) || !record(value))
    throw new Error('Invalid response from Agent Ops.');
  if (
    value.ok === true &&
    Object.keys(value).length === 2 &&
    response(channel, value.value)
  )
    return value as unknown as Result<ResponseMap[C]>;
  if (
    value.ok === false &&
    Object.keys(value).length === 2 &&
    record(value.error) &&
    codes.includes(String(value.error.code)) &&
    typeof value.error.message === 'string' &&
    typeof value.error.retryable === 'boolean'
  )
    return value as unknown as Result<ResponseMap[C]>;
  throw new Error('Invalid response from Agent Ops.');
}
export function parseEvent<C extends keyof EventMap>(
  channel: C,
  value: unknown,
): EventMap[C] {
  if (!json(value) || !record(value))
    throw new Error('Invalid event from Agent Ops.');
  const valid =
    channel === 'settings:changed'
      ? settings(value)
      : channel === 'updates:changed'
        ? update(value)
        : channel === 'mistakes:changed'
          ? typeof value.at === 'string' && Object.keys(value).length === 1
          : channel === 'mcp:changed'
            ? typeof value.checking === 'boolean' &&
              Object.keys(value).length === 1
            : channel === 'backup:changed'
              ? typeof value.running === 'boolean' &&
                Object.keys(value).length === 1
              : channel === 'bots:changed'
                ? typeof value.checkedAt === 'string' &&
                  Object.keys(value).length === 1
                : channel === 'state:changed'
                  ? Number.isSafeInteger(value.generation) &&
                    Number(value.generation) >= 0 &&
                    Object.keys(value).length === 1
                  : (value.plan === null || typeof value.plan === 'string') &&
                    ['overview', 'plan', 'settings'].includes(
                      String(value.route),
                    ) &&
                    Object.keys(value).length === 2;
  if (!valid) throw new Error('Invalid event from Agent Ops.');
  return value as unknown as EventMap[C];
}

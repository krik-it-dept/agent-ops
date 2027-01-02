import { ServiceFault } from './errors';
import type { RequestMap } from '../../shared/contracts';
import {
  CARD_VIEWS,
  FOUND_BY,
  MISTAKE_CAUSES,
  PLAN_STATES,
  SEVERITIES,
} from '../../shared/contracts';

interface Rule<T> {
  read(value: unknown): T;
}
interface Optional<T> extends Rule<T> {
  optional: true;
}
type Value<R> = R extends Rule<infer T> ? T : never;
type Shape = Record<string, Rule<unknown>>;
type ObjectValue<S extends Shape> = {
  [K in keyof S as S[K] extends Optional<unknown> ? never : K]: Value<S[K]>;
} & {
  [K in keyof S as S[K] extends Optional<unknown> ? K : never]?: Value<S[K]>;
};
function invalid(): never {
  throw new ServiceFault('INVALID_REQUEST', 'This request is not valid.');
}
function record(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}
export function jsonValue(value: unknown, depth = 0): boolean {
  if (depth > 40) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value))
    return value.every((v: unknown) => jsonValue(v, depth + 1));
  return (
    record(value) &&
    Object.entries(value).every(
      ([key, v]) =>
        !['__proto__', 'prototype', 'constructor'].includes(key) &&
        jsonValue(v, depth + 1),
    )
  );
}
const text = (max = 32767, min = 1, pattern?: RegExp): Rule<string> => ({
  read: (v) =>
    typeof v === 'string' &&
    !v.includes('\0') &&
    Buffer.byteLength(v) >= min &&
    Buffer.byteLength(v) <= max &&
    (!pattern || pattern.test(v))
      ? v
      : invalid(),
});
const bool: Rule<boolean> = {
  read: (v) => (typeof v === 'boolean' ? v : invalid()),
};
const literal = <T extends string | boolean>(...values: T[]): Rule<T> => ({
  read: (v) => (values.includes(v as T) ? (v as T) : invalid()),
});
const integer: Rule<number> = {
  read: (v) =>
    Number.isSafeInteger(v) && Number(v) > 0 ? (v as number) : invalid(),
};
/** A whole number from 0 to max. */
const count = (max: number): Rule<number> => ({
  read: (v) =>
    Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= max
      ? (v as number)
      : invalid(),
});
const optional = <T>(rule: Rule<T>): Optional<T> => ({
  ...rule,
  optional: true,
});
const array = <T>(rule: Rule<T>): Rule<T[]> => ({
  read: (v) =>
    Array.isArray(v) ? v.map((item: unknown) => rule.read(item)) : invalid(),
});
function object<S extends Shape>(shape: S): Rule<ObjectValue<S>> {
  return {
    read(value) {
      if (
        !record(value) ||
        Object.keys(value).some((key) => !Object.hasOwn(shape, key))
      )
        invalid();
      const out: Record<string, unknown> = {};
      for (const [key, rule] of Object.entries(shape)) {
        if (!Object.hasOwn(value, key)) {
          if ('optional' in rule) continue;
          invalid();
        }
        out[key] = rule.read(value[key]);
      }
      return out as ObjectValue<S>;
    },
  };
}
function union<A, B>(a: Rule<A>, b: Rule<B>): Rule<A | B> {
  return {
    read(v) {
      try {
        return a.read(v);
      } catch {
        return b.read(v);
      }
    },
  };
}
const empty = object({});
const id = text(40, 1, /^[a-z0-9][a-z0-9-]{0,39}$/);
const key = text(1024);
/** A catalog item id: 16 hex characters of a real-path hash. */
const catalogId = text(16, 16, /^[0-9a-f]{16}$/);
const botId = text(
  36,
  36,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
);
const revision = text(64, 64, /^[a-f0-9]{64}$/);
const version = text(80, 1, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const target = {
  skillDir: optional(text()),
  instructionFile: optional(text(32767, 0)),
  label: optional(text(1024)),
  enabled: optional(bool),
};
const byId = object({ id });
const mistakeId = text(
  38,
  38,
  /^m-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
);
/** A suggestion key: folded words a-z separated by single spaces. */
const suggestionKey = text(200, 3, /^[a-z]+(?: [a-z]+)+$/);
/** A skill draft folder name; never a path. */
const skillName = text(
  64,
  1,
  /^(?!(?:con|prn|aux|nul|com\d|lpt\d)$)[a-z0-9](?:[a-z0-9]|-(?!-))*(?<!-)$/,
);
export const requestSchemas = {
  'app:renderer-ready': empty,
  'state:get': empty,
  'state:refresh': empty,
  'settings:get': empty,
  'settings:set': object({
    readOnlyTaskSources: optional(
      array(object({ path: text(1024), label: text(120) })),
    ),
    viewLayout: optional(
      object({
        view: literal(...CARD_VIEWS),
        layout: literal('cards', 'table'),
      }),
    ),
    notifications: optional(bool),
    setupComplete: optional(bool),
    startWithWindows: optional(bool),
    theme: optional(literal('system', 'light', 'dark')),
    textSize: optional(literal('small', 'default', 'large', 'larger')),
    shortcuts: optional(bool),
    claudeHooks: optional(bool),
    agentDataDir: optional(text(1024, 0)),
    readiness: optional(
      object({
        minDonePerWeek: optional(count(100)),
        rightFirstTime: optional(count(100)),
        proofRate: optional(count(100)),
        maxHighSeverity: optional(count(100)),
      }),
    ),
    tasksDir: optional(text()),
    allowInsideWorkspace: optional(bool),
    moveExisting: optional(bool),
  }),
  'workspaces:add': object({ path: text() }),
  'workspaces:edit': object({
    id,
    name: optional(text(480)),
    enabled: optional(bool),
  }),
  'workspaces:remove': byId,
  'tasks:move-legacy': object({ keys: optional(array(key)) }),
  'tasks:move-all': object({ from: text() }),
  'plans:recycle': object({ key, revision, confirm: literal(true) }),
  'plans:mark-done': object({ key, revision }),
  'plans:set-status': object({
    key,
    revision,
    status: literal(...PLAN_STATES),
  }),
  'plans:undo-mark-done': object({
    key,
    token: text(32, 32, /^[a-f0-9]{32}$/),
  }),
  'skills:list': empty,
  'skills:add': object({ ...target, skillDir: text() }),
  'skills:edit': object({ id, ...target }),
  'skills:remove-target': byId,
  'skills:diff': byId,
  'skills:install': byId,
  'skills:update': byId,
  'skills:replace': byId,
  'skills:keep': byId,
  'skills:remove-skill': byId,
  'skills:instructions-on': byId,
  'skills:instructions-off': byId,
  'shell:pick': object({
    requestId: text(64, 1, /^[a-zA-Z0-9_-]+$/),
    purpose: literal('workspace', 'skills', 'tasks', 'instruction-file'),
  }),
  'shell:cancel-pick': object({ requestId: text(64, 1, /^[a-zA-Z0-9_-]+$/) }),
  'shell:open-folder': union(
    union(
      object({ target: literal('data', 'logs', 'tasks') }),
      object({ target: literal('project'), id }),
    ),
    union(
      object({ target: literal('plan'), key }),
      object({ target: literal('catalog'), id: catalogId }),
    ),
  ),
  'shell:open-external': union(
    object({ target: literal('release'), version }),
    object({ target: literal('pull-request'), key, number: integer }),
  ),
  'diagnostics:get': empty,
  'diagnostics:copy': empty,
  'diagnostics:dismiss-crash': empty,
  'app:get-info': empty,
  'app:get-instance': empty,
  'app:open': object({ plan: optional(key) }),
  'updates:get': empty,
  'updates:check': empty,
  'updates:apply': object({ version }),
  'updates:skip': object({ version }),
  'sessions:list': empty,
  'bots:list': empty,
  'bots:get': object({ id: botId }),
  'bots:refresh': empty,
  'mistakes:list': empty,
  'mistakes:log': object({
    severity: literal(...SEVERITIES),
    cause: literal(...MISTAKE_CAUSES),
    what: text(4000),
    why: text(8000, 0),
    rule: text(4000, 0),
    bot: optional(text(480, 0)),
    item: optional(text(12, 0, /^#?(?:[1-9]\d{0,8})?$/)),
    afterDone: optional(bool),
    foundBy: optional(literal(...FOUND_BY)),
    ruleRef: optional(text(200, 0)),
  }),
  'mistakes:triage': object({
    id: mistakeId,
    cause: optional(literal(...MISTAKE_CAUSES)),
    severity: optional(literal(...SEVERITIES)),
    note: optional(text(4000, 0)),
  }),
  'mistakes:withdraw': object({
    id: mistakeId,
    note: optional(text(4000, 0)),
  }),
  'catalog:list': empty,
  'catalog:refresh': empty,
  'catalog:get': object({ id: catalogId }),
  'mcp:list': empty,
  'mcp:check': object({ id: botId }),
  'backup:get': empty,
  'backup:run': empty,
  'backup:confirm': object({ id: text(64, 64, /^[0-9a-f]{64}$/) }),
  'backup:set-target': object({
    repo: text(300, 0),
    branch: text(200, 0),
    signInAs: text(39, 0),
  }),
  'backup:sign-in': empty,
  'backup:check': empty,
  'scorecard:get': object({
    week: optional(text(8, 4, /^(?:this|last|\d{4}-W\d{2})$/)),
  }),
  'scorecard:approve-fix': object({
    mistake: mistakeId,
    ruleRef: text(200, 1),
    rule: text(4000, 1),
  }),
  'scorecard:copy-message': object({ id: mistakeId }),
  'suggestions:list': empty,
  'suggestions:dismiss': object({ key: suggestionKey }),
  'suggestions:restore': object({ key: suggestionKey }),
  'suggestions:make': object({ key: suggestionKey, name: skillName }),
} as const satisfies { [C in keyof RequestMap]: Rule<RequestMap[C]> };
export type Channel = keyof RequestMap;
export type Request<C extends Channel> = RequestMap[C];
export function parseRequest<C extends Channel>(
  channel: C,
  value: unknown,
): Request<C> {
  if (!jsonValue(value)) invalid();
  const max =
    channel === 'tasks:move-legacy'
      ? 1024 * 1024
      : ['updates:apply', 'updates:skip'].includes(channel)
        ? 1024
        : 8192;
  if (Buffer.byteLength(JSON.stringify(value)) > max) invalid();
  return requestSchemas[channel].read(value) as Request<C>;
}

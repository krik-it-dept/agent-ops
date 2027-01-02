// Turns the inputs (done items from the Orca cache, plans, catalog skills,
// proofs, dismissals and drafts) into suggestions. Pure: no file access.

import type {
  ProofView,
  Suggestion,
  SuggestionDismissal,
  SuggestionSource,
} from '../../../shared/contracts';
import { looksSecret } from '../mistakes/secrets';
import type { OrcaCache } from '../orca/cache';
import {
  activeDismissals,
  DISMISS_DAYS,
  groupUnits,
  isDismissed,
  matchingSkill,
  MAX_SUGGESTIONS,
  skillName,
  WINDOW_DAYS,
  type Dismissal,
  type KnownSkill,
  type Unit,
} from './group';

const DAY = 86_400_000;
/** Text taken into suggestions and drafts is cut to this. */
export const MAX_TEXT = 400;
/** Proofs shown per item. */
const MAX_PROOFS = 5;

/** A done item from the Orca cache. */
export interface DoneItem {
  uid: string;
  number: number;
  title: string;
  doneMeans: string;
  /** The Orca bot ID, or ''. */
  botId: string;
  bot: string;
  /** Epoch ms. */
  closedAt: number;
}
/** A plan from the Tasks folder, cut down to what grouping needs. */
export interface PlanInput {
  key: string;
  name: string;
  workspace: string;
  /** ISO time the plan file last changed. */
  mtime: string;
  steps: string[];
}
export interface SuggestionInputs {
  items: DoneItem[];
  plans: PlanInput[];
  skills: KnownSkill[];
  proofs: ProofView[];
  dismissals: Dismissal[];
  /** Skill names that already have a draft, and the draft's path. */
  drafts: Map<string, string>;
  now: Date;
}

/** One line, no control characters, cut to MAX_TEXT; text that looks like a secret is left out. */
export function clean(text: string, max = MAX_TEXT): string {
  const line = text
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (looksSecret(line)) return '(left out: it looks like a secret)';
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : line;
}

/** Done items closed in the last 30 days, across all bots, once each. */
export function doneItems(cache: OrcaCache, now: Date): DoneItem[] {
  const names = new Map(cache.bots.map((b) => [b.id, b.name]));
  const seen = new Set<string>();
  const out: DoneItem[] = [];
  for (const [botId, list] of Object.entries(cache.items))
    for (const item of Array.isArray(list) ? list : []) {
      if (item?.status !== 'done' || seen.has(item.uid)) continue;
      const closedAt = item.closedAt || item.updatedAt;
      if (!closedAt || now.getTime() - closedAt > WINDOW_DAYS * DAY) continue;
      seen.add(item.uid);
      out.push({
        uid: item.uid,
        number: item.number,
        title: item.title,
        doneMeans: item.doneMeans ?? '',
        botId,
        bot: names.get(botId) ?? '',
        closedAt,
      });
    }
  return out;
}

/** Plans changed in the last 30 days. */
export function recentPlans(plans: PlanInput[], now: Date): PlanInput[] {
  return plans.filter((p) => {
    const t = Date.parse(p.mtime);
    return Number.isFinite(t) && now.getTime() - t <= WINDOW_DAYS * DAY;
  });
}

const refList = (sources: SuggestionSource[]) => {
  const shown = sources.slice(0, 8).map((s) => s.ref);
  return sources.length > shown.length
    ? `${shown.join(', ')} and ${sources.length - shown.length} more`
    : shown.join(', ');
};

/** "Make a skill for: <topic> (seen 4 times: #101, #108, #115, #120)". */
export function suggestionText(
  topic: string,
  from: 'items' | 'plans',
  sources: SuggestionSource[],
): string {
  return from === 'items'
    ? `Make a skill for: ${topic} (seen ${sources.length} times: ${refList(sources)})`
    : `Make a skill for: ${topic} (seen in ${sources.length} plans: ${refList(sources)})`;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** A proof counts for an item only when it names the same bot: by Orca ID, else by name. */
function sameBot(bot: ProofView['bot'], item: DoneItem): boolean {
  if (bot.id && item.botId) return bot.id === item.botId;
  return (
    !!bot.name &&
    !!item.bot &&
    bot.name.trim().toLowerCase() === item.bot.trim().toLowerCase()
  );
}

export function buildSuggestions(input: SuggestionInputs): {
  suggestions: Suggestion[];
  dismissed: SuggestionDismissal[];
} {
  const active = activeDismissals(input.dismissals, input.now);
  const items = new Map(input.items.map((i) => [i.uid, i]));
  const plans = new Map(input.plans.map((p) => [p.key, p]));
  const proofsOf = new Map<string, ProofView[]>();
  for (const p of input.proofs) {
    const list = proofsOf.get(p.item) ?? [];
    list.push(p);
    proofsOf.set(p.item, list);
  }
  const itemUnits: Unit[] = input.items.map((i) => ({
    id: i.uid,
    ref: i.uid,
    text: i.title,
    at: i.closedAt,
  }));
  const planUnits: Unit[] = input.plans.flatMap((p) =>
    p.steps.map((text, index) => ({
      id: `${p.key}#${index}`,
      ref: p.key,
      text,
      at: Date.parse(p.mtime) || 0,
    })),
  );
  const source = (from: 'items' | 'plans', unit: Unit): SuggestionSource => {
    if (from === 'items') {
      const i = items.get(unit.ref)!;
      const ref = `#${i.number}`;
      return {
        kind: 'item',
        ref,
        title: clean(i.title),
        owner: clean(i.bot, 80),
        at: iso(i.closedAt),
        doneMeans: clean(i.doneMeans),
        proofs: (proofsOf.get(ref) ?? [])
          .filter((p) => sameBot(p.bot, i))
          .slice(0, MAX_PROOFS)
          .map((p) => ({
            kind: p.kind,
            ref: clean(p.ref),
            note: clean(p.note),
          })),
      };
    }
    const p = plans.get(unit.ref)!;
    return {
      kind: 'plan',
      ref: clean(p.name, 120),
      title: clean(unit.text),
      owner: clean(p.workspace, 80),
      at: iso(unit.at),
      doneMeans: '',
      proofs: [],
    };
  };
  const suggestions: Suggestion[] = [];
  const keys = new Set<string>();
  for (const [from, units] of [
    ['items', itemUnits],
    ['plans', planUnits],
  ] as const)
    // Skipped groups take no items, so the work under them can still group.
    for (const group of groupUnits(units, {
      skip: (key) =>
        keys.has(key) ||
        isDismissed(key, active) ||
        matchingSkill(key, input.skills) !== null,
    })) {
      keys.add(group.key);
      const sources = group.units.map((u) => source(from, u));
      const topic = clean(group.topic, 120);
      const name = skillName(group.key);
      suggestions.push({
        key: group.key,
        topic,
        from,
        sources,
        text: suggestionText(topic, from, sources),
        variants: group.variants.map((v) => ({
          key: v.key,
          topic: clean(v.topic, 120),
          refs: v.units.map((u) => source(from, u).ref),
        })),
        name,
        draft: input.drafts.get(name) ?? '',
      });
    }
  suggestions.sort(
    (a, b) => b.sources.length - a.sources.length || a.key.localeCompare(b.key),
  );
  return {
    suggestions: suggestions.slice(0, MAX_SUGGESTIONS),
    dismissed: active
      .map((d) => ({
        key: d.key,
        topic: d.topic,
        at: d.at,
        until: iso(Date.parse(d.at) + DISMISS_DAYS * DAY),
      }))
      .sort((a, b) => b.at.localeCompare(a.at)),
  };
}

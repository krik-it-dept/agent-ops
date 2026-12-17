// Finds repeated work: done items and plan steps whose titles share the same
// words. Everything here is pure, so the grouping is tested on synthetic data
// alone. The rule is deliberately rough (the plan accepts poor suggestions at
// first; the owner dismisses them):
//
// - A title becomes words. Matching uses folded words: accents off the same
//   way as the window's fold() (so "Báo cáo" and "Bao cao" match), lower case,
//   with numbers, one-letter, very long and a few filler words left out.
// - Neighbouring words make word pairs ("weekly sales", "sales report").
// - The word pair shared by the most different items (or plans) starts a
//   group. It grows into the longest phrase all of them share (at most 12
//   words), and an item joins only when that phrase covers at least a third
//   of its own pairs.
// - A smaller group with a longer phrase inside a bigger one ("send weekly
//   sales report march" inside "send weekly sales report") is a variant,
//   listed under the bigger group and counted with it. It is a suggestion of
//   its own only when it holds at least a quarter of the bigger group, or the
//   bigger phrase is generic (2 words or fewer); then it goes first.
// - A group the caller skips (a skill already covers it, or the owner
//   dismissed it) takes no items. Each item belongs to one group at most.
// - The topic is the phrase as most titles wrote it, whole ("SKU", "Báo cáo").

export const WINDOW_DAYS = 30;
export const MIN_GROUP = 3;
export const DISMISS_DAYS = 90;
export const MAX_SUGGESTIONS = 30;
/** An item joins a group when the group's phrase covers this share of its pairs. */
export const MIN_COVER = 1 / 3;
/** A topic phrase has at most this many words... */
export const MAX_PHRASE_WORDS = 12;
/** ...and its key at most this many characters (the IPC limit is 200 bytes). */
export const MAX_KEY_CHARS = 190;
/** Longer words are not words people repeat (hashes, run-together text). */
const MAX_WORD_CHARS = 40;

/** The window's fold(): accents off, đ → d, - and _ as spaces, lower case. */
export const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[-_]/g, ' ')
    .toLowerCase();

/** Filler words that say nothing about the work, English and Vietnamese (folded). */
const STOP = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'into',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'the',
  'this',
  'that',
  'to',
  'with',
  // Vietnamese: and, of, the (plural), those, with, for, is, one.
  'va',
  'cua',
  'cac',
  'nhung',
  'voi',
  'cho',
  'la',
  'mot',
]);

export interface Words {
  /** Folded words, used for matching. */
  folded: string[];
  /** The same words as written (original case and accents), for display. */
  raw: string[];
}

/** words splits a title into kept words; numbers, item refs and filler words go. */
export function words(title: string): Words {
  const folded: string[] = [];
  const raw: string[] = [];
  for (const word of title.split(/[^\p{L}\p{N}]+/u)) {
    if (!word || /\p{N}/u.test(word)) continue;
    // Keys stay plain a-z, so a dismissed topic or a skill name is always safe text.
    const f = fold(word).replace(/[^a-z]/g, '');
    if (f.length < 2 || f.length > MAX_WORD_CHARS || STOP.has(f)) continue;
    folded.push(f);
    raw.push(word.normalize('NFC'));
  }
  return { folded, raw };
}

/** Neighbouring word pairs, "a b". */
export function pairs(folded: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < folded.length; i++)
    out.push(`${folded[i]} ${folded[i + 1]}`);
  return out;
}

/** One title that can repeat: an item title, or one step of a plan. */
export interface Unit {
  /** Unique per unit. */
  id: string;
  /** What counts as "seen once": the item, or the plan the step is in. */
  ref: string;
  text: string;
  /** Newer units come first and break ties in the topic's written form. Epoch ms. */
  at: number;
}

export interface Variant {
  /** The longer shared phrase, folded. */
  key: string;
  /** The longer phrase as most of its members wrote it. */
  topic: string;
  /** Units of the group that use this variant, newest first. */
  units: Unit[];
}

export interface Group {
  /** The shared phrase, folded; also the key Dismiss stores. */
  key: string;
  /** The shared phrase as most members wrote it. */
  topic: string;
  /** One unit per ref, newest first. */
  units: Unit[];
  /**
   * Smaller groups inside this one with a longer phrase ("send weekly sales
   * report march"), listed under it rather than as suggestions of their own.
   */
  variants: Variant[];
}

export interface GroupOptions {
  /** Fewest different refs a group needs. */
  min?: number;
  /** Groups returned at most (after skipping). */
  max?: number;
  /** A group whose key this returns true for is left out and takes no items. */
  skip?: (key: string) => boolean;
}

interface Prepared {
  unit: Unit;
  w: Words;
  pairs: Set<string>;
}

interface Candidate {
  pair: string;
  /** Indexes into prepared, newest first, one per ref. */
  members: number[];
  /** Where the phrase starts in each member's words. */
  starts: number[];
  length: number;
  key: string;
}

/** Where the pair starts in the words, or -1. */
function at(folded: readonly string[], pair: string): number {
  const space = pair.indexOf(' ');
  const a = pair.slice(0, space);
  const b = pair.slice(space + 1);
  for (let i = 0; i + 1 < folded.length; i++)
    if (folded[i] === a && folded[i + 1] === b) return i;
  return -1;
}

/** The longest run of words around the pair that every member shares. */
function phrase(
  members: readonly Prepared[],
  pair: string,
): { starts: number[]; length: number } {
  const starts = members.map((m) => at(m.w.folded, pair));
  let length = 2;
  const same = (word: (m: Prepared, i: number) => string | undefined) => {
    const first = word(members[0]!, 0);
    if (first === undefined) return false;
    for (let i = 1; i < members.length; i++)
      if (word(members[i]!, i) !== first) return false;
    return true;
  };
  while (same((m, i) => m.w.folded[starts[i]! + length])) length++;
  while (
    same((m, i) => (starts[i]! > 0 ? m.w.folded[starts[i]! - 1] : undefined))
  ) {
    for (let i = 0; i < starts.length; i++) starts[i] = starts[i]! - 1;
    length++;
  }
  return { starts, length };
}

/**
 * The topic keeps the first 12 words of the shared phrase, fewer when the
 * key would pass the IPC limit. Joining is still judged on the whole phrase.
 */
function capped(first: Prepared, start: number, length: number): number {
  let n = Math.min(length, MAX_PHRASE_WORDS);
  const keyOf = (k: number) => first.w.folded.slice(start, start + k).join(' ');
  while (n > 2 && keyOf(n).length > MAX_KEY_CHARS) n--;
  return n;
}

/**
 * The phrase as most members wrote it, whole (so accents and case never mix
 * between words); ties go to a form with accents, then the newest.
 */
function displayTopic(prepared: readonly Prepared[], c: Candidate): string {
  const counts = new Map<string, number>();
  c.members.forEach((m, i) => {
    const raw = prepared[m]!.w.raw.slice(c.starts[i]!, c.starts[i]! + c.length);
    if (raw.length === c.length) {
      const text = raw.join(' ');
      counts.set(text, (counts.get(text) ?? 0) + 1);
    }
  });
  let best = '';
  let bestScore = -1;
  // Map order is first-seen order, which is newest first.
  for (const [text, n] of counts) {
    const accented = fold(text) !== text.toLowerCase() ? 1 : 0;
    const score = n * 2 + accented;
    if (score > bestScore) {
      best = text;
      bestScore = score;
    }
  }
  return best;
}

/**
 * A split-off: a group with a longer phrase whose members are mostly
 * (two thirds) inside a bigger group's members.
 */
function inside(sub: Candidate, base: Candidate, members: Set<number>) {
  if (sub === base || sub.length <= base.length) return false;
  if (sub.members.length >= base.members.length) return false;
  let shared = 0;
  for (const m of sub.members) if (members.has(m)) shared++;
  return shared * 3 >= sub.members.length * 2;
}

/**
 * A split-off stands as its own suggestion only when it holds at least a
 * quarter of the bigger group, or the bigger group's phrase is generic (2
 * words or fewer). Otherwise it is a variant listed under the bigger group.
 */
const standsAlone = (sub: Candidate, base: Candidate) =>
  sub.members.length * 4 >= base.members.length || base.length <= 2;

/** a goes before b: more refs, then a longer phrase, then the key in alphabetical order. */
const better = (a: Candidate, b: Candidate) =>
  a.members.length !== b.members.length
    ? a.members.length > b.members.length
    : a.length !== b.length
      ? a.length > b.length
      : a.key < b.key;

/**
 * groupUnits finds groups of at least `min` different refs that share a
 * phrase. Deterministic for the same input.
 */
export function groupUnits(
  units: readonly Unit[],
  options: GroupOptions = {},
): Group[] {
  const min = options.min ?? MIN_GROUP;
  const max = options.max ?? MAX_SUGGESTIONS;
  // Newest first once, so every list built below is already in that order.
  const prepared: Prepared[] = [...units]
    .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((unit) => {
      const w = words(unit.text);
      return { unit, w, pairs: new Set(pairs(w.folded)) };
    });
  const used = new Uint8Array(prepared.length);
  /** Pairs whose group was skipped; they never start a group again. */
  const rejected = new Set<string>();
  const groups: Group[] = [];
  // Pair → every unit holding it, newest first. Built once; only pairs held
  // by at least `min` different refs can ever start a group.
  const holders = new Map<string, number[]>();
  for (let i = 0; i < prepared.length; i++)
    for (const pair of prepared[i]!.pairs) {
      const list = holders.get(pair);
      if (list) list.push(i);
      else holders.set(pair, [i]);
    }
  for (const [pair, list] of holders)
    if (new Set(list.map((i) => prepared[i]!.unit.ref)).size < min)
      holders.delete(pair);
  /** The pair's group from the unused units, or null; recomputed only when its units change. */
  const evaluate = (pair: string): Candidate | null => {
    const seen = new Set<string>();
    const firsts: number[] = [];
    for (const i of holders.get(pair) ?? []) {
      if (used[i]) continue;
      const ref = prepared[i]!.unit.ref;
      if (seen.has(ref)) continue;
      seen.add(ref);
      firsts.push(i);
    }
    if (firsts.length < min) return null;
    let members = firsts;
    let shape = phrase(
      members.map((i) => prepared[i]!),
      pair,
    );
    const keyPairs = pairs(
      prepared[members[0]!]!.w.folded.slice(
        shape.starts[0],
        shape.starts[0]! + shape.length,
      ),
    );
    // Members whose own pairs are mostly something else do not join.
    const joined = members.filter((i) => {
      const own = prepared[i]!.pairs;
      let shared = 0;
      for (const k of keyPairs) if (own.has(k)) shared++;
      return shared / Math.max(1, own.size) >= MIN_COVER;
    });
    if (joined.length < min) return null;
    if (joined.length !== members.length) {
      members = joined;
      // Fewer members may share a longer phrase.
      shape = phrase(
        members.map((i) => prepared[i]!),
        pair,
      );
    }
    const first = prepared[members[0]!]!;
    const length = capped(first, shape.starts[0]!, shape.length);
    return {
      pair,
      members,
      starts: shape.starts,
      length,
      key: first.w.folded
        .slice(shape.starts[0], shape.starts[0]! + length)
        .join(' '),
    };
  };
  const cache = new Map<string, Candidate | null>();
  for (const pair of holders.keys()) cache.set(pair, evaluate(pair));
  while (groups.length < max) {
    const candidates: Candidate[] = [];
    for (const c of cache.values())
      if (c && !rejected.has(c.pair)) candidates.push(c);
    /** Split-offs inside base that are not shown on their own. */
    const variantsOf = (base: Candidate): Candidate[] => {
      const members = new Set(base.members);
      return candidates.filter(
        (c) =>
          !rejected.has(c.pair) &&
          inside(c, base, members) &&
          !standsAlone(c, base),
      );
    };
    let chosen: Candidate | null = null;
    for (;;) {
      let top: Candidate | null = null;
      for (const c of candidates)
        if (!rejected.has(c.pair) && (!top || better(c, top))) top = c;
      if (!top) break;
      let best: Candidate = top;
      // Specific work that is a big share of a group, or sits under a
      // generic phrase, goes first as its own suggestion, unless another
      // group with a specific phrase would list it as a variant: then that
      // group goes first.
      const visited = new Set<Candidate>([best]);
      for (;;) {
        const members = new Set(best.members);
        let sub: Candidate | null = null;
        for (const c of candidates)
          if (
            !rejected.has(c.pair) &&
            inside(c, best, members) &&
            standsAlone(c, best) &&
            (!sub || better(c, sub))
          )
            sub = c;
        if (!sub) break;
        const subMembers = new Set(sub.members);
        let home: Candidate | null = null;
        for (const c of candidates)
          if (
            c !== best &&
            !rejected.has(c.pair) &&
            sub.length > c.length &&
            c.members.length > sub.members.length &&
            !standsAlone(sub, c) &&
            (!home || better(c, home)) &&
            c.members.some((m) => subMembers.has(m)) &&
            inside(sub, c, new Set(c.members))
          )
            home = c;
        const next: Candidate = home ?? sub;
        if (visited.has(next)) break;
        visited.add(next);
        best = next;
      }
      if (options.skip?.(best.key)) {
        // A dismissed or covered group hides its variants too; its items
        // stay free for other work.
        for (const v of variantsOf(best)) rejected.add(v.pair);
        rejected.add(best.pair);
        continue;
      }
      chosen = best;
      break;
    }
    if (!chosen) break;
    // Variants: each member of the group under at most one, biggest first.
    const variants: Variant[] = [];
    const taken = new Set<number>();
    const members = new Set(chosen.members);
    for (const v of variantsOf(chosen).sort((a, b) =>
      better(a, b) ? -1 : better(b, a) ? 1 : 0,
    )) {
      if (options.skip?.(v.key)) continue;
      const keep = v.members
        .map((m, i) => ({ m, start: v.starts[i]! }))
        .filter(({ m }) => members.has(m) && !taken.has(m));
      if (keep.length < min) continue;
      for (const { m } of keep) taken.add(m);
      const shown: Candidate = {
        ...v,
        members: keep.map((k) => k.m),
        starts: keep.map((k) => k.start),
      };
      variants.push({
        key: v.key,
        topic: displayTopic(prepared, shown),
        units: shown.members.map((m) => prepared[m]!.unit),
      });
    }
    const refs = new Set(chosen.members.map((m) => prepared[m]!.unit.ref));
    // Every unit of a joined ref that holds the pair is used, also older
    // duplicates; the pairs those units hold are evaluated again.
    const dirty = new Set<string>();
    for (const i of holders.get(chosen.pair) ?? [])
      if (!used[i] && refs.has(prepared[i]!.unit.ref)) {
        used[i] = 1;
        for (const pair of prepared[i]!.pairs)
          if (holders.has(pair)) dirty.add(pair);
      }
    for (const pair of dirty) cache.set(pair, evaluate(pair));
    groups.push({
      key: chosen.key,
      topic: displayTopic(prepared, chosen),
      units: chosen.members.map((m) => prepared[m]!.unit),
      variants,
    });
  }
  return groups;
}

/** A skill as the catalog lists it. */
export interface KnownSkill {
  name: string;
  description: string;
}

/**
 * matchingSkill names a skill that already covers the topic: its name
 * shares a word pair with the topic, every word of a name of 2 or more words
 * is in the topic, or its description holds at least half of the topic's
 * word pairs. A one-word name ("report") alone hides nothing.
 */
export function matchingSkill(
  key: string,
  skills: readonly KnownSkill[],
): string | null {
  const topic = key.split(' ').filter(Boolean);
  const topicPairs = pairs(topic);
  const topicSet = new Set(topic);
  for (const skill of skills) {
    const name = words(skill.name).folded;
    const namePairs = new Set(pairs(name));
    if (topicPairs.some((p) => namePairs.has(p))) return skill.name;
    if (name.length > 1 && name.every((w) => topicSet.has(w)))
      return skill.name;
    const description = new Set(pairs(words(skill.description).folded));
    const hits = topicPairs.filter((p) => description.has(p)).length;
    if (topicPairs.length && hits * 2 >= topicPairs.length) return skill.name;
  }
  return null;
}

/** A dismissed topic: hidden until `at` plus 90 days. */
export interface Dismissal {
  key: string;
  topic: string;
  at: string;
}

/** Dismissals still in force at `now`. */
export function activeDismissals(
  list: readonly Dismissal[],
  now: Date,
): Dismissal[] {
  const limit = DISMISS_DAYS * 86_400_000;
  return list.filter((d) => {
    const t = Date.parse(d.at);
    return (
      Number.isFinite(t) &&
      now.getTime() - t < limit &&
      t <= now.getTime() + 60_000
    );
  });
}

/**
 * isDismissed: the topic, or a longer or shorter form of it (one holds the
 * other's words in order), was dismissed in the last 90 days.
 */
export function isDismissed(
  key: string,
  active: readonly Dismissal[],
): boolean {
  const padded = ` ${key} `;
  return active.some(
    (d) => padded.includes(` ${d.key} `) || ` ${d.key} `.includes(padded),
  );
}

/** A skill folder name: folded words joined by -, letters and digits only, at most 64. */
export function skillName(topic: string): string {
  const name = fold(topic)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  return name || 'repeated-work';
}

/** Names Windows reserves for devices, refused as folder names. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** validSkillName: what a draft folder may be called; nothing else is ever joined to a path. */
export function validSkillName(name: string): boolean {
  return (
    /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(name) &&
    !name.includes('--') &&
    !RESERVED.test(name)
  );
}

import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProofView } from '../../../shared/contracts';
import { junction, put, tempDir } from '../../lib/safe-io/test-helpers';
import { emptyCache, saveCache, type OrcaCache } from '../orca/cache';
import type { CliItem } from '../orca/cli';
import {
  buildSuggestions,
  clean,
  doneItems,
  type DoneItem,
  type PlanInput,
  type SuggestionInputs,
} from './build';
import { runSuggestions } from './command';
import {
  activeDismissals,
  groupUnits,
  isDismissed,
  matchingSkill,
  MAX_KEY_CHARS,
  MAX_SUGGESTIONS,
  pairs,
  skillName,
  validSkillName,
  words,
} from './group';
import { SuggestionsService } from './service';
import { dismiss, readDismissals, writeDraft } from './store';

const NOW = new Date('2026-12-16T10:00:00Z');
const DAY = 86_400_000;
const daysAgo = (n: number) => NOW.getTime() - n * DAY;

let uid = 0;
function item(number: number, title: string, over: Partial<DoneItem> = {}) {
  return {
    uid: `u${++uid}`,
    number,
    title,
    doneMeans: '',
    botId: 'b',
    bot: 'Sample bot',
    closedAt: daysAgo(number % 20),
    ...over,
  } satisfies DoneItem;
}
function inputs(over: Partial<SuggestionInputs> = {}): SuggestionInputs {
  return {
    items: [],
    plans: [],
    skills: [],
    proofs: [],
    dismissals: [],
    drafts: new Map(),
    now: NOW,
    ...over,
  };
}
const SALES = [
  item(101, 'Weekly sales report for store A'),
  item(108, 'Weekly sales report - March'),
  item(115, 'Send the weekly sales report'),
];

describe('words and pairs', () => {
  it('folds Vietnamese accents like the window fold() and drops numbers and filler words', () => {
    expect(words('Báo cáo kiểm thử tuần 50 của Đội #12').folded).toEqual([
      'bao',
      'cao',
      'kiem',
      'thu',
      'tuan',
      'doi',
    ]);
    expect(words('Báo cáo SKU').raw).toEqual(['Báo', 'cáo', 'SKU']);
    expect(pairs(words('Fix the login page').folded)).toEqual([
      'fix login',
      'login page',
    ]);
  });
});

describe('grouping', () => {
  it('3 similar done items give one suggestion with their numbers', () => {
    const { suggestions } = buildSuggestions(inputs({ items: SALES }));
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      key: 'weekly sales report',
      topic: 'Weekly sales report',
      from: 'items',
      name: 'weekly-sales-report',
    });
    expect(suggestions[0]!.sources.map((s) => s.ref).sort()).toEqual([
      '#101',
      '#108',
      '#115',
    ]);
    expect(suggestions[0]!.text).toMatch(
      /^Make a skill for: Weekly sales report \(seen 3 times: #\d+, #\d+, #\d+\)$/,
    );
  });

  it('2 similar items do not', () => {
    expect(
      buildSuggestions(inputs({ items: SALES.slice(0, 2) })).suggestions,
    ).toEqual([]);
  });

  it('counts an item once even when two copies are listed', () => {
    const copy = { ...SALES[0]! };
    expect(
      buildSuggestions(inputs({ items: [...SALES.slice(0, 2), copy] }))
        .suggestions,
    ).toEqual([]);
  });

  it('groups Vietnamese titles with and without accents and shows the accented topic', () => {
    const { suggestions } = buildSuggestions(
      inputs({
        items: [
          item(201, 'Báo cáo kiểm thử tuần', { closedAt: daysAgo(1) }),
          item(202, 'Bao cao kiem thu tuan 50', { closedAt: daysAgo(3) }),
          item(203, 'Làm báo cáo kiểm thử tuần cho nhóm', {
            closedAt: daysAgo(5),
          }),
        ],
      }),
    );
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.key).toBe('bao cao kiem thu tuan');
    expect(suggestions[0]!.topic).toBe('Báo cáo kiểm thử tuần');
    expect(suggestions[0]!.name).toBe('bao-cao-kiem-thu-tuan');
  });

  it('keeps unrelated titles apart and long titles that only share a pair out', () => {
    const groups = groupUnits(
      [
        'Deploy the dashboard to staging',
        'Deploy dashboard to staging again',
        'Deploy dashboard staging',
        'Write release notes',
        'Agent Ops phase today overview with bots stuck needs you list',
      ].map((text, i) => ({ id: `${i}`, ref: `${i}`, text, at: i })),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.key).toBe('deploy dashboard staging');
    expect(groups[0]!.units).toHaveLength(3);
  });

  it('picks the pair most items share and puts each item in one suggestion only', () => {
    const { suggestions } = buildSuggestions(
      inputs({
        items: [
          ...SALES,
          item(120, 'Sales report check'),
          item(130, 'Rotate backup keys'),
          item(131, 'Rotate backup keys on server'),
          item(132, 'rotate BACKUP keys'),
        ],
      }),
    );
    // "sales report" is generic (2 words), so the specific group stands alone.
    expect(suggestions.map((s) => [s.key, s.sources.length])).toEqual([
      ['rotate backup keys', 3],
      ['weekly sales report', 3],
    ]);
  });

  it('only looks at done items closed in the last 30 days, across bots', () => {
    const base: CliItem = {
      uid: '',
      number: 0,
      title: 'Weekly sales report',
      status: 'done',
      doneMeans: '',
      question: null,
      wait: null,
      links: [],
      lastEventId: null,
      createdAt: 0,
      updatedAt: 0,
      closedAt: 0,
    };
    const cache: OrcaCache = {
      ...emptyCache(),
      bots: [
        { id: 'a', name: 'Alpha', agent: 'claude', paused: false },
        { id: 'b', name: 'Beta', agent: 'codex', paused: false },
      ],
      items: {
        a: [
          { ...base, uid: 'x1', number: 1, closedAt: daysAgo(2) },
          { ...base, uid: 'x2', number: 2, closedAt: daysAgo(40) },
          { ...base, uid: 'x3', number: 3, status: 'in_progress' },
        ],
        b: [
          { ...base, uid: 'x4', number: 4, closedAt: daysAgo(29) },
          { ...base, uid: 'x1', number: 1, closedAt: daysAgo(2) },
        ],
      },
    };
    expect(doneItems(cache, NOW).map((i) => [i.number, i.bot])).toEqual([
      [1, 'Alpha'],
      [4, 'Beta'],
    ]);
  });

  it('groups plans by similar steps and names the plans', () => {
    const plan = (name: string, steps: string[]): PlanInput => ({
      key: `tasks/ws/${name}`,
      name,
      workspace: 'ws',
      mtime: new Date(daysAgo(2)).toISOString(),
      steps,
    });
    const { suggestions } = buildSuggestions(
      inputs({
        plans: [
          plan('alpha', [
            'Write the code',
            'Build the installer and smoke test it',
          ]),
          plan('beta', ['Build installer and smoke test', 'Merge']),
          plan('gamma', ['Plan', 'Build the installer, smoke test']),
          plan('delta', ['Plan', 'Write the code']),
        ],
      }),
    );
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      key: 'build installer smoke test',
      from: 'plans',
    });
    expect(suggestions[0]!.text).toMatch(
      /^Make a skill for: Build installer smoke test \(seen in 3 plans: /,
    );
  });
});

describe('existing skills', () => {
  it('a matching skill in the catalog suppresses the suggestion', () => {
    for (const skill of [
      { name: 'weekly-sales-report', description: '' },
      { name: 'sales-report', description: '' },
      { name: 'reporting', description: 'Writes the weekly sales report.' },
    ])
      expect(
        buildSuggestions(inputs({ items: SALES, skills: [skill] })).suggestions,
      ).toEqual([]);
    expect(
      matchingSkill('weekly sales report', [
        { name: 'task-plan', description: 'Plans tasks.' },
      ]),
    ).toBeNull();
    expect(
      buildSuggestions(
        inputs({
          items: SALES,
          skills: [{ name: 'task-plan', description: 'Plans tasks.' }],
        }),
      ).suggestions,
    ).toHaveLength(1);
  });
});

describe('dismissals', () => {
  it('a dismissed topic stays hidden for 90 days, then comes back', () => {
    const at = (days: number) => new Date(daysAgo(days)).toISOString();
    const hidden = buildSuggestions(
      inputs({
        items: SALES,
        dismissals: [{ key: 'weekly sales report', topic: 'x', at: at(89) }],
      }),
    );
    expect(hidden.suggestions).toEqual([]);
    expect(hidden.dismissed).toHaveLength(1);
    expect(Date.parse(hidden.dismissed[0]!.until)).toBe(daysAgo(89) + 90 * DAY);
    const back = buildSuggestions(
      inputs({
        items: SALES,
        dismissals: [{ key: 'weekly sales report', topic: 'x', at: at(91) }],
      }),
    );
    expect(back.suggestions).toHaveLength(1);
    expect(back.dismissed).toEqual([]);
  });

  it('a longer or shorter form of a dismissed topic is hidden too', () => {
    const active = activeDismissals(
      [{ key: 'sales report', topic: '', at: NOW.toISOString() }],
      NOW,
    );
    expect(isDismissed('weekly sales report', active)).toBe(true);
    expect(isDismissed('report', active)).toBe(true);
    expect(isDismissed('presales reporting', active)).toBe(false);
  });

  it('dismiss stores the topic in the data folder and the list hides it', async () => {
    const data = tempDir();
    await dismiss(
      data,
      { key: 'weekly sales report', topic: 'weekly sales report' },
      NOW,
    );
    expect(readdirSync(data)).toEqual(['suggestions']);
    expect((await readDismissals(data)).topics).toEqual([
      {
        key: 'weekly sales report',
        topic: 'weekly sales report',
        at: NOW.toISOString(),
      },
    ]);
    await expect(
      dismiss(data, { key: '../../x', topic: '' }, NOW),
    ).rejects.toThrow('Not a suggestion');
  });
});

describe('skill names', () => {
  it('sanitises names and refuses paths and device names', () => {
    expect(skillName('Báo cáo / ../ kiểm-thử')).toBe('bao-cao-kiem-thu');
    expect(skillName('../..')).toBe('repeated-work');
    expect(skillName('x'.repeat(100))).toHaveLength(64);
    for (const bad of [
      '..',
      '../x',
      'a/b',
      'a\\b',
      'C:',
      'con',
      'NUL',
      'a--b',
      '-a',
      'a-',
      'A',
      '',
    ])
      expect(validSkillName(bad)).toBe(false);
    expect(validSkillName('weekly-sales-report')).toBe(true);
  });
});

describe('Make a skill', () => {
  function service(data: string, extra: { proofs?: ProofView[] } = {}) {
    return new SuggestionsService({
      dataDir: data,
      cache: async () => ({
        ...emptyCache(),
        checkedAt: NOW.toISOString(),
        bots: [{ id: 'b', name: 'Sample bot', agent: 'claude', paused: false }],
        items: {
          b: SALES.map((i, n) => ({
            uid: i.uid,
            number: i.number,
            title: i.title,
            status: 'done',
            doneMeans: n === 0 ? 'The report is in the shared folder' : '',
            question: null,
            wait: null,
            links: [],
            lastEventId: null,
            createdAt: 0,
            updatedAt: i.closedAt,
            closedAt: i.closedAt,
          })),
        },
      }),
      plans: async () => [],
      skills: async () => [],
      proofs: async () => extra.proofs ?? [],
      now: () => NOW,
    });
  }

  it('writes only inside the data folder and never overwrites a draft', async () => {
    const root = tempDir();
    const data = path.join(root, 'data');
    mkdirSync(data);
    const s = service(data, {
      proofs: [
        {
          id: 'p-1',
          at: NOW.toISOString(),
          kind: 'screenshot',
          item: '#101',
          ref: 'C:/proofs/report.png',
          note: 'the sent report',
          bot: { id: '', name: 'Sample bot' },
        },
      ],
    });
    const list = await s.list();
    expect(list.suggestions).toHaveLength(1);
    const made = await s.make({
      key: 'weekly sales report',
      name: 'weekly-sales-report',
    });
    const file = path.join(
      data,
      'drafts',
      'skills',
      'weekly-sales-report',
      'SKILL.md',
    );
    expect(made).toMatchObject({
      created: true,
      path: file,
      name: 'weekly-sales-report',
    });
    expect(readdirSync(root)).toEqual(['data']);
    expect(readdirSync(data)).toEqual(['drafts']);
    const text = readFileSync(file, 'utf8');
    expect(text).toMatch(/^---\nname: weekly-sales-report\n/);
    expect(text).toContain('# Weekly sales report');
    expect(text).toContain('- #101: Weekly sales report for store A');
    expect(text).toContain('- #101: The report is in the shared folder');
    expect(text).toContain(
      '- #101 screenshot: C:/proofs/report.png (the sent report)',
    );
    expect(made.message).toContain(file);
    expect(made.message).toContain(
      'agent-skills/skills/weekly-sales-report/SKILL.md',
    );
    // The list now points at the draft.
    expect((await s.list()).suggestions[0]!.draft).toBe(file);
    // A second Make a skill with the same name writes nothing.
    put(file, 'owner edits');
    const again = await s.make({
      key: 'weekly sales report',
      name: 'weekly-sales-report',
    });
    expect(again.created).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('owner edits');
  });

  it('refuses names that are paths and suggestions that are not shown', async () => {
    const data = tempDir();
    const s = service(data);
    for (const name of ['../evil', '..', 'a/b', 'C:\\x', 'con'])
      await expect(
        s.make({ key: 'weekly sales report', name }),
      ).rejects.toThrow('A skill name');
    await expect(s.make({ key: 'something else', name: 'x' })).rejects.toThrow(
      'no longer shown',
    );
    await expect(writeDraft(data, '../../evil', 'x')).rejects.toThrow(
      'A skill name',
    );
    expect(existsSync(path.join(data, 'drafts'))).toBe(false);
  });

  it('refuses a drafts folder that is a link out of the data folder', async () => {
    const root = tempDir();
    const data = path.join(root, 'data');
    const outside = path.join(root, 'outside');
    mkdirSync(data);
    mkdirSync(outside);
    if (!junction(path.join(data, 'drafts'), outside)) return;
    await expect(writeDraft(data, 'x', 'x')).rejects.toThrow('link');
    expect(readdirSync(outside)).toEqual([]);
  });

  it('dismiss through the service hides the topic', async () => {
    const data = tempDir();
    const s = service(data);
    const after = await s.dismiss({ key: 'weekly sales report' });
    expect(after.suggestions).toEqual([]);
    expect(after.dismissed.map((d) => d.key)).toEqual(['weekly sales report']);
    const back = await s.restore({ key: 'weekly sales report' });
    expect(back.suggestions).toHaveLength(1);
  });
});

describe('text cleaning', () => {
  it('keeps one line and leaves out text that looks like a secret', () => {
    expect(clean('a\nb\tc')).toBe('a b c');
    expect(clean('token ghp_abcdefghijklmnopqrstuvwxyz0123')).toBe(
      '(left out: it looks like a secret)',
    );
  });
});

describe('--suggestions', () => {
  async function setup() {
    const root = tempDir();
    const data = path.join(root, 'data');
    const home = path.join(root, 'home');
    mkdirSync(data);
    mkdirSync(home);
    await saveCache(data, {
      ...emptyCache(),
      checkedAt: NOW.toISOString(),
      bots: [{ id: 'b', name: 'Sample bot', agent: 'claude', paused: false }],
      items: {
        b: SALES.map((i) => ({
          uid: i.uid,
          number: i.number,
          title: i.title,
          status: 'done',
          doneMeans: '',
          question: null,
          wait: null,
          links: [],
          lastEventId: null,
          createdAt: 0,
          updatedAt: i.closedAt,
          closedAt: i.closedAt,
        })),
      },
    });
    return {
      data,
      home,
      context: {
        dataDir: data,
        agentDataDir: '',
        tasksDir: '',
        homeDir: home,
        env: {},
        now: () => NOW,
      },
    };
  }

  it('lists suggestions as text and JSON and writes nothing', async () => {
    const { data, context } = await setup();
    const before = readdirSync(data).sort();
    const text = await runSuggestions([], context);
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(
      /^1 skill suggestion\. Looked at 3 done items and 0 plans from the last 30 days, against 0 skills\.\n1\. Make a skill for: Weekly sales report \(seen 3 times: /,
    );
    const json = await runSuggestions(['--format', 'json'], context);
    expect(json.code).toBe(0);
    const parsed = JSON.parse(json.stdout) as {
      suggestions: { key: string }[];
    };
    expect(parsed.suggestions.map((s) => s.key)).toEqual([
      'weekly sales report',
    ]);
    expect((await runSuggestions(['--format=json'], context)).code).toBe(0);
    expect(readdirSync(data).sort()).toEqual(before);
  });

  it('a skill in the catalog hides the suggestion', async () => {
    const { home, context } = await setup();
    put(
      path.join(home, '.claude', 'skills', 'weekly-sales-report', 'SKILL.md'),
      '---\nname: weekly-sales-report\ndescription: Weekly sales report.\n---\n',
    );
    const out = await runSuggestions([], context);
    expect(out.stdout).toMatch(
      /^No skill suggestions\. Looked at 3 done items and 0 plans from the last 30 days, against 1 skill\./,
    );
  });

  it('refuses unknown options', async () => {
    const { context } = await setup();
    for (const args of [['--format', 'xml'], ['--bot', 'x'], ['--format']]) {
      const out = await runSuggestions(args, context);
      expect(out.code).toBe(1);
      expect(out.stderr).toMatch(/^Agent Ops suggestions: /);
    }
  });
});

/** Letters only, so the words survive (numbers are dropped from titles). */
const letters = (n: number) => {
  let s = '';
  do {
    s = String.fromCharCode(97 + (n % 26)) + s;
    n = Math.floor(n / 26);
  } while (n > 0);
  return s;
};

describe('review fixes', () => {
  it('skipped groups take no items and the cap counts only shown suggestions', () => {
    const items: DoneItem[] = [];
    const keys: string[] = [];
    for (let g = 0; g < 40; g++) {
      const title = `gq${letters(g)}x hq${letters(g)}y task`;
      keys.push(`gq${letters(g)}x hq${letters(g)}y task`);
      for (let k = 0; k < 3; k++) items.push(item(1000 + g * 3 + k, title));
    }
    const suppressed = [...keys].sort().slice(0, 5);
    const skills = suppressed.map((k) => ({
      name: k.split(' ').slice(0, 2).join('-'),
      description: '',
    }));
    const { suggestions } = buildSuggestions(inputs({ items, skills }));
    expect(suggestions).toHaveLength(MAX_SUGGESTIONS);
    for (const s of suggestions) expect(suppressed).not.toContain(s.key);
  });

  it('a dismissed topic frees its items for other work', () => {
    const { suggestions } = buildSuggestions(
      inputs({
        items: [
          item(1, 'Weekly sales report store'),
          item(2, 'Weekly sales report store'),
          item(3, 'Weekly sales report store'),
        ],
        dismissals: [
          {
            key: 'weekly sales report store',
            topic: '',
            at: NOW.toISOString(),
          },
        ],
      }),
    );
    expect(suggestions).toEqual([]);
  });

  it('a generic shared tail does not swallow specific work', () => {
    const units = [];
    for (let i = 0; i < 5000; i++)
      units.push({
        id: `u${i}`,
        ref: `u${i}`,
        text: `zz${letters(i)}a yy${letters(i)}b please review now`,
        at: i,
      });
    for (let i = 0; i < 3; i++) {
      units.push({
        id: `s${i}`,
        ref: `s${i}`,
        text: 'Weekly sales report please review now',
        at: i,
      });
      units.push({
        id: `r${i}`,
        ref: `r${i}`,
        text: 'Rotate backup keys please review now',
        at: i,
      });
    }
    // A 3-word tail is not generic: the specific work is listed under it.
    const groups = groupUnits(units);
    expect(groups.map((g) => g.key)).toEqual(['please review now']);
    expect(groups[0]!.variants.map((v) => [v.key, v.units.length])).toEqual([
      ['rotate backup keys please review now', 3],
      ['weekly sales report please review now', 3],
    ]);
    // A 2-word tail is generic: the specific work stands alone and goes first.
    const short = groupUnits(
      units.map((u) => ({ ...u, text: u.text.replace('please ', '') })),
    );
    expect(
      short
        .filter((g) => g.key !== 'review now')
        .map((g) => [g.key, g.units.length])
        .sort(),
    ).toEqual([
      ['rotate backup keys review now', 3],
      ['weekly sales report review now', 3],
    ]);
  });

  it('caps the topic at 12 words and the key under the IPC limit', () => {
    const long =
      'Update the quarterly inventory reconciliation spreadsheet with warehouse transfers returns damaged goods supplier credits and pending purchase orders before closing';
    const { suggestions } = buildSuggestions(
      inputs({ items: [item(1, long), item(2, long), item(3, long)] }),
    );
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.key.split(' ').length).toBeLessThanOrEqual(12);
    expect(suggestions[0]!.key.length).toBeLessThanOrEqual(MAX_KEY_CHARS);
    const wordy = Array.from(
      { length: 14 },
      (_, i) => `${letters(i)}${'q'.repeat(38)}`,
    ).join(' ');
    const huge = buildSuggestions(
      inputs({ items: [item(4, wordy), item(5, wordy), item(6, wordy)] }),
    );
    expect(huge.suggestions[0]!.key.length).toBeLessThanOrEqual(MAX_KEY_CHARS);
  });

  it('a one-word skill name does not hide every topic with that word', () => {
    expect(
      matchingSkill('weekly sales report', [
        { name: 'report', description: '' },
      ]),
    ).toBeNull();
    expect(
      matchingSkill('weekly sales report', [
        { name: 'sales-report', description: '' },
      ]),
    ).toBe('sales-report');
  });

  it('shows the most common written form of each word', () => {
    const { suggestions } = buildSuggestions(
      inputs({
        items: [
          item(1, 'Sync SKU stock to Shop.example'),
          item(2, 'sync sku stock to shop.example today'),
          item(3, 'Sync SKU stock to Shop.example again'),
        ],
      }),
    );
    expect(suggestions[0]!.topic).toBe('Sync SKU stock Shop example');
  });

  it('matches proofs by bot and item number', () => {
    const proof = (bot: { id: string; name: string }, ref: string) => ({
      id: `p-${ref}`,
      at: NOW.toISOString(),
      kind: 'test' as const,
      item: '#101',
      ref,
      note: '',
      bot,
    });
    const { suggestions } = buildSuggestions(
      inputs({
        items: SALES,
        proofs: [
          proof({ id: 'b', name: '' }, 'by-id'),
          proof({ id: '', name: 'sample BOT' }, 'by-name'),
          proof({ id: 'other', name: 'Sample bot' }, 'other-id'),
          proof({ id: '', name: 'Another bot' }, 'other-name'),
        ],
      }),
    );
    const src = suggestions[0]!.sources.find((s) => s.ref === '#101')!;
    expect(src.proofs.map((p) => p.ref)).toEqual(['by-id', 'by-name']);
  });

  it('keeps a .bad copy of a corrupt dismissal file before replacing it', async () => {
    const data = tempDir();
    const file = path.join(data, 'suggestions', 'dismissed.json');
    put(file, '{not json');
    expect(await readDismissals(data)).toEqual({ topics: [], corrupt: true });
    await dismiss(data, { key: 'weekly sales report', topic: 'x' }, NOW);
    const names = readdirSync(path.join(data, 'suggestions')).sort();
    expect(names).toEqual([
      'dismissed.json',
      'dismissed.json.20261216-100000.bad',
    ]);
    expect(
      readFileSync(path.join(data, 'suggestions', names[1]!), 'utf8'),
    ).toBe('{not json');
    expect((await readDismissals(data)).topics.map((d) => d.key)).toEqual([
      'weekly sales report',
    ]);
  });

  it('a secret in done-means or a proof never reaches the draft', async () => {
    const data = tempDir();
    const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
    const s = new SuggestionsService({
      dataDir: data,
      cache: async () => ({
        ...emptyCache(),
        bots: [{ id: 'b', name: 'Sample bot', agent: 'claude', paused: false }],
        items: {
          b: SALES.map((i) => ({
            uid: i.uid,
            number: i.number,
            title: i.title,
            status: 'done',
            doneMeans: `Pushed with token ${token}`,
            question: null,
            wait: null,
            links: [],
            lastEventId: null,
            createdAt: 0,
            updatedAt: i.closedAt,
            closedAt: i.closedAt,
          })),
        },
      }),
      plans: async () => [],
      skills: async () => [],
      proofs: async () => [
        {
          id: 'p-1',
          at: NOW.toISOString(),
          kind: 'live-url',
          item: '#101',
          ref: 'https://user:hunter2pass@example.test/x',
          note: `key sk-ant-api03-${'x'.repeat(24)}`,
          bot: { id: 'b', name: 'Sample bot' },
        },
      ],
      now: () => NOW,
    });
    const made = await s.make({
      key: 'weekly sales report',
      name: 'weekly-sales-report',
    });
    const text = readFileSync(made.path, 'utf8');
    expect(text).not.toContain(token);
    expect(text).not.toContain('hunter2pass');
    expect(text).not.toContain('sk-ant-');
    expect(text).toContain('(left out: it looks like a secret)');
    expect(made.message).not.toContain(token);
  });

  it('writes the draft whole and leaves no temporary file', async () => {
    const data = tempDir();
    const first = await writeDraft(data, 'sample-skill', 'one');
    expect(first.created).toBe(true);
    const again = await writeDraft(data, 'sample-skill', 'two');
    expect(again.created).toBe(false);
    const folder = path.join(data, 'drafts', 'skills', 'sample-skill');
    expect(readdirSync(folder)).toEqual(['SKILL.md']);
    expect(readFileSync(first.path, 'utf8')).toBe('one');
  });

  it('groups 8000 titles in about half a second', () => {
    const vocabulary = Array.from({ length: 600 }, (_, i) => `w${letters(i)}`);
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    const items: DoneItem[] = [];
    for (let i = 0; i < 8000; i++) {
      const n = 3 + (next() % 5);
      const title = Array.from(
        { length: n },
        () => vocabulary[next() % vocabulary.length],
      ).join(' ');
      items.push(item(10_000 + i, title, { closedAt: daysAgo(i % 29) }));
    }
    for (let i = 0; i < 40; i++)
      items.push(
        item(20_000 + i, `Weekly sales report store ${letters(i % 4)}x`),
      );
    const started = performance.now();
    const { suggestions } = buildSuggestions(inputs({ items }));
    const ms = performance.now() - started;
    expect(suggestions.length).toBeGreaterThan(0);
    // About 500 ms on a normal machine; the bound leaves room for a busy runner.
    expect(ms).toBeLessThan(1500);
  });
});

describe('variants', () => {
  const SUFFIXES = [
    'north',
    'south',
    'east',
    'west',
    'online',
    'retail',
    'wholesale',
    'export',
    'franchise',
    'outlet',
  ];
  /** The reviewer's example: one routine written with 10 different endings. */
  const routine = () =>
    Array.from({ length: 60 }, (_, i) =>
      item(5000 + i, `Send weekly sales report ${SUFFIXES[i % 10]}`, {
        closedAt: daysAgo(i % 25),
      }),
    );

  it('one routine with 10 endings is one suggestion with its variants', () => {
    const { suggestions } = buildSuggestions(inputs({ items: routine() }));
    expect(suggestions).toHaveLength(1);
    const s = suggestions[0]!;
    expect(s.key).toBe('send weekly sales report');
    expect(s.sources).toHaveLength(60);
    expect(s.variants).toHaveLength(10);
    for (const v of s.variants) {
      expect(v.key).toMatch(/^send weekly sales report [a-z]+$/);
      expect(v.refs).toHaveLength(6);
    }
    expect(s.text).toMatch(
      /^Make a skill for: Send weekly sales report \(seen 60 times: /,
    );
  });

  it('a split-off with a quarter of the group stands alone', () => {
    const items = [
      ...Array.from({ length: 6 }, (_, i) =>
        item(6000 + i, `Send weekly sales report ${SUFFIXES[i % 2]}`),
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        item(6100 + i, 'Send weekly sales report to accounting team'),
      ),
    ];
    const { suggestions } = buildSuggestions(inputs({ items }));
    expect(suggestions.map((s) => [s.key, s.sources.length])).toContainEqual([
      'send weekly sales report accounting team',
      4,
    ]);
  });

  it('dismissing the base hides its variants too', () => {
    const { suggestions } = buildSuggestions(
      inputs({
        items: routine(),
        dismissals: [
          { key: 'send weekly sales report', topic: '', at: NOW.toISOString() },
        ],
      }),
    );
    expect(suggestions).toEqual([]);
    // A skill covering the base hides them the same way.
    expect(
      buildSuggestions(
        inputs({
          items: routine(),
          skills: [{ name: 'weekly-sales-report', description: '' }],
        }),
      ).suggestions,
    ).toEqual([]);
  });

  it('in 3000 titles the 30 slots go to routines, not split-offs', () => {
    const items: DoneItem[] = [];
    for (let r = 0; r < 50; r++)
      for (let k = 0; k < 60; k++)
        items.push(
          item(
            10_000 + r * 60 + k,
            `tq${letters(r)}x jq${letters(r)}y kq${letters(r)}w ${letters(100 + (k % 15))}z`,
            { closedAt: daysAgo((r + k) % 25) },
          ),
        );
    const started = performance.now();
    const { suggestions } = buildSuggestions(inputs({ items }));
    expect(performance.now() - started).toBeLessThan(3000);
    expect(suggestions).toHaveLength(30);
    for (const s of suggestions) {
      expect(s.key.split(' ')).toHaveLength(3);
      expect(s.sources).toHaveLength(60);
      expect(s.variants).toHaveLength(15);
    }
  });

  it('shows the topic as most titles wrote it, whole', () => {
    const { suggestions } = buildSuggestions(
      inputs({
        items: [
          // Word by word this would read "Báo cao", which nobody wrote.
          item(1, 'Bao cao kiem thu', { closedAt: daysAgo(1) }),
          item(2, 'Bao cao kiem thu', { closedAt: daysAgo(2) }),
          item(3, 'Báo cáo kiểm thử', { closedAt: daysAgo(3) }),
          item(4, 'Báo cáo kiểm thử', { closedAt: daysAgo(4) }),
          item(5, 'BÁO cao kiểm thử', { closedAt: daysAgo(5) }),
        ],
      }),
    );
    expect(suggestions[0]!.topic).toBe('Báo cáo kiểm thử');
  });
});

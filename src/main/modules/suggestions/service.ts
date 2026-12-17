// Suggestions: repeated work that could become a skill. It reads the Orca
// cache, the plans, the catalog's skills and the proof log; the only files it
// writes are the dismissal list and skill drafts in the Agent Ops data folder.

import type {
  Plan,
  ProofView,
  SuggestionMakeRequest,
  SuggestionMakeResult,
  SuggestionsResponse,
} from '../../../shared/contracts';
import { loadCache, type OrcaCache } from '../orca/cache';
import {
  buildSuggestions,
  doneItems,
  recentPlans,
  type PlanInput,
} from './build';
import { botMessage, draftText } from './draft';
import { WINDOW_DAYS, validSkillName, type KnownSkill } from './group';
import {
  dismiss,
  readDismissals,
  type DismissalsFile,
  readDrafts,
  restore,
  skillDraftsDir,
  SuggestionError,
  writeDraft,
} from './store';

export interface SuggestionsServiceOptions {
  /** The Agent Ops data folder: the Orca cache is read and drafts are written here. */
  dataDir: string;
  /** Defaults to the Orca cache file in the data folder. */
  cache?: () => Promise<OrcaCache>;
  plans: () => Promise<PlanInput[]>;
  skills: () => Promise<KnownSkill[]>;
  proofs: () => Promise<ProofView[]>;
  now?: () => Date;
  log?: (category: string, error?: unknown) => void;
}

/** The plan fields grouping needs. */
export function planInputs(plans: readonly Plan[]): PlanInput[] {
  return plans.map((p) => ({
    key: [p.project, p.repo, p.name].filter(Boolean).join('/'),
    name: p.name,
    workspace: p.workspace || p.projectName,
    mtime: p.mtime,
    steps: p.steps.map((s) => s.text),
  }));
}

interface Inputs {
  now: Date;
  problems: string[];
  cache: OrcaCache | null;
  plans: PlanInput[];
  skills: KnownSkill[];
  proofs: ProofView[];
  dismissals: DismissalsFile;
  drafts: Map<string, string>;
}

export class SuggestionsService {
  constructor(private readonly o: SuggestionsServiceOptions) {}

  private now(): Date {
    return this.o.now?.() ?? new Date();
  }

  private async input<T>(
    read: () => Promise<T>,
    fallback: T,
    problem: string,
    problems: string[],
  ): Promise<T> {
    try {
      return await read();
    } catch (e) {
      this.o.log?.('Suggestions', e);
      problems.push(problem);
      return fallback;
    }
  }

  /** Reads every input once; Dismiss and Show again reuse it. */
  private async read(): Promise<Inputs> {
    const now = this.now();
    const problems: string[] = [];
    const [cache, plans, skills, proofs, dismissals, drafts] =
      await Promise.all([
        this.input(
          this.o.cache ?? (() => loadCache(this.o.dataDir)),
          null,
          'The Orca cache could not be read, so done items are left out.',
          problems,
        ),
        this.input(
          this.o.plans,
          [],
          'The plans could not be read, so plan steps are left out.',
          problems,
        ),
        this.input(
          this.o.skills,
          [],
          'The Rules & skills catalog could not be read, so existing skills do not hide suggestions.',
          problems,
        ),
        this.input(
          this.o.proofs,
          [],
          'The proof log could not be read.',
          problems,
        ),
        this.input(
          () => readDismissals(this.o.dataDir),
          { topics: [], corrupt: false },
          'The dismissed topics could not be read, so none are hidden.',
          problems,
        ),
        readDrafts(this.o.dataDir),
      ]);
    return { now, problems, cache, plans, skills, proofs, dismissals, drafts };
  }

  private build(input: Inputs): SuggestionsResponse {
    const { now, cache, skills } = input;
    const items = cache ? doneItems(cache, now) : [];
    const recent = recentPlans(input.plans, now);
    const built = buildSuggestions({
      items,
      plans: recent,
      skills,
      proofs: input.proofs,
      dismissals: input.dismissals.topics,
      drafts: input.drafts,
      now,
    });
    return {
      ...built,
      looked: {
        items: items.length,
        plans: recent.length,
        skills: skills.length,
        days: WINDOW_DAYS,
      },
      draftsDir: skillDraftsDir(this.o.dataDir),
      orcaCheckedAt: cache?.checkedAt ?? '',
      problems: input.dismissals.corrupt
        ? [
            ...input.problems,
            'The dismissed topics file could not be read, so none are hidden. The next Dismiss keeps a .bad copy of it and starts a new one.',
          ]
        : input.problems,
      generatedAt: now.toISOString(),
    };
  }

  async list(): Promise<SuggestionsResponse> {
    return this.build(await this.read());
  }

  private find(response: SuggestionsResponse, key: string) {
    const found = response.suggestions.find((s) => s.key === key);
    if (!found)
      throw new SuggestionError(
        'This suggestion is no longer shown. Read the suggestions again.',
      );
    return found;
  }

  /** Dismiss hides the topic for 90 days. */
  async dismiss({ key }: { key: string }): Promise<SuggestionsResponse> {
    const input = await this.read();
    const found = this.find(this.build(input), key);
    await dismiss(this.o.dataDir, found, input.now);
    return this.build({
      ...input,
      dismissals: await readDismissals(this.o.dataDir),
    });
  }

  /** Show again: removes a dismissal. */
  async restore({ key }: { key: string }): Promise<SuggestionsResponse> {
    const input = await this.read();
    await restore(this.o.dataDir, key, input.now);
    return this.build({
      ...input,
      dismissals: await readDismissals(this.o.dataDir),
    });
  }

  /** Make a skill: writes the draft unless one with that name exists. */
  async make(request: SuggestionMakeRequest): Promise<SuggestionMakeResult> {
    const name = request.name.trim();
    if (!validSkillName(name))
      throw new SuggestionError(
        'A skill name uses only a-z, 0-9 and single dashes, at most 64 characters.',
      );
    const input = await this.read();
    const found = this.find(this.build(input), request.key);
    const { path, created } = await writeDraft(
      this.o.dataDir,
      name,
      draftText(found, name, input.now),
    );
    return { name, path, created, message: botMessage(found, name, path) };
  }
}

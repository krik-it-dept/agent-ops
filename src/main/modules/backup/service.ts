// The daily backup of the one private repo. A run copies bot
// memory into agent-skills, commits agent-skills only and pushes only to a
// private GitHub repo. It runs when the owner presses "Back up now" and once
// a day while the app is open. The last run is kept in <data folder>/backup.

import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type {
  BackupRun,
  BackupSkip,
  BackupStatus,
  BackupTrigger,
} from '../../../shared/contracts/dto';
import type { GitRunner } from '../plans/git';
import { copyBotMemory, plainDirectory } from './copy';
import {
  BackupGit,
  commitAgentSkills,
  currentBranch,
  findRepo,
  problem,
  pushIfPrivate,
  type GhRunner,
} from './git';

export const DAY_MS = 24 * 60 * 60 * 1000;
/** How often the daily timer looks whether a run is due. */
export const CHECK_MS = 30 * 60 * 1000;
/** The first daily check waits so startup stays quick. */
export const FIRST_CHECK_MS = 2 * 60 * 1000;
/** Skipped files kept in the report; the total is always counted. */
export const MAX_SKIPPED = 500;
export const BACKUP_DIR_NAME = 'backup';
const LAST_RUN = 'last-run.json';
/** An empty folder given to git as core.hooksPath, so no repository hook runs. */
const NO_HOOKS = 'no-hooks';
/** A failed run is tried again at the next check after this long. */
export const RETRY_MS = 25 * 60 * 1000;

/** A run that stopped early or whose push failed; the daily run tries again soon. */
const failed = (run: BackupRun) => !!run.error || run.push === 'failed';

export interface BackupServiceOptions {
  dataDir: string;
  /** The Agent data folder setting (the agent-skills folder), or ''. */
  agentSkillsDir(): string;
  /** The folder holding the bot folders (~/.orca/bots), or ''. */
  botsDir(): string;
  /** null: backup is off in this build (development, tests, smoke). */
  git: GitRunner | null;
  gh: GhRunner | null;
  /** Run once a day while the app is open. */
  daily: boolean;
  changed?(event: { running: boolean }): void;
  now?(): Date;
  log?(category: string, error?: unknown): void;
}

function validRun(value: unknown): value is BackupRun {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    ['startedAt', 'finishedAt', 'commit', 'pushMessage', 'error'].every(
      (k) => typeof r[k] === 'string',
    ) &&
    [
      'bots',
      'copied',
      'unchanged',
      'removed',
      'committedFiles',
      'skippedTotal',
    ].every((k) => Number.isSafeInteger(r[k])) &&
    (r.trigger === 'manual' || r.trigger === 'daily') &&
    typeof r.push === 'string' &&
    Array.isArray(r.skipped) &&
    r.skipped.every(
      (s: unknown) =>
        !!s &&
        typeof (s as BackupSkip).path === 'string' &&
        typeof (s as BackupSkip).reason === 'string',
    )
  );
}

export class BackupService {
  private last: BackupRun | null = null;
  private loaded = false;
  private running: Promise<BackupRun> | null = null;
  private abort: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private paused = false;

  constructor(private readonly o: BackupServiceOptions) {}

  private now(): Date {
    return this.o.now?.() ?? new Date();
  }

  private get file(): string {
    return join(this.o.dataDir, BACKUP_DIR_NAME, LAST_RUN);
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const value: unknown = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (validRun(value)) this.last = value;
    } catch {
      this.last = null;
    }
  }

  private async save(run: BackupRun): Promise<void> {
    const folder = join(this.o.dataDir, BACKUP_DIR_NAME);
    await fs.mkdir(folder, { recursive: true });
    const temporary = join(folder, `.${LAST_RUN}.${randomUUID()}`);
    try {
      await fs.writeFile(temporary, JSON.stringify(run, null, 2), 'utf8');
      await fs.rename(temporary, this.file);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }

  /** Why a run cannot start, or '' when it can. */
  reason(): string {
    if (!this.o.git)
      return 'Backup runs only in the installed app. Development and test builds never back up.';
    if (!this.o.agentSkillsDir())
      return 'Set the Agent data folder (the agent-skills folder of your private repo) in Settings > General first.';
    if (!this.o.botsDir()) return 'No bot folders are set up.';
    return '';
  }

  async status(): Promise<BackupStatus> {
    await this.load();
    const reason = this.reason();
    const next =
      this.o.daily && !reason
        ? this.last
          ? new Date(
              failed(this.last)
                ? Date.parse(this.last.finishedAt) + RETRY_MS
                : Date.parse(this.last.startedAt) + DAY_MS,
            ).toISOString()
          : this.now().toISOString()
        : '';
    return {
      available: !reason,
      reason,
      folder: this.o.agentSkillsDir(),
      botsFolder: this.o.botsDir(),
      daily: this.o.daily,
      running: this.running !== null,
      lastRun: this.last,
      nextRunAt: next,
    };
  }

  /** Starts a run, or joins the one already running. */
  run(trigger: BackupTrigger): Promise<BackupRun> {
    if (this.running) return this.running;
    const reason = this.reason();
    if (reason) return Promise.reject(new Error(reason));
    if (this.paused || this.stopped)
      return Promise.reject(
        new Error(
          'Agent Ops is installing an update or closing; back up after it.',
        ),
      );
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.running = this.execute(trigger, signal).finally(() => {
      this.running = null;
      this.abort = null;
      this.o.changed?.({ running: false });
    });
    this.o.changed?.({ running: true });
    return this.running;
  }

  private async execute(
    trigger: BackupTrigger,
    signal: AbortSignal,
  ): Promise<BackupRun> {
    await this.load();
    const run: BackupRun = {
      trigger,
      startedAt: this.now().toISOString(),
      finishedAt: '',
      bots: 0,
      copied: 0,
      unchanged: 0,
      removed: 0,
      skipped: [],
      skippedTotal: 0,
      commit: '',
      committedFiles: 0,
      push: 'skipped',
      pushMessage: 'Nothing was pushed.',
      error: '',
    };
    const skipped: BackupSkip[] = [];
    try {
      const configured = this.o.agentSkillsDir();
      // The folder itself and every folder above it must be real, not links.
      if (!(await plainDirectory(configured).catch(() => false)))
        throw new Error(
          `The Agent data folder ${configured} does not exist or is a link, so nothing was backed up.`,
        );
      // The long name git reports, also for a short (8.3) name in the setting.
      const dir = await fs.realpath(configured);
      const hooks = join(this.o.dataDir, BACKUP_DIR_NAME, NO_HOOKS);
      await fs.rm(hooks, { recursive: true, force: true });
      await fs.mkdir(hooks, { recursive: true });
      const probe = new BackupGit(this.o.git!, dir, signal, hooks);
      const repo = await findRepo(probe);
      const git = probe.at(repo.root);
      // Nothing is copied while the owner is in the middle of git work.
      await currentBranch(git, repo.root);
      const copy = await copyBotMemory(this.o.botsDir(), dir, signal);
      run.bots = copy.bots;
      run.copied = copy.copied;
      run.unchanged = copy.unchanged;
      run.removed = copy.removed;
      skipped.push(
        ...copy.skipped.map((s) => ({ ...s, path: `bots/${s.path}` })),
      );
      const branch = await currentBranch(git, repo.root);
      signal.throwIfAborted();
      const commit = await commitAgentSkills(
        git,
        repo,
        `Back up agent-skills ${run.startedAt.slice(0, 10)}`,
      );
      // A copy skipped above is reported once, not again by the commit check.
      const seen = new Set(skipped.map((s) => s.path.toLowerCase()));
      skipped.push(
        ...commit.skipped.filter((s) => !seen.has(s.path.toLowerCase())),
      );
      run.commit = commit.sha;
      run.committedFiles = commit.files.length;
      const push = await pushIfPrivate(
        git,
        this.o.gh,
        !!commit.sha,
        signal,
        branch,
      );
      run.push = push.state;
      run.pushMessage = push.message;
    } catch (e) {
      run.error = signal.aborted
        ? 'The backup stopped because Agent Ops is closing.'
        : problem(e);
      if (!signal.aborted) this.o.log?.('Backup', e);
    }
    run.skippedTotal = skipped.length;
    run.skipped = skipped.slice(0, MAX_SKIPPED);
    run.finishedAt = this.now().toISOString();
    this.last = run;
    try {
      await this.save(run);
    } catch (e) {
      this.o.log?.('Backup report could not be saved', e);
    }
    return run;
  }

  /** Whether the daily run is due now. */
  async due(): Promise<boolean> {
    await this.load();
    if (!this.o.daily || this.running || this.reason()) return false;
    if (!this.last) return true;
    if (failed(this.last))
      return (
        this.now().getTime() - Date.parse(this.last.finishedAt) >= RETRY_MS
      );
    const last = Date.parse(this.last.startedAt);
    return !(
      this.now().getTime() - last < DAY_MS && last <= this.now().getTime()
    );
  }

  /** Runs the daily backup when it is due. */
  async tick(): Promise<void> {
    if (this.stopped || this.paused || !(await this.due())) return;
    await this.run('daily').catch((e: unknown) => this.o.log?.('Backup', e));
  }

  start(): void {
    if (!this.o.daily || this.timer || this.stopped) return;
    const schedule = (delay: number) => {
      this.timer = setTimeout(() => {
        void this.tick().finally(() => {
          if (!this.stopped) schedule(CHECK_MS);
        });
      }, delay);
      this.timer.unref?.();
    };
    schedule(FIRST_CHECK_MS);
  }

  /**
   * Before an update installs: no new run starts, and a running one stops
   * after the git step it is in (a commit or push is never killed halfway).
   */
  async pause(): Promise<void> {
    this.paused = true;
    this.abort?.abort();
    await this.running?.catch(() => {});
  }

  /** After a failed install, runs may start again. */
  resume(): void {
    this.paused = false;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.abort?.abort();
    await this.running?.catch(() => {});
  }
}

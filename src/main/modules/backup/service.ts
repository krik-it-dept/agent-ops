// The daily backup of the agent-skills folder. A run copies bot
// memory into <data folder>/backup, puts one snapshot of agent-skills and that
// memory on the backup branch and pushes it to the private repository set in
// Settings > Backup. It runs when the owner presses "Back up now" and once a
// day while the app is open. Only a run that reached the repository counts as
// that day's backup; any other is tried again until one does.

import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type {
  BackupCheck,
  BackupRun,
  BackupSignIn,
  BackupSkip,
  BackupStatus,
  BackupTarget,
  BackupTargetRequest,
  BackupTrigger,
  BackupUncommitted,
} from '../../../shared/contracts/dto';
import { GIT_SAFE_CONFIG } from '../catalog/git';
import { runGit, type GitRunner } from '../plans/git';
import {
  checkOut,
  keepOld,
  NeedsConfirm,
  pushBackup,
  refuseRestart,
  remember,
  remoteState,
  snapshot,
  withWorkFolder,
  type RemoteState,
} from './branch';
import {
  copyBotMemory,
  plainDirectory,
  RemovalNeedsOwner,
  seedMirror,
} from './copy';
import {
  accountToken,
  activeAccount,
  BackupGit,
  findRepo,
  githubSlug,
  problem,
  pushedRef,
  refuseWhileBusy,
  repoAccess,
  type GhLogin,
  type GhRunner,
  type PushTarget,
} from './git';
import {
  checkTarget,
  DEFAULT_BRANCH,
  NO_TARGET,
  parseRepo,
  pushAccount,
  slugOf,
  type BackupTargetSetting,
} from './target';
import { readUncommitted } from './uncommitted';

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
/** The bot memory copies, one folder per backup repository and branch. */
const MIRROR = 'memory';
/** In a mirror: the commit of the backup branch it was built from or pushed as. */
const MIRROR_TIP = 'built-from';
/** Since when agent-skills has uncommitted changes. */
const UNCOMMITTED = 'uncommitted.json';
/** How long an answer about uncommitted changes is used again. */
const UNCOMMITTED_CACHE_MS = 60_000;
/** Where a run stages files; emptied before and after each use. */
const WORK = 'work';
/** A run that did not reach GitHub is tried again at the next check after this long. */
export const RETRY_MS = 25 * 60 * 1000;

/**
 * Whether the backup repository holds everything as of this run. Only then is
 * the day's backup done; a refused or skipped push is not.
 */
const reached = (run: Pick<BackupRun, 'error' | 'push'>) =>
  !run.error && (run.push === 'pushed' || run.push === 'nothing');

export interface BackupServiceOptions {
  dataDir: string;
  /** The Agent data folder setting (the agent-skills folder), or ''. */
  agentSkillsDir(): string;
  /** The folder holding the bot folders (~/.orca/bots), or ''. */
  botsDir(): string;
  /** null: backup is off in this build (development, tests, smoke). */
  git: GitRunner | null;
  gh: GhRunner | null;
  /** Opens gh's sign-in in a console window; null: Sign in is off. */
  ghLogin?: GhLogin | null;
  /** The backup repository setting (Settings > Backup). */
  target?(): BackupTargetSetting;
  /** Saves the backup repository setting; throws a plain sentence when it cannot. */
  saveTarget?(setting: BackupTargetSetting): Promise<void>;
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
    (r.confirm === undefined ||
      (!!r.confirm &&
        typeof (r.confirm as BackupRun['confirm'])!.id === 'string' &&
        Array.isArray((r.confirm as BackupRun['confirm'])!.files))) &&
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
  private signingIn: Promise<BackupSignIn> | null = null;
  /** The question the owner said yes to; kept until a run gets through. */
  private confirmed = '';
  private uncommitted: {
    at: number;
    value: Promise<BackupUncommitted | null>;
  } | null = null;
  private reminding = false;
  /** origin's owner/name per Agent data folder, read once, offered in the form. */
  private readonly suggestions = new Map<string, Promise<string>>();

  constructor(private readonly o: BackupServiceOptions) {}

  private setting(): BackupTargetSetting {
    return this.o.target?.() ?? { ...NO_TARGET };
  }

  /** origin's owner/name, offered while no backup repository is set. */
  private suggested(): Promise<string> {
    const folder = this.o.agentSkillsDir();
    if (!this.o.git || !folder) return Promise.resolve('');
    let found = this.suggestions.get(folder);
    if (!found) {
      found = runGit(
        this.o.git,
        folder,
        [...GIT_SAFE_CONFIG, 'remote', 'get-url', 'origin'],
        undefined,
        5_000,
      )
        .then((url) =>
          /^https:\/\//i.test(url.trim()) ? githubSlug(url) : null,
        )
        .then((slug) => (slug && parseRepo(slug) ? slug : ''))
        .catch(() => '');
      this.suggestions.set(folder, found);
    }
    return found;
  }

  private async targetView(): Promise<BackupTarget> {
    const setting = this.setting();
    return {
      repo: setting.repo,
      branch: setting.branch,
      defaultBranch: DEFAULT_BRANCH,
      signInAs: setting.signInAs,
      account: pushAccount(setting),
      suggested: setting.repo ? '' : await this.suggested(),
      editable: !!this.o.git && !!this.o.saveTarget,
    };
  }

  /** Saves the backup repository (owner/name or its https github.com URL). */
  async setTarget(request: BackupTargetRequest): Promise<BackupStatus> {
    if (!this.o.git || !this.o.saveTarget)
      throw new Error(
        'Backup runs only in the installed app. Development and test builds never back up.',
      );
    const setting = checkTarget(request);
    await this.o.saveTarget(setting);
    return this.status();
  }

  /**
   * Check: whether the pushing account is signed in to gh, and what GitHub
   * says about the repository for that account. The token stays in gh's
   * child environment; nothing of it is returned.
   */
  async check(): Promise<BackupCheck> {
    const setting = this.setting();
    const repo = parseRepo(setting.repo);
    const account = pushAccount(setting);
    const result: BackupCheck = {
      checkedAt: this.now().toISOString(),
      repo: setting.repo,
      account,
      signedIn: false,
      repoFound: null,
      private: null,
      push: null,
      message: '',
    };
    if (!repo)
      return {
        ...result,
        message: 'Set the backup repository first, then check it.',
      };
    if (!this.o.gh)
      return {
        ...result,
        message: 'The GitHub check is off in this build.',
      };
    const signal = AbortSignal.timeout(60_000);
    const token = await accountToken(this.o.gh, account, signal).catch(
      () => '',
    );
    if (!token)
      return {
        ...result,
        message: `GitHub account ${account} is not signed in to gh. Click Sign in and sign in as ${account}.`,
      };
    result.signedIn = true;
    try {
      const access = await repoAccess(this.o.gh, repo, token, signal);
      result.repoFound = access.found;
      if (access.found) {
        result.private = access.private;
        result.push = access.push;
      }
    } catch (e) {
      return {
        ...result,
        message: `GitHub could not be asked about ${setting.repo}: ${problem(e, [token])}`,
      };
    }
    result.message = !result.repoFound
      ? `${account} cannot see ${setting.repo}. Create it as a private repository, or check the name and the account.`
      : !result.private
        ? `${setting.repo} is not private. The backup pushes only to a private repository.`
        : !result.push
          ? `${account} may not push to ${setting.repo}. Sign in as an account with write access.`
          : `Ready: ${setting.repo} is private and ${account} may push to it.`;
    return result;
  }

  /**
   * Sign in: gh auth login in its own window, completed by the owner in the
   * browser. Agent Ops never sees the token. gh makes the new account its
   * active one; the account that was active before is made active again.
   */
  signIn(): Promise<BackupSignIn> {
    if (this.signingIn) return this.signingIn;
    const gh = this.o.gh;
    const login = this.o.ghLogin;
    if (!gh || !login)
      return Promise.reject(
        new Error('Sign in runs only in the installed app.'),
      );
    this.signingIn = (async (): Promise<BackupSignIn> => {
      const quick = () => AbortSignal.timeout(30_000);
      const before = await activeAccount(gh, quick());
      let code: number | null;
      try {
        code = await login(new AbortController().signal);
      } catch (e) {
        return {
          account: '',
          restored: '',
          message: `The sign-in window could not be opened: ${problem(e)}. Is GitHub CLI (gh) installed?`,
        };
      }
      const after = await activeAccount(gh, quick());
      let restored = '';
      let note = '';
      if (before && after && after.toLowerCase() !== before.toLowerCase()) {
        try {
          await gh(
            ['auth', 'switch', '--hostname', 'github.com', '--user', before],
            quick(),
            {},
          );
          restored = before;
          note = ` gh's active account is ${before} again, as before.`;
        } catch {
          note = ` gh's active account is now ${after}; it was ${before}. Run gh auth switch --user ${before} to change it back.`;
        }
      }
      const signedIn =
        code === 0
          ? after
            ? `Signed in to gh as ${after}.`
            : 'The sign-in finished.'
          : 'The sign-in window closed before the sign-in finished.';
      return {
        account: code === 0 ? after : '',
        restored,
        message: `${signedIn}${note} Click Check to see that the backup can push.`,
      };
    })().finally(() => {
      this.signingIn = null;
    });
    return this.signingIn;
  }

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
      if (validRun(value))
        this.last = {
          ...value,
          // Runs of older versions do not say when the last good one was.
          lastReachedAt:
            typeof value.lastReachedAt === 'string'
              ? value.lastReachedAt
              : reached(value)
                ? value.finishedAt
                : '',
        };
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

  /**
   * What waits in agent-skills to be committed, or null. The app only shows
   * the commands: it never commits for the owner.
   */
  private async waiting(): Promise<BackupUncommitted | null> {
    const folder = this.o.agentSkillsDir();
    if (this.reason()) return null;
    const now = this.now();
    const age = this.uncommitted ? now.getTime() - this.uncommitted.at : -1;
    if (!this.uncommitted || age < 0 || age >= UNCOMMITTED_CACHE_MS)
      this.uncommitted = {
        at: now.getTime(),
        value: readUncommitted(
          this.o.git!,
          folder,
          join(this.o.dataDir, BACKUP_DIR_NAME, UNCOMMITTED),
          now,
        ).catch(() => null),
      };
    return this.uncommitted.value;
  }

  async status(): Promise<BackupStatus> {
    await this.load();
    const reason = this.reason();
    const next =
      this.o.daily && !reason
        ? this.last
          ? new Date(
              reached(this.last)
                ? Date.parse(this.last.startedAt) + DAY_MS
                : Date.parse(this.last.finishedAt) + RETRY_MS,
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
      problem:
        this.last && !reached(this.last)
          ? this.last.error || this.last.pushMessage
          : '',
      uncommitted: await this.waiting(),
      target: await this.targetView(),
    };
  }

  /**
   * The owner's yes to the question of the last run (BackupRun.confirm): a
   * new run may do exactly that, and stops again when it would do more.
   */
  async confirm(id: string): Promise<BackupRun> {
    await this.load();
    if (this.running) throw new Error('A backup is running. Wait for it.');
    if (!id || this.last?.confirm?.id !== id)
      throw new Error('This changed. Look at the last run again.');
    this.confirmed = id;
    return this.run('manual');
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
      lastReachedAt: '',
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
      const setting = this.setting();
      const target = parseRepo(setting.repo);
      if (!target)
        throw new Error(
          'No backup repository is set, so nothing was backed up. Set one in Settings > Backup.',
        );
      const pushTarget: PushTarget = {
        repo: target,
        branch: setting.branch || DEFAULT_BRANCH,
        account: pushAccount(setting),
      };
      await refuseWhileBusy(git, repo.root);
      const remote = await remoteState(
        git,
        this.o.gh,
        pushTarget,
        repo.scope,
        signal,
      );
      if ('state' in remote) {
        run.push = remote.state;
        run.pushMessage = remote.message;
      } else {
        refuseRestart(pushTarget, remote, this.confirmed);
        const folder = join(this.o.dataDir, BACKUP_DIR_NAME);
        const work = join(folder, WORK);
        const mirror = join(folder, MIRROR, basename(pushedRef(pushTarget)));
        await this.prepareMirror(
          mirror,
          work,
          git,
          repo.scope,
          remote,
          dir,
          signal,
        );
        const copy = await copyBotMemory(
          this.o.botsDir(),
          mirror,
          remote,
          this.confirmed,
          signal,
        );
        run.bots = copy.bots;
        run.copied = copy.copied;
        run.unchanged = copy.unchanged;
        run.removed = copy.removed;
        skipped.push(
          ...copy.skipped.map((s) => ({ ...s, path: `bots/${s.path}` })),
        );
        const made = await withWorkFolder(work, (empty) =>
          snapshot(
            git,
            repo,
            mirror,
            remote,
            this.confirmed,
            `Back up agent-skills ${run.startedAt.slice(0, 10)}`,
            empty,
            signal,
          ),
        );
        skipped.push(...made.skipped);
        if (!made.commit) {
          await remember(git, pushTarget, remote.tip);
          run.push = 'nothing';
          run.pushMessage = `Nothing new: ${slugOf(target)} branch ${pushTarget.branch} already holds everything.`;
        } else {
          signal.throwIfAborted();
          if (!remote.tip && remote.last) await keepOld(git, remote.last);
          const push = await pushBackup(
            git,
            pushTarget,
            remote.token,
            made.commit,
            signal,
          );
          run.push = push.state;
          run.pushMessage = push.message;
          // A commit that did not reach GitHub is dropped, so it is not reported.
          if (push.state === 'pushed') {
            // The mirror is what this commit holds.
            await fs.writeFile(join(mirror, MIRROR_TIP), made.commit, 'utf8');
            run.commit = made.commit;
            run.committedFiles = made.changed;
          }
        }
      }
    } catch (e) {
      run.error = signal.aborted
        ? 'The backup stopped because Agent Ops is closing.'
        : e instanceof RemovalNeedsOwner || e instanceof NeedsConfirm
          ? // Our own text; its paths must not be cut off.
            e.message
          : problem(e);
      if (e instanceof NeedsConfirm) run.confirm = e.confirm;
    }
    if (reached(run)) this.confirmed = '';
    run.skippedTotal = skipped.length;
    run.skipped = skipped.slice(0, MAX_SKIPPED);
    run.finishedAt = this.now().toISOString();
    run.lastReachedAt = reached(run)
      ? run.finishedAt
      : (this.last?.lastReachedAt ?? '');
    const why = run.error || run.pushMessage;
    // Tried again every half hour, so the same reason is logged once.
    if (
      !signal.aborted &&
      !reached(run) &&
      (!this.last ||
        reached(this.last) ||
        why !== (this.last.error || this.last.pushMessage))
    )
      this.o.log?.('Backup did not reach GitHub', new Error(why));
    this.last = run;
    try {
      await this.save(run);
    } catch (e) {
      this.o.log?.('Backup report could not be saved', e);
    }
    return run;
  }

  /**
   * The mirror must hold what the backup branch holds before bot memory is
   * copied over it, so a bot missing on this PC is noticed and never deleted
   * from the backup in silence. It is built again only when the branch moved,
   * so copies the owner deleted from it stay deleted. On a first run it starts
   * from the copies older versions kept in agent-skills.
   */
  private async prepareMirror(
    mirror: string,
    work: string,
    git: BackupGit,
    scope: string,
    remote: RemoteState,
    agentSkills: string,
    signal: AbortSignal,
  ): Promise<void> {
    const ready = await plainDirectory(mirror);
    const builtFrom = await fs
      .readFile(join(mirror, MIRROR_TIP), 'utf8')
      .catch(() => '');
    if (ready && (!remote.tip || builtFrom === remote.tip)) return;
    await withWorkFolder(work, async (empty) => {
      const seed = join(empty, 'seed');
      await fs.mkdir(seed);
      const from = remote.tip
        ? await checkOut(git, remote.tip, scope, empty)
        : agentSkills;
      await seedMirror(from, seed, signal);
      await fs.writeFile(join(seed, MIRROR_TIP), remote.tip, 'utf8');
      await fs.rm(mirror, { recursive: true, force: true });
      await fs.mkdir(dirname(mirror), { recursive: true });
      await fs.rename(seed, mirror);
    });
  }

  /** Whether the daily run is due now. */
  async due(): Promise<boolean> {
    await this.load();
    if (!this.o.daily || this.running || this.reason()) return false;
    if (!this.last) return true;
    const [from, wait] = reached(this.last)
      ? [Date.parse(this.last.startedAt), DAY_MS]
      : [Date.parse(this.last.finishedAt), RETRY_MS];
    const now = this.now().getTime();
    // A time in the future means the clock was set back: run.
    return !(from <= now && now - from < wait);
  }

  /** Runs the daily backup when it is due. */
  async tick(): Promise<void> {
    if (this.stopped || this.paused) return;
    // The window is told when the reminder appears or goes.
    const remind = (await this.waiting())?.overdue ?? false;
    if (remind !== this.reminding) {
      this.reminding = remind;
      this.o.changed?.({ running: this.running !== null });
    }
    if (!(await this.due())) return;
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

// What the app does with the logs: read them for the Mistakes view, and the
// owner's own records (log by hand, triage, withdraw), which are appended like
// any agent's record. A light poll notices new records within about a second.

import { lstat } from 'node:fs/promises';
import type {
  MistakeLogRequest,
  MistakeLogResult,
  MistakesResponse,
  MistakeTriageRequest,
} from '../../../shared/contracts';
import { ServiceFault } from '../../ipc/errors';
import { findBot } from './bot';
import {
  buildMistakes,
  correctMistake,
  LogInputError,
  logMistake,
  readMistakeRecords,
  ruleExistsIn,
  type RuleExists,
} from './mistakes';
import { readProofs } from './proofs';
import { MAX_NOTE, MAX_RULE, MAX_WHAT, MAX_WHY, RULE_REF } from './schema';
import { cleanText } from '../sessions/store';
import { logPaths, stamp } from './store';

export interface MistakeLogOptions {
  dataDir: string;
  /** The current Agent data folder setting, '' when not set. */
  agentDataDir: () => string;
  ruleExists?: (agentDataDir: string) => RuleExists;
  now?: () => Date;
  changed?: (event: { at: string }) => void;
  pollMs?: number;
  log?: (message: string, error: unknown) => void;
}

function clean(value: string | undefined, max: number, name: string): string {
  const v = cleanText(value ?? '', max + 1);
  if (Array.from(v).length > max)
    throw new LogInputError(`${name} is longer than ${max} characters.`);
  return v;
}

async function isFolder(dir: string): Promise<boolean> {
  try {
    const info = await lstat(dir);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Turns input problems into a plain message for the window. */
async function owner<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof LogInputError)
      throw new ServiceFault('INVALID_REQUEST', err.message);
    throw new ServiceFault(
      'IO_ERROR',
      `The log could not be saved: ${(err as Error)?.message ?? 'unknown error'}`,
    );
  }
}

export class MistakeLog {
  private timer: ReturnType<typeof setInterval> | null = null;
  private last = '';
  constructor(private readonly o: MistakeLogOptions) {}

  private paths() {
    return logPaths(this.o.dataDir, this.o.agentDataDir());
  }
  private now() {
    return (this.o.now ?? (() => new Date()))();
  }

  async list(): Promise<MistakesResponse> {
    const agentDataDir = this.o.agentDataDir();
    const paths = this.paths();
    const now = this.now();
    const [m, p] = await Promise.all([
      readMistakeRecords(paths),
      readProofs(paths),
    ]);
    const { mistakes, groups } = await buildMistakes(
      m.records,
      now,
      (this.o.ruleExists ?? ruleExistsIn)(agentDataDir),
    );
    return {
      folder: paths.root,
      agentDataFolder: agentDataDir !== '',
      mistakes,
      groups,
      proofs: p.proofs,
      generatedAt: now.toISOString(),
      problems: [
        ...(agentDataDir && !(await isFolder(agentDataDir))
          ? [
              `The Agent data folder ${agentDataDir} does not exist, so nothing can be logged there. Create it or change it in Settings.`,
            ]
          : []),
        ...m.problems,
        ...p.problems,
      ],
    };
  }

  /** The owner logs a mistake by hand; found by the owner unless said otherwise. */
  log(request: MistakeLogRequest): Promise<MistakeLogResult> {
    return owner(() => this.logNow(request));
  }
  triage(request: MistakeTriageRequest): Promise<{ id: string }> {
    return owner(() => this.triageNow(request));
  }
  withdraw(request: { id: string; note?: string }): Promise<{ id: string }> {
    return owner(() => this.withdrawNow(request));
  }

  private async logNow(request: MistakeLogRequest): Promise<MistakeLogResult> {
    const what = clean(request.what, MAX_WHAT, 'What');
    if (!what) throw new LogInputError('Write what went wrong.');
    const ruleRef = (request.ruleRef ?? '').trim();
    if (!RULE_REF.test(ruleRef))
      throw new LogInputError(
        'Rule reference must be rules/<file>.md or skill:<name>.',
      );
    const item = (request.item ?? '').trim().replace(/^#?/, '#');
    if (item !== '#' && !/^#[1-9]\d{0,8}$/.test(item))
      throw new LogInputError('Item must be an item number such as 42.');
    const found = request.bot?.trim()
      ? await findBot(request.bot, { dataDir: this.o.dataDir, cwd: '' })
      : { bot: { id: '', name: '' }, agent: '' };
    const result = await logMistake(
      this.paths(),
      {
        bot: found.bot,
        agent: found.agent,
        severity: request.severity,
        cause: request.cause,
        what,
        why: clean(request.why, MAX_WHY, 'Why'),
        rule: clean(request.rule, MAX_RULE, 'Rule'),
        ruleRef,
        item: item === '#' ? '' : item,
        afterDone: request.afterDone ?? false,
        foundBy: request.foundBy ?? 'owner',
        cwd: '',
      },
      this.now(),
    );
    await this.poll();
    return result;
  }

  private async triageNow(
    request: MistakeTriageRequest,
  ): Promise<{ id: string }> {
    const note = clean(request.note, MAX_NOTE, 'Note');
    if (!request.cause && !request.severity && !note)
      throw new LogInputError('Choose a cause or severity, or write a note.');
    const id = await correctMistake(
      this.paths(),
      {
        kind: 'triaged',
        ref: request.id,
        byOwner: true,
        ...(request.cause ? { cause: request.cause } : {}),
        ...(request.severity ? { severity: request.severity } : {}),
        ...(note ? { note } : {}),
      },
      this.now(),
    );
    await this.poll();
    return { id };
  }

  private async withdrawNow(request: {
    id: string;
    note?: string;
  }): Promise<{ id: string }> {
    const note = clean(request.note, MAX_NOTE, 'Note');
    const id = await correctMistake(
      this.paths(),
      {
        kind: 'withdrawn',
        ref: request.id,
        byOwner: true,
        ...(note ? { note } : {}),
      },
      this.now(),
    );
    await this.poll();
    return { id };
  }

  private async poll(): Promise<void> {
    const paths = this.paths();
    const next = `${paths.root}\n${await stamp(paths.mistakes)}\n${await stamp(paths.proofs)}`;
    if (next === this.last) return;
    const first = this.last === '';
    this.last = next;
    if (!first) this.o.changed?.({ at: this.now().toISOString() });
  }

  start(): void {
    if (this.timer) return;
    void this.poll().catch((e) => this.o.log?.('Mistake log', e));
    this.timer = setInterval(() => {
      void this.poll().catch((e) => this.o.log?.('Mistake log', e));
    }, this.o.pollMs ?? 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

// What the app does for the Scorecard view: build the scorecard, approve a
// fix (a draft rule and a fix-approved record, both inside the data folder)
// and copy a fix's message for its bot to the clipboard. It sends nothing to
// any bot and schedules nothing.

import type {
  ApproveFixRequest,
  ReadinessThresholds,
  ScorecardFix,
  ScorecardResponse,
} from '../../../shared/contracts';
import { ServiceFault } from '../../ipc/errors';
import { LogInputError } from '../mistakes/mistakes';
import { logPaths } from '../mistakes/store';
import { buildScorecard } from './build';
import { approveFix, type CatalogMatch } from './fixes';

export interface ScorecardServiceOptions {
  dataDir: string;
  agentDataDir: () => string;
  thresholds: () => ReadinessThresholds;
  /** The home folder holding .orca\bots, for journals. */
  homeDir?: string;
  catalog?: () => Promise<CatalogMatch[]>;
  clipboard?: { writeText(text: string): void };
  /** Called after an approval, so the Mistakes view reads the new record. */
  changed?: (event: { at: string }) => void;
  now?: () => Date;
}

async function owner<T>(work: () => Promise<T>, failed: string): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ServiceFault) throw err;
    if (err instanceof LogInputError)
      throw new ServiceFault('INVALID_REQUEST', err.message);
    throw new ServiceFault(
      'IO_ERROR',
      `${failed}: ${(err as Error)?.message ?? 'unknown error'}`,
    );
  }
}

export class ScorecardService {
  constructor(private readonly o: ScorecardServiceOptions) {}

  private now(): Date {
    return (this.o.now ?? (() => new Date()))();
  }

  get(week = 'this'): Promise<ScorecardResponse> {
    return owner(
      () =>
        buildScorecard(
          {
            dataDir: this.o.dataDir,
            agentDataDir: this.o.agentDataDir(),
            thresholds: this.o.thresholds(),
            now: this.now(),
            ...(this.o.homeDir ? { homeDir: this.o.homeDir } : {}),
            ...(this.o.catalog ? { catalog: this.o.catalog } : {}),
          },
          week,
        ),
      'The scorecard could not be read',
    );
  }

  approveFix(request: ApproveFixRequest): Promise<ScorecardFix> {
    return owner(async () => {
      const now = this.now();
      const { id } = await approveFix(
        logPaths(this.o.dataDir, this.o.agentDataDir()),
        request,
        now,
      );
      this.o.changed?.({ at: now.toISOString() });
      const fix = (await this.get()).fixes.find((f) => f.id === id);
      if (!fix)
        throw new ServiceFault('IO_ERROR', 'The fix was saved but not found.');
      return fix;
    }, 'The fix could not be saved');
  }

  copyMessage(id: string): Promise<{ copied: true }> {
    return owner(async () => {
      if (!this.o.clipboard)
        throw new ServiceFault(
          'UNAVAILABLE',
          'The clipboard is not available here.',
        );
      const fix = (await this.get()).fixes.find((f) => f.id === id);
      if (!fix)
        throw new ServiceFault(
          'NOT_FOUND',
          'This approved fix is not in the log.',
        );
      this.o.clipboard.writeText(fix.message);
      return { copied: true as const };
    }, 'The message could not be copied');
  }
}

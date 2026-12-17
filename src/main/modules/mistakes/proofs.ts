// The proof log: what stands behind "done" for an item. Only the path or URL
// is stored, never the file itself.

import { randomUUID } from 'node:crypto';
import type { ProofView } from '../../../shared/contracts';
import { LogInputError, refuseSecrets } from './mistakes';
import { isProofRecord, RECORD_VERSION, type ProofRecord } from './schema';
import { appendRecord, readRecords, type LogPaths } from './store';

export async function logProof(
  paths: LogPaths,
  input: Omit<ProofRecord, 'v' | 'id' | 'at'>,
  now: Date,
): Promise<string> {
  refuseSecrets([input.ref, input.note, input.bot.name]);
  const record: ProofRecord = {
    v: RECORD_VERSION,
    id: `p-${randomUUID()}`,
    at: now.toISOString(),
    ...input,
  };
  if (!isProofRecord(record))
    throw new LogInputError('The proof is not valid.');
  await appendRecord(paths, paths.proofs, now, record);
  return record.id;
}

/** readProofs returns proofs newest first. */
export async function readProofs(
  paths: LogPaths,
  months?: number,
): Promise<{ proofs: ProofView[]; problems: string[] }> {
  const { records, problems } = await readRecords(
    paths.proofs,
    isProofRecord,
    months,
  );
  const proofs = records
    .map(({ id, at, kind, item, ref, note, bot }) => ({
      id,
      at,
      kind,
      item,
      ref,
      note,
      bot,
    }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { proofs, problems };
}

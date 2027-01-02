// The proof log: what stands behind "done" for an item. Only the path or URL
// is stored, never the file itself.

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { ProofView } from '../../../shared/contracts';
import {
  LogInputError,
  refuseSecretRecord,
  refuseSecrets,
  secretRefused,
} from './mistakes';
import { looksLikeSecretPath } from './secrets';
import { isProofRecord, RECORD_VERSION, type ProofRecord } from './schema';
import {
  appendRecord,
  readRecords,
  type LogDamage,
  type LogPaths,
} from './store';

/** Whether a reference is the full path of a file or folder on this PC, also as file.ts:157. */
function existingPath(ref: string): boolean {
  const file = ref.replace(/(?::\d+){1,2}$/, '');
  return /^[a-z]:[\\/]/i.test(file) && existsSync(file);
}

export async function logProof(
  paths: LogPaths,
  input: Omit<ProofRecord, 'v' | 'id' | 'at'>,
  now: Date,
): Promise<string> {
  if (!existingPath(input.ref)) refuseSecrets({ ref: input.ref });
  else if (looksLikeSecretPath(input.ref)) throw secretRefused('ref');
  refuseSecrets({ note: input.note, bot: input.bot.name });
  const record: ProofRecord = {
    v: RECORD_VERSION,
    id: `p-${randomUUID()}`,
    at: now.toISOString(),
    ...input,
  };
  if (!isProofRecord(record))
    throw new LogInputError('The proof is not valid.');
  refuseSecretRecord(record);
  await appendRecord(paths, paths.proofs, now, record);
  return record.id;
}

/** readProofs returns proofs newest first. */
export async function readProofs(
  paths: LogPaths,
  months?: number,
): Promise<{ proofs: ProofView[]; problems: string[]; damage: LogDamage[] }> {
  const { records, problems, damage } = await readRecords(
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
  return { proofs, problems, damage };
}

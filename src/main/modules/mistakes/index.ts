export {
  MISTAKE_FLAG,
  MISTAKE_USAGE,
  PROOF_FLAG,
  PROOF_USAGE,
  runMistake,
  runProof,
  type LogCommandContext,
  type LogCommandOutcome,
} from './command';
export { MistakeLog, type MistakeLogOptions } from './service';
export { logPaths, MISTAKES_DIR_NAME, PROOFS_DIR_NAME } from './store';
export { looksLikeSecret, looksSecret } from './secrets';

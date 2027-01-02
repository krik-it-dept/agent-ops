// Refuses text that looks like a secret before it reaches a log. It errs on
// the side of refusing: an agent can always rephrase, a leaked key cannot be
// taken back from an append-only file.

const PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\b(?:sb_secret|sbp|vercel|npm)_[A-Za-z0-9]{16,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i,
  // NAME_PASSWORD=..., app_secret: ..., OPENAI_API_KEY=... (a prefixed .env-style name).
  /(?<![A-Za-z0-9])[A-Za-z0-9_]*_(?:password|passwd|pwd|secret|key|token)["']?\s*[:=]\s*["']?[^\s"']{6,}/i,
  // A bare word needs a value with a digit, so ordinary prose passes.
  /(?<![A-Za-z0-9])(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|token)["']?\s*[:=]\s*["']?(?=[^\s"']*\d)[^\s"']{6,}/i,
];

/**
 * A word part of a name: lower, UPPER or Capitalised letters, digits, or
 * camelCase whose every word has two or more small letters (SampleReport, not
 * the aBcDe of a random token), or a small word with a short number after it,
 * such as the account name in a web address (sample1234).
 */
const WORD_PART =
  /^(?:[a-z]+|[A-Z]+|[A-Z][a-z]+|[0-9]+|[A-Z]?[a-z]{2,}(?:[A-Z][a-z]{2,})+|[a-z]{3,}[0-9]{1,4})$/;

/**
 * Orca's folder for a chat, chat-scratch/<32 hex characters>, in any text. The
 * same characters anywhere else are still refused.
 */
const CHAT_FOLDER =
  /(?<=[\\/]chat-scratch[\\/]{1,2})[0-9a-f]{32}(?![A-Za-z0-9+_=-])/g;
/**
 * In a saved log line, the folder the command ran in and the file a proof
 * points at. Folder names may be long and random, so a full path there is not
 * measured by randomLooking; every other pattern still sees it. The backup
 * scans the log with this same check: an exception only in the writer would
 * make it leave out the whole log. A quote inside a text is escaped in JSON, so
 * a text cannot pose as one of these fields. logProof lets only a file that
 * exists pass this way.
 */
const PATH_FIELD =
  /(?<=(?<!\\)"(?:cwd|ref)":")[A-Za-z]:(?:\\\\|\/)(?:[^"\\]|\\.)*(?=")/g;

/**
 * identifierLike: a name built from words joined by '_' or '-', such as a file
 * name, a snake_case identifier or a dated report name (Sample_Report_17-12-2026,
 * run_cost_a2_8vCPU_32GB). It needs at least three parts, each a word or a short
 * (at most 6 characters) mixed code such as 8vCPU, and the word parts must hold
 * at least half the letters and digits. A random token rarely splits that way:
 * base64url has a '_' or '-' about once in 32 characters, so its parts are long
 * and mixed (in 200,000 random 32-character tokens none passed).
 */
function identifierLike(word: string): boolean {
  const parts = word.split(/[_-]/);
  if (parts.length < 3 || parts.some((p) => p === '')) return false;
  let wordChars = 0;
  let allChars = 0;
  for (const p of parts) {
    allChars += p.length;
    if (WORD_PART.test(p)) wordChars += p.length;
    else if (p.length > 6 || !/^[A-Za-z0-9]+$/.test(p)) return false;
  }
  return wordChars * 2 >= allChars;
}

/** A long run of key-like characters that mixes letters and digits. */
function randomLooking(text: string): boolean {
  const checked = text.replace(PATH_FIELD, '').replace(CHAT_FOLDER, 'chat');
  for (const m of checked.matchAll(/[A-Za-z0-9+_=-]{32,}/g)) {
    const word = m[0];
    if (/^[a-z_-]+$/i.test(word) || /^[0-9]+$/.test(word)) continue;
    if (identifierLike(word)) continue;
    // UUIDs and git or SHA-256 hashes are names, not secrets.
    if (/^(?:m-|p-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(word))
      continue;
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(word)) continue;
    // The name Agent Ops gives an approved fix's draft (fixes.ts).
    if (/^fix-\d{4}-\d{2}-\d{2}-[a-z0-9-]*-[0-9a-f]{8}$/.test(word)) continue;
    const classes =
      Number(/[a-z]/.test(word)) +
      Number(/[A-Z]/.test(word)) +
      Number(/[0-9]/.test(word));
    if (classes >= 2 && new Set(word).size >= 14) return true;
  }
  return false;
}

/** looksSecret says whether the text seems to hold a key, token or password. */
export function looksSecret(text: string): boolean {
  return PATTERNS.some((p) => p.test(text)) || randomLooking(text);
}

/** looksLikeSecretPath: the same for the path of an existing file, whose folder names may look random. */
export function looksLikeSecretPath(file: string): boolean {
  return SCRIPT_SECRET.test(file) || PATTERNS.some((p) => p.test(file));
}

// The quote characters the pattern writes as ["'\x60].
const Q = '["\'`]';
const QS = '["\'*`]';
/**
 * The backup secret pattern, one alternative per line, with the i and m
 * flags. Every alternative is bounded per starting position and the text is
 * at most 1 MiB, so a scan stays short.
 */
const SCRIPT_SECRET = new RegExp(
  [
    // Private key blocks.
    String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----`,
    // AWS access key ids.
    String.raw`\b(?:AKIA|ASIA)[A-Z0-9]{16}\b`,
    // A bare AWS secret: a standalone run of 40 base64 characters with a digit
    // and a letter. Not a hex Git SHA, and not path-like: no drive letter,
    // backslash, dot, '~', '_' or '-' right before or after it (C:/Users/...,
    // a/b.md), no leading '/', and at most two '/' (a real key has three or
    // more about 3 times in 100; a 40-character path almost always does).
    String.raw`(?<![A-Za-z0-9/+=\\:.~_-])(?!/)(?![0-9a-f]{40})(?![A-Za-z0-9+=]{0,39}/[A-Za-z0-9+=]{0,39}/[A-Za-z0-9+=]{0,39}/)(?=[A-Za-z0-9/+=]{0,39}[0-9])(?=[A-Za-z0-9/+=]{0,39}[A-Za-z])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=\\]|[.:~_-][A-Za-z0-9])`,
    // Provider token prefixes.
    String.raw`\b(?:gh[pousr]_|github_pat_|xox[baprs]-|sk-(?:proj-|ant-)?|AIza|hf_|npm_|sb_(?:secret|publishable)_|sbp_|[sr]k_live_|glpat-)[A-Za-z0-9_\-]{12,}`,
    // Telegram bot tokens.
    String.raw`\b[0-9]{8,10}:AA[\w\-]{30,}`,
    // JWTs.
    String.raw`\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}`,
    String.raw`\bBearer[ \t]+[A-Za-z0-9._~+/\-]{16,}`,
    String.raw`\bAuthorization${Q}*[ \t]*:[ \t]*${Q}*Basic[ \t]+[A-Za-z0-9+/=]{12,}`,
    // A key, secret, token or password label (also Vietnamese "mật khẩu" and "mk") with a value.
    String.raw`(?<!\w)(?!tokens?${QS}*[ \t]*:)(?:[A-Z_0-9]*(?:KEY|SECRET|TOKEN|PASSWORD)|api[ _\-]?keys?|secret[ _\-]?access[ _\-]?keys?|(?:access|auth|refresh|bot|client|session)[ _\-]?tokens?|tokens?|passwords?|passwd|pwd|passphrases?|(?:client[ _\-]?)?secrets?|m(?:a|\u1EAD)t[ \t]+kh(?:a|\u1EA9)u|mk)${QS}*\s*[:=][ \t*"'\x60]*[^\s"'<>$\x60*]`,
    String.raw`\bpasswords?${QS}*[ \t]+(?:[\-\u2013\u2014]|is\b)[ \t]+${Q}*[^\s"'<>$\x60]`,
    // A plain "token:" label also introduces prose and references in Markdown:
    // match a standalone value or a long mixed alphanumeric value.
    String.raw`\btokens?${QS}*[ \t]*:[ \t*"'\x60]*(?![A-Za-z0-9._~\-]+\.(?:md|txt|json|ya?ml|toml|ps1)\b)(?:[A-Za-z0-9._~+\-]+${QS}*[ \t]*\r?$|(?=[A-Za-z0-9._~+\-]*[0-9])(?=[A-Za-z0-9._~+\-]*[A-Za-z])[A-Za-z0-9._~+\-]{16,}(?=["'\x60 \t,;|]|\r?$))`,
    // Credentials in a URL.
    String.raw`\b[a-z][a-z0-9+.\-]{0,31}:\/\/[^\/\s:@]+:[^\s@]+@`,
  ].join('|'),
  'imu',
);

/**
 * looksLikeSecret: the backup secret pattern or looksSecret. This one check is used
 * when a mistake, proof or fix is written and when the backup scans a file, so
 * nothing the backup would skip as a possible secret can enter a log.
 */
export function looksLikeSecret(text: string): boolean {
  return SCRIPT_SECRET.test(text) || looksSecret(text);
}

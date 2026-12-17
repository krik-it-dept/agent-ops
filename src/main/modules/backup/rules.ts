// What the daily backup may copy and commit: the allowlist, the excluded
// names, the 1 MiB cap, strict text decoding and the secret pattern. A file
// is a possible secret when either the secret pattern below or the mistakes
// module's looksSecret matches it, so the backup is at least as strict as
// both.

import { looksSecret } from '../mistakes/secrets';

/** Files larger than this are never copied or committed. */
export const MAX_BYTES = 1024 * 1024;

/** The only entries copied from the top of a bot folder. */
export const TOP_LEVEL = /^(?:SOUL\.md|MEMORY\.md|memory)$/i;
export const MEMORY_DIR = 'memory';
export const MIRROR_DIR = 'memory-copy';
export const BOTS_DIR = 'bots';

/**
 * The plan's "never included" files, matched on a file name anywhere in
 * agent-skills and in bot folders: .env files, key and certificate files,
 * keys, credentials, secrets or tokens as the whole name, any settings.json,
 * .claude.json, auth.json, .mcp.json, .npmrc, .netrc, .pgpass and
 * transcripts. A skill or rule about tokens or secrets ("token-usage",
 * "no-secrets-in-commits.md") is still backed up; its content is scanned.
 */
const NEVER_FILE =
  /^\.env(?:\.|$)|\.(?:pem|key|pfx|p12|ppk|jks|keystore)$|^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)|^(?:keys?|credentials?|secrets?|tokens?)(?:\.[^.]+)*$|^settings(?:\.[^.]+)*\.json$|^\.claude\.json(?:\.|$)|^(?:auth|\.mcp)\.json$|^\.(?:npmrc|netrc|pgpass)$|^_netrc$|(?:^|[._-])transcripts?(?:[._-]|$)/i;

/**
 * Bot memory is written by bots and nobody reviews it, so there a name is
 * also refused when credential, secret, token, password or keys appears
 * anywhere in it ("my-credentials.md", "api-keys.md"); the content scan
 * should not be the only guard.
 */
const NEVER_IN_MEMORY =
  /credential|secret|token|password|passwd|(?:^|[._-])keys?(?:[._-]|$)/i;

/** Bot folder parts that are never copied: inbound calls, inboxes and tools. */
const BOT_ONLY = /^(?:webhook-calls|lark-inbox|tools)(?:[._-]|$)/i;

/** excludedName says whether a file or folder name inside a bot folder is never copied. */
export function excludedName(name: string): boolean {
  return (
    NEVER_FILE.test(name) || NEVER_IN_MEMORY.test(name) || BOT_ONLY.test(name)
  );
}

/**
 * excludedPath says whether an agent-skills path (relative to agent-skills,
 * forward slashes) is never committed. Under bots/<bot>/memory-copy every
 * part follows the bot memory rules. Elsewhere only the file name is checked
 * against the plan's list; the bot-folder names (tools, inboxes) count for
 * any part under bots/, so a skill may keep a folder named "tools".
 */
export function excludedPath(relative: string): boolean {
  const parts = relative.split('/');
  const name = parts[parts.length - 1] ?? '';
  if (IN_MIRROR.test(relative)) return parts.slice(3).some(excludedName);
  const underBots = parts[0]?.toLowerCase() === BOTS_DIR;
  return (
    NEVER_FILE.test(name) ||
    (underBots && parts.some((part) => BOT_ONLY.test(part)))
  );
}
/** The copies of bot memory the backup itself writes, relative to agent-skills. */
export const MIRROR_PATH =
  /^bots\/[^/]+\/memory-copy\/(?:(?:SOUL|MEMORY)\.md|memory\/.+\.md)$/i;
const IN_MIRROR = /^bots\/[^/]+\/memory-copy(?:\/|$)/i;

/** Why an agent-skills path may not be committed by name alone, or ''. */
export function pathProblem(relative: string): string {
  if (excludedPath(relative)) return 'excluded name';
  if (IN_MIRROR.test(relative) && !MIRROR_PATH.test(relative))
    return 'not on the memory-copy allowlist';
  return '';
}

export const isMarkdown = (name: string) => /\.md$/i.test(name);

/**
 * Decodes UTF-8 or BOM-marked UTF-16 text strictly. Returns
 * null for invalid bytes, UTF-32 and text holding NUL characters.
 */
export function decodeText(bytes: Uint8Array): string | null {
  let encoding = 'utf-8';
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0xff &&
      bytes[1] === 0xfe &&
      bytes[2] === 0 &&
      bytes[3] === 0) ||
      (bytes[0] === 0 &&
        bytes[1] === 0 &&
        bytes[2] === 0xfe &&
        bytes[3] === 0xff))
  )
    return null;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe)
    encoding = 'utf-16le';
  else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff)
    encoding = 'utf-16be';
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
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
    // A bare AWS secret; hex Git SHAs are common in notes.
    String.raw`(?<![A-Za-z0-9/+=])(?![0-9a-f]{40})[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])`,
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

/** looksLikeSecret: the backup secret pattern or the mistakes module's check. */
export function looksLikeSecret(text: string): boolean {
  return SCRIPT_SECRET.test(text) || looksSecret(text);
}

/** Why these bytes may not be backed up, or '' when they may. */
export function contentProblem(bytes: Uint8Array): string {
  if (bytes.length > MAX_BYTES) return 'over 1 MiB';
  const text = decodeText(bytes);
  if (text === null) return 'not plain text';
  if (looksLikeSecret(text)) return 'possible secret';
  return '';
}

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

/** A long run of key-like characters that mixes letters and digits. */
function randomLooking(text: string): boolean {
  for (const m of text.matchAll(/[A-Za-z0-9+_=-]{32,}/g)) {
    const word = m[0];
    if (/^[a-z_-]+$/i.test(word) || /^[0-9]+$/.test(word)) continue;
    // UUIDs and git or SHA-256 hashes are names, not secrets.
    if (/^(?:m-|p-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(word))
      continue;
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(word)) continue;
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

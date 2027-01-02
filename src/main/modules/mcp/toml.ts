// A small TOML reader for Codex's config.toml. It understands tables, dotted
// keys, strings, arrays and inline tables, which is what Codex writes. The
// result is narrowed at once by readCodexToml: only MCP server names, the
// command's program name, the URL host, env and header names with whether
// their values are literals, and the project folder names are returned.

import type { Scanner } from './json';
import {
  argScanner,
  commandName,
  envValue,
  SECRET_NAME,
  urlScanner,
} from './secrets';

export class TomlError extends Error {}

type Table = Record<string, unknown>;
const table = (): Table => Object.create(null) as Table;
const MAX_DEPTH = 32;

export function parseToml(src: string): Table {
  let i = 0;
  const root = table();
  let current = root;
  const fail = (): never => {
    throw new TomlError('Not valid TOML.');
  };
  const peek = (n = 0) => src[i + n] ?? '';
  const ws = () => {
    while (peek() === ' ' || peek() === '\t') i++;
  };
  const comment = () => {
    if (peek() === '#') while (i < src.length && peek() !== '\n') i++;
  };
  const eol = () => {
    ws();
    comment();
    if (peek() === '\r') i++;
    if (i < src.length && peek() !== '\n') fail();
    i++;
  };
  const blank = () => {
    for (;;) {
      ws();
      comment();
      if (peek() === '\r' || peek() === '\n') i++;
      else return;
    }
  };
  const hex = (n: number) => {
    const h = src.slice(i, i + n);
    if (!/^[0-9a-fA-F]+$/.test(h) || h.length !== n) fail();
    i += n;
    return String.fromCodePoint(parseInt(h, 16));
  };
  const basic = (multi: boolean): string => {
    let out = '';
    if (multi && peek() === '\r') i++;
    if (multi && peek() === '\n') i++;
    for (;;) {
      if (i >= src.length) fail();
      const c = peek();
      if (multi ? src.startsWith('"""', i) : c === '"') {
        i += multi ? 3 : 1;
        // Up to two more quotes belong to the text: """a"""" is a" .
        for (let extra = 0; multi && extra < 2 && peek() === '"'; extra++) {
          out += '"';
          i++;
        }
        return out;
      }
      if (c === '\\') {
        const e = peek(1);
        i += 2;
        if (e === 'u') out += hex(4);
        else if (e === 'U') out += hex(8);
        else if (multi && /[\s]/.test(e)) {
          i--;
          while (/\s/.test(peek())) i++;
        } else {
          const map: Record<string, string> = {
            b: '\b',
            t: '\t',
            n: '\n',
            f: '\f',
            r: '\r',
            '"': '"',
            '\\': '\\',
            e: '\x1b',
          };
          if (!(e in map)) fail();
          out += map[e];
        }
        continue;
      }
      if (!multi && c === '\n') fail();
      out += c;
      i++;
    }
  };
  const literal = (multi: boolean): string => {
    if (multi && peek() === '\r') i++;
    if (multi && peek() === '\n') i++;
    const close = multi ? "'''" : "'";
    const end = src.indexOf(close, i);
    if (end < 0) fail();
    let out = src.slice(i, end);
    if (!multi && out.includes('\n')) fail();
    i = end + close.length;
    for (let extra = 0; multi && extra < 2 && peek() === "'"; extra++) {
      out += "'";
      i++;
    }
    return out;
  };
  const string = (): string | null => {
    for (const [open, read] of [
      ['"""', () => basic(true)],
      ['"', () => basic(false)],
      ["'''", () => literal(true)],
      ["'", () => literal(false)],
    ] as const)
      if (src.startsWith(open, i)) {
        i += open.length;
        return read();
      }
    return null;
  };
  const keyPart = (): string => {
    ws();
    const quoted = peek() === '"' || peek() === "'" ? string() : null;
    if (quoted !== null) return quoted;
    const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i, i + 256));
    if (!m) fail();
    i += m![0].length;
    return m![0];
  };
  const key = (): string[] => {
    const parts = [keyPart()];
    ws();
    while (peek() === '.') {
      i++;
      parts.push(keyPart());
      ws();
    }
    return parts;
  };
  const descend = (from: Table, parts: string[]): Table => {
    let t = from;
    for (const p of parts) {
      let next = t[p];
      if (Array.isArray(next)) next = next[next.length - 1];
      if (!next || typeof next !== 'object') {
        next = table();
        t[p] = next;
      }
      t = next as Table;
    }
    return t;
  };
  const value = (depth: number): unknown => {
    if (depth > MAX_DEPTH) fail();
    const s = string();
    if (s !== null) return s;
    if (peek() === '[') {
      i++;
      const out: unknown[] = [];
      for (;;) {
        blank();
        if (peek() === ']') {
          i++;
          return out;
        }
        out.push(value(depth + 1));
        blank();
        if (peek() === ',') i++;
        else if (peek() !== ']') fail();
      }
    }
    if (peek() === '{') {
      i++;
      const out = table();
      ws();
      if (peek() === '}') {
        i++;
        return out;
      }
      for (;;) {
        const parts = key();
        ws();
        if (peek() !== '=') fail();
        i++;
        ws();
        const last = parts.pop()!;
        descend(out, parts)[last] = value(depth + 1);
        ws();
        if (peek() === ',') {
          i++;
          continue;
        }
        if (peek() === '}') {
          i++;
          return out;
        }
        fail();
      }
    }
    const m = /^[^\s,\]}#]+/.exec(src.slice(i, i + 128));
    if (!m) fail();
    i += m![0].length;
    const raw = m![0];
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    const n = Number(raw.replace(/_/g, ''));
    return Number.isFinite(n) ? n : raw;
  };
  if (src.charCodeAt(0) === 0xfeff) i = 1;
  for (;;) {
    blank();
    if (i >= src.length) return root;
    if (peek() === '[') {
      const array = peek(1) === '[';
      i += array ? 2 : 1;
      const parts = key();
      if (array) {
        if (!src.startsWith(']]', i)) fail();
        i += 2;
        const last = parts.pop()!;
        const parent = descend(root, parts);
        const list = Array.isArray(parent[last])
          ? (parent[last] as Table[])
          : [];
        parent[last] = list;
        current = table();
        list.push(current);
      } else {
        if (peek() !== ']') fail();
        i++;
        current = descend(root, parts);
      }
      eol();
      continue;
    }
    const parts = key();
    ws();
    if (peek() !== '=') fail();
    i++;
    ws();
    const last = parts.pop()!;
    descend(current, parts)[last] = value(0);
    eol();
  }
}

const scan = (s: Scanner, v: unknown) => {
  if (typeof v === 'string') s.push(v);
  return s.result();
};
function names(v: unknown): Record<string, unknown> {
  const out = table();
  if (v && typeof v === 'object' && !Array.isArray(v))
    for (const [k, x] of Object.entries(v))
      out[k] = typeof x === 'number' ? 'literal' : scan(envValue(), x);
  return out;
}

/** Keys of a server that name an environment variable, not hold a secret. */
const ENV_NAME_KEY = /(?:^|[-_])(?:env|vars?)(?:[-_]|$)/i;

/**
 * Secret-looking keys written straight in the server table, such as an inline
 * `bearer_token = "..."`. Only the key name and whether a value is set are kept;
 * `bearer_token_env_var` (the name of a variable) is not a secret.
 */
function inline(s: Table): Table {
  const out = table();
  for (const [k, x] of Object.entries(s))
    if (
      SECRET_NAME.test(k) &&
      !ENV_NAME_KEY.test(k) &&
      (typeof x === 'string' || typeof x === 'number')
    )
      out[k] = typeof x === 'number' ? 'literal' : scan(envValue(), x);
  return out;
}

export interface CodexConfig {
  servers: Record<string, Record<string, unknown>>;
  projects: string[];
}

/** The MCP servers and project folders of a Codex config.toml, narrowed. */
export function readCodexToml(text: string): CodexConfig {
  const parsed = parseToml(text);
  const servers: Record<string, Record<string, unknown>> = {};
  const list = parsed.mcp_servers;
  if (list && typeof list === 'object' && !Array.isArray(list))
    for (const [name, raw] of Object.entries(list)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const s = raw as Table;
      const out = table();
      if (typeof s.type === 'string') out.type = s.type.slice(0, 32);
      if ('command' in s) out.command = scan(commandName(), s.command);
      if ('url' in s) out.url = scan(urlScanner(), s.url);
      if (Array.isArray(s.args))
        out.args = s.args.map((a) => scan(argScanner(), a));
      out.env = names(s.env);
      out.headers = names(s.http_headers ?? s.headers);
      out.inline = inline(s);
      if (s.enabled === false) out.enabled = false;
      servers[name] = out;
    }
  const projects =
    parsed.projects && typeof parsed.projects === 'object'
      ? Object.keys(parsed.projects)
      : [];
  return { servers, projects };
}

// Scanners that look at a config value one character at a time and keep only
// a summary: a command's program name, a URL's host, whether an env value is
// a literal or a ${VAR} reference, and the names of flags that carry a
// secret. Values themselves (tokens, passwords, arguments, URLs) are never
// returned, so they cannot reach the window, a log or the cache.

import type { Scanner } from './json';

/** Names that suggest the value is a secret. */
export const SECRET_NAME =
  /token|secret|passw|pwd|api[-_]?key|access[-_]?key|private[-_]?key|auth|credential|bearer|cookie|session|(?:^|[-_])key(?:$|[-_])|^pat$/i;

const NAME_CHARS = /^[\w.@+-]{1,64}$/;

/** The program name of a command: `C:\Program Files\nodejs\node.exe` -> `node.exe`, `npx -y pkg` -> `npx`. */
export function commandName(): Scanner {
  let first = '';
  let firstDone = false;
  let separatorFirst = false;
  let segment = '';
  let segmentDone = false;
  let frozen = false;
  let afterSpace = false;
  return {
    push(text) {
      for (const c of text) {
        if (frozen) return;
        const space = /\s/.test(c);
        if (afterSpace && c === '-') {
          // Flags follow: nothing after this point is a program name.
          frozen = true;
          return;
        }
        afterSpace = space;
        if (!firstDone) {
          if (space) firstDone = true;
          else if (c === '/' || c === '\\') separatorFirst = true;
          else if (first.length < 64) first += c;
        }
        if (c === '/' || c === '\\') {
          segment = '';
          segmentDone = false;
        } else if (space) segmentDone = segment.length > 0;
        else if (!segmentDone && segment.length < 64) segment += c;
      }
    },
    result() {
      const name = firstDone && !separatorFirst ? first : segment;
      const clean = name.replace(/^["']|["']$/g, '');
      return NAME_CHARS.test(clean) ? clean : '';
    },
  };
}

export interface UrlInfo {
  host: string;
  userinfo: boolean;
  /** Names of query parameters that look like secrets. */
  query: string[];
}

/** A URL's host, whether it has user info and which query names look secret. */
export function urlScanner(keepHost = true): Scanner & { info(): UrlInfo } {
  let state:
    | 'scheme'
    | 'slash1'
    | 'slash2'
    | 'authority'
    | 'path'
    | 'qname'
    | 'qvalue'
    | 'opaque'
    | 'fragment' = 'scheme';
  let scheme = 0;
  let host = '';
  let userinfo = false;
  let qname = '';
  const query: string[] = [];
  const endName = () => {
    if (qname && SECRET_NAME.test(qname) && query.length < 5)
      query.push(qname.slice(0, 40));
    qname = '';
  };
  const info = (): UrlInfo => {
    if (state === 'qname' || state === 'qvalue') endName();
    // Anything after the host is a port and is dropped, numeric or not.
    const bare = (
      host.startsWith('[') ? host.slice(1).split(']')[0]! : host.split(':')[0]!
    ).toLowerCase();
    return {
      host: keepHost && /^[a-z0-9.:-]{1,253}$/.test(bare) ? bare : '',
      userinfo,
      query: [...new Set(query)],
    };
  };
  return {
    push(text) {
      for (const c of text) {
        switch (state) {
          case 'scheme':
            if (c === ':' && scheme > 0) state = 'slash1';
            else if (/[A-Za-z0-9+.-]/.test(c) && scheme < 32) scheme++;
            else state = 'opaque';
            break;
          case 'slash1':
            state = c === '/' ? 'slash2' : 'opaque';
            break;
          case 'slash2':
            state = c === '/' ? 'authority' : 'opaque';
            break;
          case 'authority':
            if (c === '@') {
              // What came before '@' was user info: it is dropped here.
              userinfo = true;
              host = '';
            } else if (c === '/') state = 'path';
            else if (c === '?') state = 'qname';
            else if (c === '#') state = 'fragment';
            else if (host.length < 260) host += c;
            break;
          case 'path':
            if (c === '?') state = 'qname';
            else if (c === '#') state = 'fragment';
            break;
          case 'qname':
            if (c === '=') state = 'qvalue';
            else if (c === '&') endName();
            else if (c === '#') {
              endName();
              state = 'fragment';
            } else if (qname.length < 64) qname += c;
            break;
          case 'qvalue':
            if (c === '&') {
              endName();
              state = 'qname';
            } else if (c === '#') {
              endName();
              state = 'fragment';
            }
            break;
          default:
            return;
        }
      }
    },
    result: () => info(),
    info,
  };
}

export type EnvValue = 'literal' | 'ref' | '';

/** 'ref' for `${VAR}`, `$VAR` or `%VAR%`, 'literal' for any other non-empty value. */
export function envValue(): Scanner {
  let length = 0;
  let ref = false;
  let space = false;
  return {
    push(text) {
      for (const c of text) {
        if (length === 0) ref = c === '$' || c === '%';
        if (/\s/.test(c)) space = true;
        length++;
      }
    },
    result: (): EnvValue =>
      length === 0 ? '' : ref && !space ? 'ref' : 'literal',
  };
}

export interface ArgInfo {
  /** The flag name, e.g. `--api-key`, or '' when the argument is not a flag. */
  flag: string;
  /** The flag carries its value inline: `--api-key=...`. */
  inline: boolean;
  /** An argument that is not a flag: possibly the value of the flag before it. */
  plain: boolean;
  userinfo: boolean;
  query: string[];
  bearer: boolean;
  /**
   * The name of an argument shaped `NAME=value` (as after `-e`) or
   * `Name: value` (a header), when the value is not empty; else ''.
   */
  named: string;
}

/** One command-line argument: only its flag name and secret hints are kept. */
export function argScanner(): Scanner {
  let length = 0;
  let flag = '';
  let flagMode = false;
  let flagEnded = false;
  let inline = false;
  let window = '';
  let bearer = false;
  // `--flag=value`: the value is scanned as a URL like a plain argument.
  let afterEquals = false;
  // `NAME=value` or `Name: value`: the name, its end and whether a value follows.
  let lead = '';
  let leadState: 'name' | 'value' | 'filled' | 'none' = 'name';
  const url = urlScanner(false);
  return {
    push(text) {
      for (const c of text) {
        if (length++ === 0 && c === '-') flagMode = true;
        if (flagMode) {
          if (flagEnded) {
            inline = true;
            if (afterEquals) url.push(c);
          } else if (c === '=') flagEnded = afterEquals = true;
          else if (/[\w-]/.test(c) && flag.length < 64) flag += c;
          else flagEnded = true;
        } else url.push(c);
        if (leadState === 'name') {
          if ((c === '=' || c === ':') && lead) leadState = 'value';
          else if (/[\w.-]/.test(c) && lead.length < 64) lead += c;
          else leadState = 'none';
        } else if (leadState === 'value' && !/\s/.test(c))
          // `${VAR}`, `$VAR` or `%VAR%` is a reference, not an inline value.
          leadState = c === '$' || c === '%' ? 'none' : 'filled';
        if (window === 'bearer ' && !/\s/.test(c)) bearer = true;
        window = (window + c.toLowerCase()).slice(-7);
      }
    },
    result(): ArgInfo {
      const u = url.info();
      return {
        flag: flagMode ? flag : '',
        inline,
        plain: !flagMode && length > 0,
        userinfo: u.userinfo,
        query: u.query,
        bearer,
        named: !flagMode && leadState === 'filled' ? lead : '',
      };
    },
  };
}

const keyName = (k: string) => k.replace(/[^\w.@:/-]/g, '').slice(0, 80);

/** The secrets an argument list carries inline, by flag name only. */
export function argSecrets(args: ArgInfo[]): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    const next = args[i + 1];
    if (a.flag && SECRET_NAME.test(a.flag) && (a.inline || next?.plain))
      out.push(`args ${keyName(a.flag)}`);
    if (a.userinfo) out.push('args URL user info');
    for (const q of a.query) out.push(`args URL ?${keyName(q)}`);
    if (a.bearer) out.push('args Bearer');
    if (a.named && !a.bearer && SECRET_NAME.test(a.named))
      out.push(`args ${keyName(a.named)}`);
  });
  return [...new Set(out)];
}

export interface ServerFacts {
  transport: 'command' | 'url' | null;
  target: string;
  secrets: string[];
  disabled: boolean;
}

const isArg = (v: unknown): v is ArgInfo =>
  !!v && typeof v === 'object' && 'flag' in v && 'plain' in v;
const isUrl = (v: unknown): v is UrlInfo =>
  !!v && typeof v === 'object' && 'host' in v && 'userinfo' in v;
function values(v: unknown): Record<string, EnvValue> {
  const out: Record<string, EnvValue> = {};
  if (v && typeof v === 'object' && !Array.isArray(v))
    for (const [k, x] of Object.entries(v))
      // A number (TOKEN: 123456) is as literal as a string.
      out[k] =
        x === 'literal' || x === 'ref'
          ? x
          : typeof x === 'number'
            ? 'literal'
            : '';
  return out;
}

/** Turns a narrowed server object (from JSON or TOML) into the facts shown. */
export function serverFacts(raw: Record<string, unknown>): ServerFacts {
  const type = typeof raw.type === 'string' ? raw.type.toLowerCase() : '';
  const command = typeof raw.command === 'string' ? raw.command : null;
  const url = isUrl(raw.url) ? raw.url : null;
  const transport =
    type === 'stdio' || type === 'command' || type === 'local'
      ? 'command'
      : /^(http|sse|streamable[-_]?http|url|remote|ws)$/.test(type)
        ? 'url'
        : 'command' in raw
          ? 'command'
          : 'url' in raw
            ? 'url'
            : null;
  const secrets: string[] = [];
  for (const [k, v] of Object.entries(values(raw.env)))
    if (v === 'literal' && SECRET_NAME.test(k))
      secrets.push(`env ${keyName(k)}`);
  for (const [k, v] of Object.entries(values(raw.headers)))
    if (v === 'literal' && (SECRET_NAME.test(k) || /^x-/i.test(k)))
      secrets.push(`headers ${keyName(k)}`);
  for (const [k, v] of Object.entries(values(raw.inline)))
    if (v === 'literal' && SECRET_NAME.test(k))
      secrets.push(`config ${keyName(k)}`);
  if (url?.userinfo) secrets.push('url user info');
  for (const q of url?.query ?? []) secrets.push(`url ?${keyName(q)}`);
  const args = Array.isArray(raw.args) ? raw.args.filter(isArg) : [];
  secrets.push(...argSecrets(args));
  return {
    transport,
    target:
      transport === 'url' ? (url?.host ?? '') : command === null ? '' : command,
    secrets: [...new Set(secrets)],
    disabled: raw.disabled === true || raw.enabled === false,
  };
}

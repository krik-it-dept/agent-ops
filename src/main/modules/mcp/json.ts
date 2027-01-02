// A streaming JSON reader that keeps only what a policy asks for. Text is fed
// in chunks as it arrives (from a file or from Orca's output); a string the
// policy does not want is skipped character by character and never stored,
// and a wanted string can go through a scanner that keeps only a summary
// (a command name, a URL host, whether a value is a literal). The whole
// document is never held: only the narrowed tree is.

export type JsonPath = readonly string[];

/** Gets a string's characters one chunk at a time and keeps only a summary. */
export interface Scanner {
  push(text: string): void;
  result(): unknown;
}

/** 'keep' stores the string (capped), 'presence' stores '' in its place. */
export type StringMode = 'keep' | 'presence' | Scanner;

export interface JsonPolicy {
  /** Whether a value at this path is stored at all. Array items are '[]'. */
  wanted(path: JsonPath): boolean;
  /** How a wanted string value is stored. */
  string(path: JsonPath): StringMode;
}

export class JsonError extends Error {}

export const KEEP_MAX = 1024;
export const KEY_MAX = 1024;
const MAX_DEPTH = 64;
const LITERAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
// eslint-disable-next-line no-control-regex
const SPECIAL = /["\\\u0000-\u001f]/g;

type Container = Record<string, unknown> | unknown[];
interface Frame {
  kind: 'object' | 'array';
  value: Container | null;
  path: JsonPath;
  key: string;
  /** object: key | colon | value | next; array: first | value | next */
  state: 'key' | 'colon' | 'value' | 'next' | 'first' | 'open';
}

const record = (): Record<string, unknown> =>
  Object.create(null) as Record<string, unknown>;

export class NarrowJson {
  private readonly stack: Frame[] = [];
  private root: unknown = undefined;
  private done = false;
  /** String state: null outside a string. */
  private str: {
    key: boolean;
    mode: StringMode | 'skip';
    text: string;
    escape: '' | '\\' | 'u';
    hex: string;
  } | null = null;
  private literal = '';

  constructor(private readonly policy: JsonPolicy) {}

  private fail(): never {
    throw new JsonError('Not valid JSON.');
  }

  private childPath(): JsonPath {
    const top = this.stack[this.stack.length - 1];
    if (!top) return [];
    return [...top.path, top.kind === 'array' ? '[]' : top.key];
  }

  private parentWants(): boolean {
    const top = this.stack[this.stack.length - 1];
    return !top || top.value !== null;
  }

  /** Checks that a value may start here and moves the parent on. */
  private beginValue(): void {
    if (this.done) this.fail();
    const top = this.stack[this.stack.length - 1];
    if (!top) return;
    if (top.kind === 'object' && top.state !== 'value') this.fail();
    if (top.kind === 'array' && top.state !== 'first' && top.state !== 'value')
      this.fail();
  }

  private place(value: unknown, keep: boolean): void {
    const top = this.stack[this.stack.length - 1];
    if (!top) {
      this.root = keep ? value : undefined;
      this.done = true;
      return;
    }
    if (keep && top.value) {
      if (Array.isArray(top.value)) top.value.push(value);
      else top.value[top.key] = value;
    }
    top.state = 'next';
  }

  private finishLiteral(): void {
    if (!this.literal) return;
    const text = this.literal;
    this.literal = '';
    let value: unknown;
    if (text === 'true') value = true;
    else if (text === 'false') value = false;
    else if (text === 'null') value = null;
    else if (LITERAL.test(text)) value = Number(text);
    else this.fail();
    const path = this.childPath();
    this.place(value, this.parentWants() && this.policy.wanted(path));
  }

  private startString(): void {
    const top = this.stack[this.stack.length - 1];
    if (
      top?.kind === 'object' &&
      (top.state === 'key' || top.state === 'open')
    ) {
      this.str = { key: true, mode: 'keep', text: '', escape: '', hex: '' };
      return;
    }
    this.beginValue();
    const path = this.childPath();
    const wanted = this.parentWants() && this.policy.wanted(path);
    this.str = {
      key: false,
      mode: wanted ? this.policy.string(path) : 'skip',
      text: '',
      escape: '',
      hex: '',
    };
  }

  private char(c: string): void {
    const s = this.str!;
    if (s.key) {
      if (s.text.length < KEY_MAX) s.text += c;
    } else if (s.mode === 'keep') {
      if (s.text.length < KEEP_MAX) s.text += c;
    } else if (typeof s.mode === 'object') s.mode.push(c);
  }

  private endString(): void {
    const s = this.str!;
    this.str = null;
    if (s.key) {
      const top = this.stack[this.stack.length - 1]!;
      top.key = s.text;
      top.state = 'colon';
      return;
    }
    if (s.mode === 'skip') return this.place('', false);
    this.place(
      s.mode === 'keep' ? s.text : s.mode === 'presence' ? '' : s.mode.result(),
      true,
    );
  }

  /** Feeds the next chunk of text. */
  write(text: string): void {
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      const s = this.str;
      if (s) {
        if (s.escape === 'u') {
          if (!/[0-9a-fA-F]/.test(c)) this.fail();
          s.hex += c;
          if (s.hex.length === 4) {
            this.char(String.fromCharCode(parseInt(s.hex, 16)));
            s.escape = '';
            s.hex = '';
          }
        } else if (s.escape === '\\') {
          s.escape = '';
          const map: Record<string, string> = {
            '"': '"',
            '\\': '\\',
            '/': '/',
            b: '\b',
            f: '\f',
            n: '\n',
            r: '\r',
            t: '\t',
          };
          if (c === 'u') s.escape = 'u';
          else if (c in map) this.char(map[c]!);
          else this.fail();
        } else if (c === '\\') s.escape = '\\';
        else if (c === '"') this.endString();
        else if (c < ' ') this.fail();
        else if (s.mode === 'skip' || s.mode === 'presence') {
          // Skip a run of plain characters at once; nothing is stored.
          SPECIAL.lastIndex = i;
          const stop = SPECIAL.exec(text);
          i = stop ? stop.index - 1 : text.length - 1;
        } else this.char(c);
        continue;
      }
      if (/[-+.\w]/.test(c)) {
        if (!this.literal) this.beginValue();
        if (this.literal.length >= 64) this.fail();
        this.literal += c;
        continue;
      }
      this.finishLiteral();
      if (c === ' ' || c === '\n' || c === '\r' || c === '\t') continue;
      if (c === '\ufeff' && !this.stack.length && this.root === undefined)
        continue;
      const top = this.stack[this.stack.length - 1];
      if (c === '"') this.startString();
      else if (c === '{' || c === '[') {
        this.beginValue();
        if (this.stack.length >= MAX_DEPTH) this.fail();
        const path = this.childPath();
        const wanted = this.parentWants() && this.policy.wanted(path);
        this.stack.push({
          kind: c === '{' ? 'object' : 'array',
          value: wanted ? (c === '{' ? record() : []) : null,
          path,
          key: '',
          state: 'open',
        });
        if (c === '[') this.stack[this.stack.length - 1]!.state = 'first';
      } else if (c === '}' || c === ']') {
        if (!top) this.fail();
        const kind = c === '}' ? 'object' : 'array';
        if (top.kind !== kind) this.fail();
        if (
          top.state !== 'next' &&
          top.state !== 'open' &&
          top.state !== 'first'
        )
          this.fail();
        this.stack.pop();
        this.place(top.value, top.value !== null);
      } else if (c === ':') {
        if (top?.kind !== 'object' || top.state !== 'colon') this.fail();
        top.state = 'value';
      } else if (c === ',') {
        if (!top || top.state !== 'next') this.fail();
        top.state = top.kind === 'object' ? 'key' : 'value';
      } else this.fail();
    }
  }

  /** The narrowed value; throws when the text was not complete JSON. */
  end(): unknown {
    this.finishLiteral();
    if (this.str || this.stack.length || !this.done) this.fail();
    return this.root;
  }
}

/** Narrows a whole string at once (tests and small inputs). */
export function narrowJson(text: string, policy: JsonPolicy): unknown {
  const parser = new NarrowJson(policy);
  parser.write(text);
  return parser.end();
}

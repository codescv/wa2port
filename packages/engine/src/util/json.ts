/**
 * Minimal `kotlinx.serialization.json.JsonElement` look-alike: a strict RFC 8259 parser that keeps
 * the raw text of number literals (so `intOrNull` / `longOrNull` behave like kotlinx on `"1.0"` vs
 * `1`), insertion-ordered objects, and the exact kotlinx compact printer (`JsonElement.toString()`).
 */
export type JsonElement = JsonObject | JsonArray | JsonPrimitive;

export class JsonPrimitive {
  constructor(
    /** Raw content: string value (unescaped) or the literal token text (`12`, `1.5e3`, `true`, `null`). */
    readonly content: string,
    readonly isString: boolean,
  ) {}

  get isNull(): boolean {
    return !this.isString && this.content === 'null';
  }

  toString(): string {
    return this.isString ? printQuoted(this.content) : this.content;
  }
}

export const JsonNull = new JsonPrimitive('null', false);

export class JsonObject {
  readonly map: Map<string, JsonElement>;
  constructor(entries?: Iterable<readonly [string, JsonElement]> | Map<string, JsonElement>) {
    this.map = new Map(entries ?? []);
  }

  get(key: string): JsonElement | undefined {
    return this.map.get(key);
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get size(): number {
    return this.map.size;
  }

  toString(): string {
    const parts: string[] = [];
    for (const [k, v] of this.map) parts.push(`${printQuoted(k)}:${v.toString()}`);
    return `{${parts.join(',')}}`;
  }
}

export class JsonArray {
  constructor(readonly items: JsonElement[] = []) {}

  get size(): number {
    return this.items.length;
  }

  toString(): string {
    return `[${this.items.map((e) => e.toString()).join(',')}]`;
  }
}

export class JsonParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SerializationException';
  }
}

// -------------------------------------------------------------------------------------- builders

export const J = {
  str(s: string | null | undefined): JsonPrimitive {
    return s == null ? JsonNull : new JsonPrimitive(s, true);
  },
  /** Integer (Int / Long) literal. */
  int(n: number | null | undefined): JsonPrimitive {
    return n == null ? JsonNull : new JsonPrimitive(String(Math.trunc(n)), false);
  },
  bool(b: boolean | null | undefined): JsonPrimitive {
    return b == null ? JsonNull : new JsonPrimitive(b ? 'true' : 'false', false);
  },
  /** Raw numeric literal (already formatted). */
  raw(text: string): JsonPrimitive {
    return new JsonPrimitive(text, false);
  },
  obj(entries: ReadonlyArray<readonly [string, JsonElement]>): JsonObject {
    return new JsonObject(entries);
  },
  arr(items: JsonElement[]): JsonArray {
    return new JsonArray(items);
  },
};

// -------------------------------------------------------------------------------------- accessors

export function isObject(e: JsonElement | undefined | null): e is JsonObject {
  return e instanceof JsonObject;
}

export function isArray(e: JsonElement | undefined | null): e is JsonArray {
  return e instanceof JsonArray;
}

export function isPrimitive(e: JsonElement | undefined | null): e is JsonPrimitive {
  return e instanceof JsonPrimitive;
}

/** kotlinx `contentOrNull` (null for JsonNull). */
export function contentOrNull(e: JsonElement | undefined | null): string | null {
  if (!(e instanceof JsonPrimitive) || e.isNull) return null;
  return e.content;
}

/** kotlinx `longOrNull`: integer literal content (quoted or not) within Long range. */
export function longOrNull(e: JsonElement | undefined | null): number | null {
  if (!(e instanceof JsonPrimitive) || e.isNull) return null;
  const s = e.content;
  if (!/^-?\d+$/.test(s)) return null;
  const b = BigInt(s);
  if (b > 9223372036854775807n || b < -9223372036854775808n) return null;
  return Number(b);
}

/** kotlinx `intOrNull`. */
export function intOrNull(e: JsonElement | undefined | null): number | null {
  const l = longOrNull(e);
  if (l === null || l > 2147483647 || l < -2147483648) return null;
  return l;
}

/** kotlinx `booleanOrNull` (`content.toBooleanStrictOrNull()`: exactly `true` / `false`). */
export function booleanOrNull(e: JsonElement | undefined | null): boolean | null {
  if (!(e instanceof JsonPrimitive) || e.isNull) return null;
  const s = e.content;
  return s === 'true' ? true : s === 'false' ? false : null;
}

/** kotlinx `doubleOrNull` (`content.toDouble()`). */
export function doubleOrNull(e: JsonElement | undefined | null): number | null {
  if (!(e instanceof JsonPrimitive) || e.isNull) return null;
  const s = e.content.trim();
  if (!/^[+-]?(NaN|Infinity|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?[fFdD]?)$/.test(s)) return null;
  return Number(s.replace(/[fFdD]$/, ''));
}

export function floatOrNull(e: JsonElement | undefined | null): number | null {
  const d = doubleOrNull(e);
  return d === null ? null : Math.fround(d);
}

// -------------------------------------------------------------------------------------- printer

const ESCAPES: string[] = (() => {
  const t: string[] = new Array(93).fill('');
  for (let c = 0; c < 0x20; c++) t[c] = `\\u${c.toString(16).padStart(4, '0')}`;
  t[0x08] = '\\b';
  t[0x09] = '\\t';
  t[0x0a] = '\\n';
  t[0x0c] = '\\f';
  t[0x0d] = '\\r';
  t[0x22] = '\\"';
  t[0x5c] = '\\\\';
  return t;
})();

/** kotlinx `printQuoted`. */
export function printQuoted(s: string): string {
  let out = '"';
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < ESCAPES.length && ESCAPES[c] !== '') {
      out += s.slice(last, i) + ESCAPES[c];
      last = i + 1;
    }
  }
  return `${out}${s.slice(last)}"`;
}

// -------------------------------------------------------------------------------------- parser

/**
 * Strict parse (`Json.parseToJsonElement`). Throws [JsonParseError] on malformed input. With
 * [lenient] (`isLenient = true`) unquoted keys / literal values are accepted as strings.
 */
export function parseJson(text: string, lenient = false): JsonElement {
  const p = new Parser(text, lenient);
  p.ws();
  const v = p.value(0);
  p.ws();
  if (p.i !== text.length) p.fail('Expected EOF after parsing');
  return v;
}

/** Returns null instead of throwing. */
export function parseJsonOrNull(text: string): JsonElement | null {
  try {
    return parseJson(text);
  } catch {
    return null;
  }
}

class Parser {
  i = 0;
  constructor(
    private readonly s: string,
    private readonly lenient = false,
  ) {}

  fail(msg: string): never {
    throw new JsonParseError(`${msg} at offset ${this.i}`);
  }

  ws(): void {
    const s = this.s;
    while (this.i < s.length) {
      const c = s.charCodeAt(this.i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) this.i++;
      else break;
    }
  }

  value(depth: number): JsonElement {
    if (depth > 512) this.fail('Too deep');
    const s = this.s;
    if (this.i >= s.length) this.fail('Unexpected EOF');
    const c = s[this.i]!;
    if (c === '{') return this.object(depth);
    if (c === '[') return this.array(depth);
    if (c === '"') return new JsonPrimitive(this.string(), true);
    return this.literal();
  }

  object(depth: number): JsonObject {
    const m = new Map<string, JsonElement>();
    this.i++;
    this.ws();
    if (this.s[this.i] === '}') {
      this.i++;
      return new JsonObject(m);
    }
    for (;;) {
      this.ws();
      let k: string;
      if (this.s[this.i] === '"') k = this.string();
      else if (this.lenient) {
        const lit = this.literal();
        k = lit.content;
      } else this.fail('Expected string key');
      this.ws();
      if (this.s[this.i] !== ':') this.fail("Expected ':'");
      this.i++;
      this.ws();
      m.set(k, this.value(depth + 1));
      this.ws();
      const c = this.s[this.i];
      if (c === ',') {
        this.i++;
        this.ws();
        if (this.s[this.i] === '}') this.fail('Trailing comma');
        continue;
      }
      if (c === '}') {
        this.i++;
        return new JsonObject(m);
      }
      this.fail("Expected ',' or '}'");
    }
  }

  array(depth: number): JsonArray {
    const items: JsonElement[] = [];
    this.i++;
    this.ws();
    if (this.s[this.i] === ']') {
      this.i++;
      return new JsonArray(items);
    }
    for (;;) {
      this.ws();
      items.push(this.value(depth + 1));
      this.ws();
      const c = this.s[this.i];
      if (c === ',') {
        this.i++;
        this.ws();
        if (this.s[this.i] === ']') this.fail('Trailing comma');
        continue;
      }
      if (c === ']') {
        this.i++;
        return new JsonArray(items);
      }
      this.fail("Expected ',' or ']'");
    }
  }

  string(): string {
    const s = this.s;
    this.i++; // opening quote
    let out = '';
    let start = this.i;
    for (;;) {
      if (this.i >= s.length) this.fail('Unterminated string');
      const c = s.charCodeAt(this.i);
      if (c === 0x22) {
        out += s.slice(start, this.i);
        this.i++;
        return out;
      }
      if (c === 0x5c) {
        out += s.slice(start, this.i);
        this.i++;
        const e = s[this.i];
        this.i++;
        switch (e) {
          case '"':
            out += '"';
            break;
          case '\\':
            out += '\\';
            break;
          case '/':
            out += '/';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case 'n':
            out += '\n';
            break;
          case 'r':
            out += '\r';
            break;
          case 't':
            out += '\t';
            break;
          case 'u': {
            const hex = s.slice(this.i, this.i + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail('Bad unicode escape');
            out += String.fromCharCode(parseInt(hex, 16));
            this.i += 4;
            break;
          }
          default:
            this.fail('Invalid escape');
        }
        start = this.i;
        continue;
      }
      this.i++;
    }
  }

  literal(): JsonPrimitive {
    const s = this.s;
    const start = this.i;
    while (this.i < s.length) {
      const c = s[this.i]!;
      if (c === ',' || c === '}' || c === ']' || c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ':' || c === '"' || c === '{' || c === '[') break;
      this.i++;
    }
    const tok = s.slice(start, this.i);
    if (tok === 'true' || tok === 'false' || tok === 'null') return tok === 'null' ? JsonNull : new JsonPrimitive(tok, false);
    if (this.lenient && tok.length > 0) return new JsonPrimitive(tok, false);
    if (!/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(tok)) {
      this.i = start;
      this.fail(`Unexpected token '${tok.slice(0, 16)}'`);
    }
    return new JsonPrimitive(tok, false);
  }
}

// -------------------------------------------------------------------------------------- conversion

/** Converts a plain JS value (from `JSON.parse` or literals) into a [JsonElement] tree. */
export function fromPlain(v: unknown): JsonElement {
  if (v === null || v === undefined) return JsonNull;
  if (typeof v === 'string') return new JsonPrimitive(v, true);
  if (typeof v === 'number') return new JsonPrimitive(Number.isInteger(v) ? String(v) : String(v), false);
  if (typeof v === 'boolean') return new JsonPrimitive(v ? 'true' : 'false', false);
  if (Array.isArray(v)) return new JsonArray(v.map(fromPlain));
  if (v instanceof JsonObject || v instanceof JsonArray || v instanceof JsonPrimitive) return v;
  const m = new Map<string, JsonElement>();
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) m.set(k, fromPlain(x));
  return new JsonObject(m);
}

/** Converts a [JsonElement] tree into plain JS values (numbers via `Number(content)`). */
export function toPlain(e: JsonElement): unknown {
  if (e instanceof JsonObject) {
    const o: Record<string, unknown> = {};
    for (const [k, v] of e.map) o[k] = toPlain(v);
    return o;
  }
  if (e instanceof JsonArray) return e.items.map(toPlain);
  if (e.isString) return e.content;
  if (e.isNull) return null;
  if (e.content === 'true') return true;
  if (e.content === 'false') return false;
  return Number(e.content);
}

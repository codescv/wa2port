import {
  JsonArray,
  JsonNull,
  JsonObject,
  JsonPrimitive,
  J,
  type JsonElement,
  booleanOrNull,
  contentOrNull,
  intOrNull,
  longOrNull,
  parseJson,
  JsonParseError,
} from './json.js';
import { formatJavaFloat } from '../script/value.js';

/**
 * Strongly-typed decoding helpers emulating `kotlinx.serialization` JSON tree decoding with
 * `ignoreUnknownKeys = true`, `coerceInputValues = false`, non-lenient.
 */
export class DecodeError extends JsonParseError {}

export function fail(path: string, msg: string): never {
  throw new DecodeError(`${msg} at path: ${path || '$'}`);
}

export function asObject(e: JsonElement | undefined, path: string): JsonObject {
  if (e instanceof JsonObject) return e;
  return fail(path, 'Expected JsonObject');
}

export function asArray(e: JsonElement | undefined, path: string): JsonArray {
  if (e instanceof JsonArray) return e;
  return fail(path, 'Expected JsonArray');
}

function prim(e: JsonElement | undefined, path: string): JsonPrimitive {
  if (e instanceof JsonPrimitive) return e;
  return fail(path, 'Expected JsonPrimitive');
}

export function decInt(e: JsonElement | undefined, path: string): number {
  const p = prim(e, path);
  if (p.isNull) fail(path, "Unexpected 'null' literal when non-nullable int was expected");
  const v = intOrNull(p);
  if (v === null) fail(path, `Failed to parse type 'int' for input '${p.content}'`);
  return v;
}

export function decLong(e: JsonElement | undefined, path: string): number {
  const p = prim(e, path);
  if (p.isNull) fail(path, "Unexpected 'null' literal when non-nullable long was expected");
  const v = longOrNull(p);
  if (v === null) fail(path, `Failed to parse type 'long' for input '${p.content}'`);
  return v;
}

export function decString(e: JsonElement | undefined, path: string): string {
  const p = prim(e, path);
  if (p.isNull) fail(path, "Unexpected 'null' literal when non-nullable string was expected");
  if (!p.isString) fail(path, 'String literal should be quoted');
  return p.content;
}

export function decBool(e: JsonElement | undefined, path: string): boolean {
  const p = prim(e, path);
  const c = p.content;
  if (c === 'true') return true;
  if (c === 'false') return false;
  return fail(path, `Failed to parse type 'boolean' for input '${c}'`);
}

export function decFloat(e: JsonElement | undefined, path: string): number {
  const p = prim(e, path);
  if (p.isNull) fail(path, "Unexpected 'null' literal when non-nullable float was expected");
  const s = p.content.trim();
  if (!/^[+-]?((\d+\.?\d*|\.\d+)([eE][+-]?\d+)?|NaN|Infinity)[fFdD]?$/.test(s)) fail(path, `Failed to parse type 'float' for input '${s}'`);
  const f = Math.fround(Number(s.replace(/[fFdD]$/, '')));
  if (!Number.isFinite(f)) fail(path, 'Unexpected special floating-point value');
  return f;
}

export function isNullEl(e: JsonElement | undefined): boolean {
  return e instanceof JsonPrimitive && e.isNull;
}

/** Field accessor: required when [def] is omitted, optional (default) otherwise. */
export class ObjReader {
  constructor(
    readonly obj: JsonObject,
    readonly path: string,
  ) {}

  static of(e: JsonElement | undefined, path: string): ObjReader {
    return new ObjReader(asObject(e, path), path);
  }

  private p(k: string): string {
    return this.path ? `${this.path}.${k}` : k;
  }

  has(k: string): boolean {
    return this.obj.has(k);
  }

  raw(k: string): JsonElement | undefined {
    return this.obj.get(k);
  }

  private need(k: string): JsonElement {
    const v = this.obj.get(k);
    if (v === undefined) fail(this.path, `Field '${k}' is required but it was missing`);
    return v;
  }

  int(k: string, def?: number): number {
    if (!this.obj.has(k) && def !== undefined) return def;
    return decInt(this.need(k), this.p(k));
  }

  long(k: string, def?: number): number {
    if (!this.obj.has(k) && def !== undefined) return def;
    return decLong(this.need(k), this.p(k));
  }

  str(k: string, def?: string): string {
    if (!this.obj.has(k) && def !== undefined) return def;
    return decString(this.need(k), this.p(k));
  }

  bool(k: string, def?: boolean): boolean {
    if (!this.obj.has(k) && def !== undefined) return def;
    return decBool(this.need(k), this.p(k));
  }

  float(k: string, def?: number): number {
    if (!this.obj.has(k) && def !== undefined) return def;
    return decFloat(this.need(k), this.p(k));
  }

  /** Nullable string with default null when absent. */
  strOrNull(k: string, required = false): string | null {
    if (!this.obj.has(k)) {
      if (required) fail(this.path, `Field '${k}' is required but it was missing`);
      return null;
    }
    const v = this.obj.get(k)!;
    return isNullEl(v) ? null : decString(v, this.p(k));
  }

  intOrNull(k: string): number | null {
    if (!this.obj.has(k)) return null;
    const v = this.obj.get(k)!;
    return isNullEl(v) ? null : decInt(v, this.p(k));
  }

  floatOrNull(k: string): number | null {
    if (!this.obj.has(k)) return null;
    const v = this.obj.get(k)!;
    return isNullEl(v) ? null : decFloat(v, this.p(k));
  }

  /** Nested value via [fn]; [def] when absent; null when explicit JSON null and [nullable]. */
  nested<T>(k: string, fn: (e: JsonElement, path: string) => T, opts: { def?: T; nullable?: boolean } = {}): T {
    if (!this.obj.has(k)) {
      if ('def' in opts) return opts.def as T;
      fail(this.path, `Field '${k}' is required but it was missing`);
    }
    const v = this.obj.get(k)!;
    if (isNullEl(v)) {
      if (opts.nullable) return null as T;
      fail(this.p(k), 'Unexpected null');
    }
    return fn(v, this.p(k));
  }

  list<T>(k: string, fn: (e: JsonElement, path: string) => T, def?: T[]): T[] {
    if (!this.obj.has(k) && def !== undefined) return def;
    const a = asArray(this.need(k), this.p(k));
    return a.items.map((e, i) => fn(e, `${this.p(k)}[${i}]`));
  }
}

export { J, JsonArray, JsonNull, JsonObject, JsonPrimitive, booleanOrNull, contentOrNull, intOrNull, longOrNull, parseJson };

/** JSON number literal of a Kotlin `Float` (kotlinx prints `Float.toString()`). */
export function jfloat(f: number): JsonPrimitive {
  return J.raw(formatJavaFloat(f));
}

/**
 * Kotlin/JVM numeric semantics helpers. Kotlin `Int` arithmetic wraps at 32 bits, `Float` is IEEE
 * binary32 and `Double.toInt()` saturates (NaN → 0); JS numbers need explicit coercion.
 */

/** Kotlin `Int` addition (wrapping). */
export function iadd(a: number, b: number): number {
  return (a + b) | 0;
}

/** Kotlin `Int` subtraction (wrapping). */
export function isub(a: number, b: number): number {
  return (a - b) | 0;
}

/** Kotlin `Int` multiplication (wrapping). */
export const imul: (a: number, b: number) => number = Math.imul;

/** Kotlin `Int` division (truncating; `MIN_VALUE / -1 == MIN_VALUE`). Caller guards `b == 0`. */
export function idiv(a: number, b: number): number {
  return (a / b) | 0;
}

/** Kotlin `Int` remainder (sign of the dividend). Caller guards `b == 0`. */
export function irem(a: number, b: number): number {
  return (a % b) | 0;
}

/** JVM `(int) d` / Kotlin `Double.toInt()` / `Float.toInt()`: truncation, saturation, NaN → 0. */
export function d2i(d: number): number {
  if (Number.isNaN(d)) return 0;
  if (d >= 2147483647) return 2147483647;
  if (d <= -2147483648) return -2147483648;
  return Math.trunc(d) | 0;
}

/** JVM `(long) d` for values within the JS safe-integer range (saturating to ±2^63 is approximated). */
export function d2l(d: number): number {
  if (Number.isNaN(d)) return 0;
  if (d >= 9223372036854775807) return Number.MAX_SAFE_INTEGER;
  if (d <= -9223372036854775808) return Number.MIN_SAFE_INTEGER;
  return Math.trunc(d);
}

/** Kotlin `Long.toInt()`: keeps the low 32 bits (two's complement). */
export function l2i(l: number): number {
  return Number(BigInt.asIntN(32, BigInt(Math.trunc(l))));
}

/** Rounds to IEEE binary32 (Kotlin `Float`). */
export const f32: (x: number) => number = Math.fround;

/** `java.lang.Float.intBitsToFloat`. */
export function intBitsToFloat(bits: number): number {
  const b = new DataView(new ArrayBuffer(4));
  b.setInt32(0, bits | 0, true);
  return b.getFloat32(0, true);
}

/** `java.lang.Float.floatToRawIntBits`. */
export function floatToIntBits(f: number): number {
  const b = new DataView(new ArrayBuffer(4));
  b.setFloat32(0, f, true);
  return b.getInt32(0, true);
}

/** Kotlin `coerceIn` for numbers. */
export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** `String.format("%0Nd", v)` (Locale.ROOT) for non-negative or negative ints. */
export function pad(v: number, width: number): string {
  const neg = v < 0;
  const s = Math.abs(Math.trunc(v)).toString();
  const body = s.length >= (neg ? width - 1 : width) ? s : '0'.repeat((neg ? width - 1 : width) - s.length) + s;
  return neg ? `-${body}` : body;
}

/** Kotlin `String.toIntOrNull()` (decimal, optional sign, no whitespace, Int range). */
export function toIntOrNull(s: string | null | undefined): number | null {
  if (s == null || !/^[+-]?\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n > 2147483647 || n < -2147483648) {
    // Kotlin also rejects out-of-range values.
    return null;
  }
  return n;
}

/** Kotlin `String.toLongOrNull()` within the JS safe range (larger magnitudes return null). */
export function toLongOrNull(s: string | null | undefined): number | null {
  if (s == null || !/^[+-]?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

/** Kotlin `String.toDoubleOrNull()` (JVM `Double.parseDouble` grammar, trimmed of ASCII whitespace). */
export function toDoubleOrNull(s: string | null | undefined): number | null {
  if (s == null) return null;
  const t = s.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
  if (/^[+-]?(NaN|Infinity)$/.test(t)) return Number(t.replace(/^\+/, ''));
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?[fFdD]?$/.test(t)) return null;
  return Number(t.replace(/[fFdD]$/, ''));
}

/** Kotlin `Char.isWhitespace()` character class (Java whitespace + Unicode space separators). */
const KT_WS = '\t\n\u000b\f\r\u001c-\u001f \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000';
const KT_TRIM_RE = new RegExp(`^[${KT_WS}]+|[${KT_WS}]+$`, 'g');
const KT_BLANK_RE = new RegExp(`^[${KT_WS}]*$`);
const KT_WS_RE = new RegExp(`[${KT_WS}]`);

/** Kotlin `Char.isWhitespace()`. */
export function isKtWhitespace(ch: string): boolean {
  return KT_WS_RE.test(ch);
}

/** Kotlin `String.trim()`. */
export function kotlinTrim(s: string): string {
  return s.replace(KT_TRIM_RE, '');
}

/** Kotlin `CharSequence.isBlank()`. */
export function isBlank(s: string | null | undefined): boolean {
  return s == null || KT_BLANK_RE.test(s);
}

/** UTF-8 encode (lone surrogates → U+FFFD as `?`-free replacement bytes EF BF BD, like WHATWG). */
export function utf8Encode(s: string): Uint8Array {
  const out = new Uint8Array(utf8Length(s));
  let o = 0;
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdfff) {
      const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
      } else {
        c = 0xfffd;
      }
    }
    if (c < 0x80) out[o++] = c;
    else if (c < 0x800) {
      out[o++] = 0xc0 | (c >> 6);
      out[o++] = 0x80 | (c & 63);
    } else if (c < 0x10000) {
      out[o++] = 0xe0 | (c >> 12);
      out[o++] = 0x80 | ((c >> 6) & 63);
      out[o++] = 0x80 | (c & 63);
    } else {
      out[o++] = 0xf0 | (c >> 18);
      out[o++] = 0x80 | ((c >> 12) & 63);
      out[o++] = 0x80 | ((c >> 6) & 63);
      out[o++] = 0x80 | (c & 63);
    }
  }
  return o === out.length ? out : out.subarray(0, o);
}

/** UTF-8 decode with U+FFFD replacement of maximal subparts (WHATWG / JVM semantics). */
export function utf8Decode(b: Uint8Array, off = 0, len = b.length - off): string {
  const end = Math.min(b.length, off + len);
  const parts: string[] = [];
  let units: number[] = [];
  const flush = () => {
    parts.push(String.fromCharCode(...units));
    units = [];
  };
  let i = off;
  while (i < end) {
    const b0 = b[i]!;
    if (b0 < 0x80) {
      units.push(b0);
      i++;
    } else {
      let need = 0;
      let cp = 0;
      let lower = 0x80;
      let upper = 0xbf;
      if (b0 >= 0xc2 && b0 <= 0xdf) {
        need = 1;
        cp = b0 & 0x1f;
      } else if (b0 >= 0xe0 && b0 <= 0xef) {
        need = 2;
        cp = b0 & 0xf;
        if (b0 === 0xe0) lower = 0xa0;
        if (b0 === 0xed) upper = 0x9f;
      } else if (b0 >= 0xf0 && b0 <= 0xf4) {
        need = 3;
        cp = b0 & 0x7;
        if (b0 === 0xf0) lower = 0x90;
        if (b0 === 0xf4) upper = 0x8f;
      } else {
        units.push(0xfffd);
        i++;
        if (units.length > 8192) flush();
        continue;
      }
      let j = i + 1;
      let ok = true;
      for (let k = 0; k < need; k++) {
        if (j >= end) {
          ok = false;
          break;
        }
        const bx = b[j]!;
        if (bx < lower || bx > upper) {
          ok = false;
          break;
        }
        lower = 0x80;
        upper = 0xbf;
        cp = (cp << 6) | (bx & 0x3f);
        j++;
      }
      if (!ok) {
        units.push(0xfffd);
        i = j;
      } else {
        if (cp >= 0x10000) {
          const v = cp - 0x10000;
          units.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
        } else units.push(cp);
        i = j;
      }
    }
    if (units.length > 8192) flush();
  }
  flush();
  return parts.length === 1 ? parts[0]! : parts.join('');
}

/** UTF-8 byte length of [s]. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

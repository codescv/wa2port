import type { Value } from './types.js';

/** Constructors / helpers for LSCR [Value]s (port of `Value.kt`; wire `type` tags `i f t s g la lr`). */
export const V = {
  i(v: number): Value {
    return { type: 'i', v: v | 0 };
  },
  /** Kotlin `Float` (rounded to binary32). */
  f(v: number): Value {
    return { type: 'f', v: Math.fround(v) };
  },
  text(token: number): Value {
    return { type: 't', token };
  },
  str(s: string): Value {
    return { type: 's', s };
  },
  gref(index: number): Value {
    return { type: 'g', index };
  },
  larr(index: number): Value {
    return { type: 'la', index };
  },
  lref(index: number, elem: number): Value {
    return { type: 'lr', index, elem };
  },
  ZERO: { type: 'i', v: 0 } as Value,
  ONE: { type: 'i', v: 1 } as Value,
  of(b: boolean): Value {
    return b ? V.ONE : V.ZERO;
  },
  isRef(v: Value): boolean {
    return v.type === 'g' || v.type === 'lr' || v.type === 'la';
  },
};

/** Structural equality (Kotlin data-class `equals`; `Float` compares by value, NaN == NaN). */
export function valueEquals(a: Value, b: Value): boolean {
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'i':
      return a.v === (b as typeof a).v;
    case 'f': {
      const x = a.v;
      const y = (b as typeof a).v;
      return Object.is(x, y) || (Number.isNaN(x) && Number.isNaN(y)) || (x === y && x !== 0);
    }
    case 't':
      return a.token === (b as typeof a).token;
    case 's':
      return a.s === (b as typeof a).s;
    case 'g':
    case 'la':
      return a.index === (b as typeof a).index;
    case 'lr':
      return a.index === (b as typeof a).index && a.elem === (b as typeof a).elem;
  }
}

/** Kotlin `toString()` of a value (diagnostic `print` logs). */
export function valueToString(v: Value): string {
  switch (v.type) {
    case 'i':
      return `I(v=${v.v})`;
    case 'f':
      return `F(v=${formatJavaFloat(v.v)})`;
    case 't':
      return `Text(token=${v.token})`;
    case 's':
      return `Str(s=${v.s})`;
    case 'g':
      return `GRef(index=${v.index})`;
    case 'la':
      return `LArr(index=${v.index})`;
    case 'lr':
      return `LRef(index=${v.index}, elem=${v.elem})`;
  }
}

/**
 * `java.lang.Float.toString(f)` (shortest repr that round-trips to binary32, JDK 19+ algorithm),
 * e.g. `1.0`, `0.2`, `1.0E10`, `NaN`.
 */
export function formatJavaFloat(value: number): string {
  // Kotlin `Float`: callers may pass a double (e.g. settings temperature 0.2) — round first.
  const f = Math.fround(value);
  if (Number.isNaN(f)) return 'NaN';
  if (f === Infinity) return 'Infinity';
  if (f === -Infinity) return '-Infinity';
  if (f === 0) return Object.is(f, -0) ? '-0.0' : '0.0';
  // Shortest decimal digits that round-trip through fround.
  let digits = '';
  let exp = 0;
  for (let p = 1; p <= 9; p++) {
    const s = Math.abs(f).toExponential(p - 1);
    if (Math.fround(Number(s)) === Math.abs(f)) {
      const [m, e] = s.split('e');
      digits = m!.replace('.', '');
      exp = Number(e);
      break;
    }
  }
  digits = digits.replace(/0+$/, '') || '0';
  const sign = f < 0 ? '-' : '';
  return sign + formatJavaDecimal(digits, exp);
}

/** `java.lang.Double.toString(d)` (shortest round-trip, JDK 19+). */
export function formatJavaDouble(d: number): string {
  if (Number.isNaN(d)) return 'NaN';
  if (d === Infinity) return 'Infinity';
  if (d === -Infinity) return '-Infinity';
  if (d === 0) return Object.is(d, -0) ? '-0.0' : '0.0';
  const s = Math.abs(d).toExponential();
  const [m, e] = s.split('e');
  const digits = m!.replace('.', '').replace(/0+$/, '') || '0';
  return (d < 0 ? '-' : '') + formatJavaDecimal(digits, Number(e));
}

/** Java's `toString` layout for decimal digits `d1d2…` × 10^exp (sci notation outside [1e-3, 1e7)). */
function formatJavaDecimal(digits: string, exp: number): string {
  if (exp >= -3 && exp < 7) {
    if (exp >= 0) {
      const intPart = digits.length > exp + 1 ? digits.slice(0, exp + 1) : digits + '0'.repeat(exp + 1 - digits.length);
      const frac = digits.length > exp + 1 ? digits.slice(exp + 1) : '0';
      return `${intPart}.${frac}`;
    }
    return `0.${'0'.repeat(-exp - 1)}${digits}`;
  }
  const frac = digits.length > 1 ? digits.slice(1) : '0';
  return `${digits[0]}.${frac}E${exp}`;
}

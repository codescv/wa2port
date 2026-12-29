import { javaIntHashOrder } from '../util/java-hash.js';

/** Static info for a `for` loop: `(0,5,end,cond,incr,body)`; all byte offsets. */
export interface ForInfo {
  readonly end: number;
  readonly cond: number;
  readonly incr: number;
  readonly body: number;
}

function getOrElse(w: Int32Array, i: number, def: number): number {
  return i >= 0 && i < w.length ? w[i]! : def;
}

function getOrNull(w: Int32Array, i: number): number | null {
  return i >= 0 && i < w.length ? w[i]! : null;
}

/** Kotlin array access that throws like `ArrayIndexOutOfBoundsException`. */
export function wordAtIndex(w: Int32Array, i: number): number {
  if (i < 0 || i >= w.length) throw new RangeError(`Index ${i} out of bounds for length ${w.length}`);
  return w[i]!;
}

/**
 * A compiled `NNNN.bnr` LSCR program (port of `LscrProgram.kt`).
 *
 * File layout: `"LSCR" u32 headerSize u32 labelCount {u32 labelId, u32 byteOffset}[labelCount]`,
 * then little-endian i32 words. Statements end with `(6,30)`. All jump targets / labels are absolute
 * byte offsets into the file. Label 0 = script entry.
 */
export class LscrProgram {
  /** `(0,4)` else-marker address → end address of its `if` (pre-scanned). */
  readonly elseEnd: Map<number, number>;
  /** `for` loops keyed by the address of their condition statement. */
  readonly forByCond: Map<number, ForInfo>;
  /** `forByCond` values in `java.util.HashMap` iteration order. */
  readonly forValuesJavaOrder: readonly ForInfo[];
  /** Call counts per `(4,X)` opcode (corpus statistics). */
  readonly callCensus: Map<number, number>;
  readonly headerBytes: number;

  constructor(
    readonly name: string,
    readonly words: Int32Array,
    readonly labels: ReadonlyMap<number, number>,
  ) {
    this.headerBytes = getOrElse(words, 1, 8);
    const ee = new Map<number, number>();
    const eeOrder: number[] = [];
    const fc = new Map<number, ForInfo>();
    const fcOrder: number[] = [];
    const census = new Map<number, number>();
    let i = Math.trunc(this.headerBytes / 4);
    while (i < words.length) {
      const t = words[i]!;
      switch (t) {
        case 5:
          i += 3;
          break;
        case 1:
        case 2:
        case 3:
        case 6:
          i += 2;
          break;
        case 4: {
          const k = getOrElse(words, i + 1, -1);
          census.set(k, (census.get(k) ?? 0) + 1);
          i += 2;
          break;
        }
        case 0: {
          const sub = getOrElse(words, i + 1, -1);
          if (sub === 2) {
            const a = getOrElse(words, i + 2, 0);
            const b = getOrElse(words, i + 3, 0);
            if (a !== 0) {
              ee.set(a, b);
              eeOrder.push(a);
            }
          } else if (sub === 5) {
            const info: ForInfo = {
              end: wordAtIndex(words, i + 2),
              cond: wordAtIndex(words, i + 3),
              incr: wordAtIndex(words, i + 4),
              body: wordAtIndex(words, i + 5),
            };
            fc.set(info.cond, info);
            fcOrder.push(info.cond);
          }
          i += LscrProgram.controlLength(words, i);
          break;
        }
        default:
          i += 1;
      }
    }
    // Propagate the chain end through `else if` headers: (0,2,A,B) with (0,3,T) at A → T ends at B too.
    const snapshot = javaIntHashOrder(eeOrder).map((a) => [a, ee.get(a)!] as const);
    for (const [a, b] of snapshot) {
      let at = a;
      let guard = 0;
      while (guard++ < 64) {
        const wi = Math.trunc(at / 4);
        if (getOrNull(words, wi) !== 0 || getOrNull(words, wi + 1) !== 3) break;
        const t = getOrElse(words, wi + 2, 0);
        if (t === 0 || ee.has(t)) break;
        ee.set(t, b);
        at = t;
      }
    }
    this.elseEnd = ee;
    this.forByCond = fc;
    this.forValuesJavaOrder = javaIntHashOrder(fcOrder).map((k) => fc.get(k)!);
    this.callCensus = census;
  }

  get entry(): number {
    return this.labels.get(0) ?? this.headerBytes;
  }

  /** Number of words occupied by the control instruction at word index [i]. */
  controlLengthAt(i: number): number {
    return LscrProgram.controlLength(this.words, i);
  }

  wordAt(byteOffset: number): number {
    return getOrElse(this.words, Math.trunc(byteOffset / 4), 0);
  }

  static parse(name: string, data: Uint8Array): LscrProgram {
    if (!(data.length >= 12 && data[0] === 0x4c && data[1] === 0x53 && data[2] === 0x43 && data[3] === 0x52)) {
      throw new Error(`${name}: not LSCR`);
    }
    const n = Math.trunc(data.length / 4);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const words = new Int32Array(n);
    for (let k = 0; k < n; k++) words[k] = dv.getInt32(k * 4, true);
    const count = words[2]!;
    const labels = new Map<number, number>();
    for (let k = 0; k < count; k++) {
      const idx = 3 + k * 2;
      if (idx + 1 < n) labels.set(words[idx]!, words[idx + 1]!);
    }
    return new LscrProgram(name, words, labels);
  }

  static controlLength(words: Int32Array, i: number): number {
    switch (getOrElse(words, i + 1, -1)) {
      case 2:
        return 4;
      case 3:
      case 6:
      case 12:
        return 3;
      case 5:
        return 6;
      case 7: {
        const n = getOrElse(words, i + 2, 0);
        return 4 + 2 * Math.min(Math.max(n, 0), 4096);
      }
      default:
        return 2;
    }
  }
}

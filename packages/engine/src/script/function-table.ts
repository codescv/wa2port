import { Cp932 } from '../text/cp932.js';
import { intBitsToFloat } from '../util/kt.js';
import type { Value } from './types.js';
import { V } from './value.js';

/** Signature of one script-callable engine function (from `LFScriptFunc*.fnc`). */
export interface FuncSpec {
  readonly id: number;
  readonly name: string;
  readonly argc: number;
  readonly retType: number;
  /** Argument type codes: 3 = int, 4 = float, 5 = string, 6 = any, 7 = int/text. */
  readonly types: Int32Array;
  /** Default value per argument, or null when mandatory. */
  readonly defaults: readonly (Value | null)[];
}

const NO_DEFAULT = 0x80000000 | 0;

/**
 * Parser for `LFScriptFunc.fnc` (opcodes 0..18) and `LFScriptFuncEx.fnc` (opcodes 128..238)
 * (port of `FunctionTable.kt`). Records are located by scanning (variable padding).
 */
export const FunctionTable = {
  parse(data: Uint8Array): FuncSpec[] {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const getInt = (o: number) => dv.getInt32(o, true);
    const firstId = getInt(0);
    const out: FuncSpec[] = [];
    let o = 4;
    let id = firstId;
    while (o + 56 <= data.length) {
      let nameEnd = o + 32;
      for (let k = o; k < o + 32; k++) {
        if (data[k] === 0) {
          nameEnd = k;
          break;
        }
      }
      const name = Cp932.decode(data, o, nameEnd - o);
      const argc = data[o + 32]!;
      const hasDef = data[o + 33] !== 0;
      const ret = getInt(o + 36);
      const types = new Int32Array(argc);
      for (let k = 0; k < argc; k++) types[k] = data[o + 40 + k]!; // may read past 16 like Kotlin
      const defaults: (Value | null)[] = [];
      for (let k = 0; k < argc; k++) {
        if (!hasDef || o + 56 + k * 4 + 4 > data.length) {
          defaults.push(null);
        } else {
          const raw = getInt(o + 56 + k * 4);
          if (raw === NO_DEFAULT) defaults.push(null);
          else if (types[k] === 4) defaults.push(V.f(intBitsToFloat(raw)));
          else defaults.push(V.i(raw));
        }
      }
      out.push({ id, name, argc, retType: ret, types, defaults });
      id = (id + 1) | 0;
      const next = findNext(data, getInt, o + 100);
      if (next === null) break;
      o = next;
    }
    return out;
  },
};

/** Finds the next record's name start: identifier after NUL/',' with a sane argc and return type. */
function findNext(data: Uint8Array, getInt: (o: number) => number, from: number): number | null {
  let p = from;
  while (p + 40 <= data.length && p < from + 200) {
    const c = data[p]!;
    const prev = data[p - 1]!;
    const isIdent = c === 0x5f || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
    if (isIdent && (prev === 0 || prev === 0x2c)) {
      const argc = data[p + 32]!;
      const ret = getInt(p + 36);
      if (argc <= 16 && (ret === 3 || ret === 4)) return p;
    }
    p++;
  }
  return null;
}

import { inflateSync } from 'fflate';
import { CP932_NON_CANONICAL_RANGES, CP932_TABLE_DEFLATED_HEX } from './cp932-table.js';

/**
 * Deterministic CP932 (`windows-31j`) codec that reproduces the JDK charset byte-for-byte,
 * including its replacement behaviour for malformed / unmappable sequences (the Kotlin `:core`
 * decodes archive names, `Global.vrb`, `GFLAG.dat` and JP glyph codes with `Charset("windows-31j")`).
 *
 * Unlike `TextDecoder('shift_jis')` (WHATWG) this keeps the Microsoft vendor mappings
 * (`0x8160` → `U+FF5E`, NEC/IBM rows) and the JDK replacement rules.
 */
const TRAIL_MIN = 0x40;
const TRAIL_MAX = 0xfc;
const TRAILS = TRAIL_MAX - TRAIL_MIN + 1; // 189
const LEAD_MIN = 0x81;
const REPLACEMENT = 0xfffd;

interface Tables {
  readonly single: Uint16Array;
  readonly dbl: Uint16Array;
  readonly leadRow: Uint8Array; // 1 when the lead byte has at least one mapping
  encoder: Map<number, number> | null;
}

let tables: Tables | null = null;

function load(): Tables {
  if (tables) return tables;
  const raw = inflateSync(hexDecode(CP932_TABLE_DEFLATED_HEX));
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const total = raw.byteLength / 2;
  const all = new Uint16Array(total);
  for (let i = 0; i < total; i++) all[i] = view.getUint16(i * 2, true);
  const single = all.subarray(0, 256);
  const dbl = all.subarray(256);
  const leadRow = new Uint8Array(256);
  for (let lead = LEAD_MIN; lead <= 0xfc; lead++) {
    const base = (lead - LEAD_MIN) * TRAILS;
    for (let t = 0; t < TRAILS; t++) {
      if (dbl[base + t] !== REPLACEMENT) {
        leadRow[lead] = 1;
        break;
      }
    }
  }
  tables = { single, dbl, leadRow, encoder: null };
  return tables;
}

function dblLookup(t: Tables, b1: number, b2: number): number {
  if (b1 < LEAD_MIN || b1 > 0xfc || b2 < TRAIL_MIN || b2 > TRAIL_MAX) return REPLACEMENT;
  return t.dbl[(b1 - LEAD_MIN) * TRAILS + (b2 - TRAIL_MIN)]!;
}

export const Cp932 = {
  /** Decodes [len] bytes of [bytes] at [off] exactly like `String(bytes, off, len, windows-31j)`. */
  decode(bytes: Uint8Array, off = 0, len = bytes.length - off): string {
    const t = load();
    const end = Math.min(bytes.length, off + len);
    let out = '';
    const parts: string[] = [];
    let sp = off;
    while (sp < end) {
      const b1 = bytes[sp]!;
      const c = t.single[b1]!;
      if (c !== REPLACEMENT) {
        out += String.fromCharCode(c);
        sp += 1;
      } else {
        if (end - sp < 2) {
          out += '\uFFFD';
          sp += 1;
        } else {
          const b2 = bytes[sp + 1]!;
          const d = dblLookup(t, b1, b2);
          if (d !== REPLACEMENT) {
            out += String.fromCharCode(d);
            sp += 2;
          } else if (!t.leadRow[b1] || t.leadRow[b2] || t.single[b2] !== REPLACEMENT) {
            out += '\uFFFD';
            sp += 1; // malformed length 1
          } else {
            out += '\uFFFD';
            sp += 2; // unmappable length 2
          }
        }
      }
      if (out.length > 4096) {
        parts.push(out);
        out = '';
      }
    }
    if (parts.length === 0) return out;
    parts.push(out);
    return parts.join('');
  },

  /** True for CP932 lead bytes in the WA2 engine sense (`0x81..0x9F`, `0xE0..0xFC`). */
  isLeadByte(b: number): boolean {
    return (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc);
  },

  /**
   * Encodes one UTF-16 code unit like `String(ch).toByteArray(windows-31j)`: returns the byte
   * sequence, or `[0x3F]` ('?') when the character has no mapping (JDK substitution).
   */
  encodeChar(ch: number): Uint8Array {
    const t = load();
    if (!t.encoder) t.encoder = buildEncoder(t);
    const code = t.encoder.get(ch);
    if (code === undefined) return Uint8Array.of(0x3f);
    if (code < 0x100) return Uint8Array.of(code);
    return Uint8Array.of(code >>> 8, code & 0xff);
  },

  /** Encodes a whole string (each code unit independently; surrogates become '?'). */
  encode(s: string): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < s.length; i++) {
      const b = Cp932.encodeChar(s.charCodeAt(i));
      for (const x of b) out.push(x);
    }
    return Uint8Array.from(out);
  },
};

function isNonCanonical(code: number): boolean {
  for (const [a, b] of CP932_NON_CANONICAL_RANGES) if (code >= a && code <= b) return true;
  return false;
}

function buildEncoder(t: Tables): Map<number, number> {
  const m = new Map<number, number>();
  for (let b = 0; b < 0x80; b++) m.set(b, b);
  for (let b = 0xa1; b <= 0xdf; b++) m.set(t.single[b]!, b);
  for (let lead = LEAD_MIN; lead <= 0xfc; lead++) {
    for (let trail = TRAIL_MIN; trail <= TRAIL_MAX; trail++) {
      const c = dblLookup(t, lead, trail);
      if (c === REPLACEMENT) continue;
      const code = (lead << 8) | trail;
      if (isNonCanonical(code)) continue;
      if (!m.has(c)) m.set(c, code);
    }
  }
  // JDK windows-31j maps these one-way (encode-only) code points.
  const oneWay: ReadonlyArray<readonly [number, number]> = [
    [0x00a5, 0x5c],
    [0x203e, 0x7e],
  ];
  for (const [c, code] of oneWay) if (!m.has(c)) m.set(c, code);
  return m;
}

function hexDecode(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length >>> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

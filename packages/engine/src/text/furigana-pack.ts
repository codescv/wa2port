import type { RichText, TextItem } from './types.js';
import type { FuriganaMode } from './types.js';
import { BilingualTextDecoder, TextItems, richText } from './bilingual-text.js';
import { Cp932 } from './cp932.js';
import { Wa2FontMap } from './wa2-font-map.js';
import { engineData, onEngineDataInstalled } from '../data/engine-data.js';
import { JpSentence } from '../ai/sentence-text.js';
import { OfflineAiPack, PackEntries, type PackRuby } from '../ai/offline-ai-pack.js';
import { isBlank, kotlinTrim, utf8Decode, utf8Encode } from '../util/kt.js';
import { inflateSync, zlibSync } from 'fflate';

/**
 * Encodes Japanese reading strings into WA2 engine glyph codes (port of `SjisKanaEncoder`),
 * verifying every code has a glyph cell in [Wa2FontMap].
 */
export const SjisKanaEncoder = {
  encodeChar(ch: number): number {
    let direct = -1;
    if (ch >= 0x3041 && ch <= 0x3093) direct = 0x829f + (ch - 0x3041);
    else if (ch >= 0x30a1 && ch <= 0x30df) direct = 0x8340 + (ch - 0x30a1);
    else if (ch >= 0x30e0 && ch <= 0x30f6) direct = 0x8380 + (ch - 0x30e0);
    else if (ch === 0x30fc) direct = 0x815b;
    else if (ch === 0x30fb) direct = 0x8145;
    else if (ch === 0x30fd) direct = 0x8152;
    else if (ch === 0x30fe) direct = 0x8153;
    else if (ch === 0x309d) direct = 0x8154;
    else if (ch === 0x309e) direct = 0x8155;
    else if (ch === 0x3000) direct = 0x8140;
    else if (ch >= 0x20 && ch <= 0x7d) direct = ch;
    if (direct >= 0) return Wa2FontMap.cellOf(direct) >= 0 ? direct : -1;
    const bytes = Cp932.encodeChar(ch);
    let code: number;
    if (bytes.length === 1) code = bytes[0]!;
    else if (bytes.length === 2) code = (bytes[0]! << 8) | bytes[1]!;
    else return -1;
    // Reject CP932 substitution ('?') for characters that don't actually map to '?'.
    if (Cp932.decode(bytes) !== String.fromCharCode(ch)) return -1;
    return Wa2FontMap.cellOf(code) >= 0 ? code : -1;
  },

  /** Codes for [reading] (trimmed), or null when blank or any char lacks a glyph. */
  encode(reading: string): Int32Array | null {
    const trimmed = kotlinTrim(reading);
    if (trimmed.length === 0) return null;
    const out = new Int32Array(trimmed.length);
    for (let i = 0; i < trimmed.length; i++) {
      const code = SjisKanaEncoder.encodeChar(trimmed.charCodeAt(i));
      if (code < 0) return null;
      out[i] = code;
    }
    return out;
  },
};

export interface FuriganaEntry {
  readonly sentenceHash: bigint;
  readonly sentenceUtf16Len: number;
  readonly spans: readonly PackRuby[];
}

const MAGIC = 'WA2FURI1';
const HEADER_SIZE = 20;
const MAX_RAW_LEN = 64 << 20;

class Reader {
  pos = 0;
  constructor(readonly b: Uint8Array) {}
  byte(): number {
    if (this.pos >= this.b.length) throw new Error('WA2FURI1: unexpected EOF');
    return this.b[this.pos++]!;
  }
  varint(): number {
    let shift = 0;
    let r = 0;
    for (;;) {
      const x = this.byte();
      if (shift === 28 && x > 0x07) throw new Error('WA2FURI1: varint overflow');
      r |= (x & 0x7f) << shift;
      if ((x & 0x80) === 0) return r;
      shift += 7;
    }
  }
  utf8(): string {
    const n = this.varint();
    if (n < 0 || n > this.b.length - this.pos) throw new Error(`WA2FURI1: bad string length ${n}`);
    const s = utf8Decode(this.b, this.pos, n);
    this.pos += n;
    return s;
  }
  longBE(): bigint {
    if (this.pos + 8 > this.b.length) throw new Error('WA2FURI1: unexpected EOF reading long');
    let v = 0n;
    for (let k = 0; k < 8; k++) v = (v << 8n) | BigInt(this.b[this.pos++]!);
    return BigInt.asIntN(64, v);
  }
}

function zlibInflate(src: Uint8Array, rawLen: number): Uint8Array {
  // java.util.zip.Inflater() expects the zlib framing written by Deflater().
  if (src.length < 2) throw new Error('WA2FURI1: inflate got 0 bytes');
  // One spare byte detects streams carrying data beyond rawLen (Kotlin's post-inflate probe).
  const out = new Uint8Array(rawLen + 1);
  const body = src.subarray(2, src.length >= 6 ? src.length - 4 : src.length);
  let got: Uint8Array;
  try {
    got = inflateSync(body, { out });
  } catch (e) {
    throw new Error(`WA2FURI1: inflate failed (${e instanceof Error ? e.message : String(e)})`);
  }
  if (got.length > rawLen) throw new Error(`WA2FURI1: inflate stream has extra data beyond ${rawLen} bytes`);
  if (got.length !== rawLen) throw new Error(`WA2FURI1: inflate got ${got.length} of ${rawLen} bytes`);
  return got;
}

function binarySearchBig(arr: BigInt64Array, key: bigint): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = arr[mid]!;
    if (v < key) lo = mid + 1;
    else if (v > key) hi = mid - 1;
    else return mid;
  }
  return -(lo + 1);
}

/**
 * Clean-room, read-only binary furigana index (`WA2FURI1`; port of `FuriganaPack.kt`). Stores only
 * `(sentenceHash64, utf16Len, [(start, end, readingId)])` and a reading table — zero script text.
 */
export class FuriganaPack {
  static readonly MAGIC = MAGIC;
  static readonly FORMAT_VERSION = 1;

  private constructor(
    private readonly readings: readonly string[],
    private readonly hashes: BigInt64Array,
    private readonly utf16Lens: Int32Array,
    private readonly spanOffsets: Int32Array,
    private readonly spanStarts: Int32Array,
    private readonly spanEnds: Int32Array,
    private readonly spanReadingIds: Int32Array,
  ) {}

  static readonly EMPTY = new FuriganaPack([], new BigInt64Array(0), new Int32Array(0), new Int32Array(1), new Int32Array(0), new Int32Array(0), new Int32Array(0));

  get readingCount(): number {
    return this.readings.length;
  }
  get entryCount(): number {
    return this.hashes.length;
  }
  get isEmpty(): boolean {
    return this.hashes.length === 0;
  }

  /**
   * Validated, non-overlapping spans for [jpSentence]; falls back to [fallbackAiPack] kanji spans
   * (cached / synchronously readable blocks only) when the sentence is not in this pack.
   */
  lookup(jpSentence: string, fallbackAiPack: OfflineAiPack | null = null, scene: string | null = null, token: number | null = null): PackRuby[] {
    const len = jpSentence.length;
    if (len === 0) return [];
    const hash = OfflineAiPack.hash64(jpSentence);
    const idx = binarySearchBig(this.hashes, hash);
    if (idx >= 0 && this.utf16Lens[idx] === len) {
      const from = this.spanOffsets[idx]!;
      const to = this.spanOffsets[idx + 1]!;
      if (from === to) return [];
      const out: PackRuby[] = [];
      let prevEnd = 0;
      for (let k = from; k < to; k++) {
        const start = this.spanStarts[k]!;
        const end = this.spanEnds[k]!;
        const rid = this.spanReadingIds[k]!;
        if (start < prevEnd || start >= end || end > len || rid < 0 || rid >= this.readings.length) return [];
        const reading = this.readings[rid]!;
        if (reading.length === 0) return [];
        out.push({ start, end, reading });
        prevEnd = end;
      }
      return out;
    }
    if (fallbackAiPack !== null && !fallbackAiPack.isClosed) {
      const aiIdx = fallbackAiPack.entryIndexFor(scene, token, jpSentence);
      if (aiIdx >= 0) {
        const entry = fallbackAiPack.entrySync(aiIdx);
        if (entry && entry.sentenceLength === len && entry.sentenceHash === hash && PackEntries.spansValidFor(entry, len) && entry.ruby.length > 0) {
          const out: PackRuby[] = [];
          let prevEnd = 0;
          const sorted = entry.ruby.map((r, i) => ({ r, i })).sort((a, b) => a.r.start - b.r.start || a.i - b.i).map((x) => x.r);
          for (const r of sorted) {
            if (r.start >= prevEnd && r.start < r.end && r.end <= len && !isBlank(r.reading)) {
              out.push(r);
              prevEnd = r.end;
            }
          }
          return out;
        }
      }
    }
    return [];
  }

  /** Decodes a `WA2FURI1` buffer; throws on malformed input. */
  static decode(bytes: Uint8Array): FuriganaPack {
    if (bytes.length < HEADER_SIZE) throw new Error(`WA2FURI1: buffer too small (${bytes.length})`);
    let magic = '';
    for (let k = 0; k < 8; k++) magic += String.fromCharCode(bytes[k]!);
    if (magic !== MAGIC) throw new Error(`WA2FURI1: bad magic '${magic}'`);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = dv.getInt32(8);
    if (version !== FuriganaPack.FORMAT_VERSION) throw new Error(`WA2FURI1: unsupported version ${version}`);
    const rawLen = dv.getInt32(12);
    const compLen = dv.getInt32(16);
    if (!(rawLen >= 0 && rawLen <= MAX_RAW_LEN)) throw new Error(`WA2FURI1: invalid rawLen ${rawLen}`);
    if (!(compLen >= 0 && HEADER_SIZE + compLen <= bytes.length)) throw new Error(`WA2FURI1: invalid compLen ${compLen} for size ${bytes.length}`);
    const raw = zlibInflate(bytes.subarray(HEADER_SIZE, HEADER_SIZE + compLen), rawLen);
    const r = new Reader(raw);
    const readingCount = r.varint();
    const remAfterRc = raw.length - r.pos;
    if (!(readingCount >= 0 && readingCount <= remAfterRc)) throw new Error(`WA2FURI1: readingCount ${readingCount} exceeds remaining bytes ${remAfterRc}`);
    const readings: string[] = [];
    for (let k = 0; k < readingCount; k++) readings.push(r.utf8());
    const entryCount = r.varint();
    const remAfterEc = raw.length - r.pos;
    if (!(entryCount >= 0 && entryCount <= Math.trunc(remAfterEc / 10))) throw new Error(`WA2FURI1: entryCount ${entryCount} exceeds remaining bytes ${remAfterEc}`);
    const hashes = new BigInt64Array(entryCount);
    const utf16Lens = new Int32Array(entryCount);
    const spanOffsets = new Int32Array(entryCount + 1);
    const starts: number[] = [];
    const ends: number[] = [];
    const rids: number[] = [];
    for (let i = 0; i < entryCount; i++) {
      const h = r.longBE();
      if (i > 0 && !(h > hashes[i - 1]!)) throw new Error(`WA2FURI1: hashes not strictly ascending at ${i}`);
      hashes[i] = h;
      const slen = r.varint();
      if (slen < 0) throw new Error(`WA2FURI1: negative sentenceUtf16Len ${slen}`);
      utf16Lens[i] = slen;
      const sc = r.varint();
      const remForSpans = raw.length - r.pos;
      if (!(sc >= 0 && sc <= Math.trunc(remForSpans / 3))) throw new Error(`WA2FURI1: spanCount ${sc} exceeds remaining bytes ${remForSpans}`);
      spanOffsets[i] = starts.length;
      let prevEnd = 0;
      for (let s = 0; s < sc; s++) {
        const startDelta = r.varint();
        const spanLen = r.varint();
        const rid = r.varint();
        if (!(startDelta >= 0 && spanLen > 0)) throw new Error(`WA2FURI1: invalid span delta=${startDelta} len=${spanLen}`);
        const start = prevEnd + startDelta;
        const end = start + spanLen;
        if (!(start >= prevEnd && end > start && end <= slen)) throw new Error(`WA2FURI1: span [${start},${end}) exceeds len ${slen}`);
        if (!(rid >= 0 && rid < readingCount)) throw new Error(`WA2FURI1: readingId ${rid} out of range`);
        starts.push(start);
        ends.push(end);
        rids.push(rid);
        prevEnd = end;
      }
    }
    spanOffsets[entryCount] = starts.length;
    if (r.pos !== raw.length) throw new Error(`WA2FURI1: trailing bytes (${r.pos}/${raw.length})`);
    return new FuriganaPack(readings, hashes, utf16Lens, spanOffsets, Int32Array.from(starts), Int32Array.from(ends), Int32Array.from(rids));
  }

  /** Encodes [entries] (sorted by hash; duplicates rejected) into the `WA2FURI1` format. */
  static encode(entries: readonly FuriganaEntry[]): Uint8Array {
    const sorted = entries.slice().sort((a, b) => (a.sentenceHash < b.sentenceHash ? -1 : a.sentenceHash > b.sentenceHash ? 1 : 0));
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i]!.sentenceHash === sorted[i - 1]!.sentenceHash) throw new Error(`WA2FURI1: duplicate hash ${sorted[i]!.sentenceHash}`);
    }
    const readingToId = new Map<string, number>();
    const readings: string[] = [];
    for (const e of sorted) for (const sp of e.spans) if (!readingToId.has(sp.reading)) {
      readingToId.set(sp.reading, readings.length);
      readings.push(sp.reading);
    }
    const out: number[] = [];
    const varint = (v: number) => {
      if (v < 0) throw new Error(`WA2FURI1: negative varint ${v}`);
      let x = v >>> 0;
      while ((x & ~0x7f) !== 0) {
        out.push((x & 0x7f) | 0x80);
        x >>>= 7;
      }
      out.push(x);
    };
    varint(readings.length);
    for (const rd of readings) {
      const b = utf8Encode(rd);
      varint(b.length);
      for (const x of b) out.push(x);
    }
    varint(sorted.length);
    for (const e of sorted) {
      if (e.sentenceUtf16Len < 0) throw new Error('WA2FURI1: negative sentenceUtf16Len');
      const h = BigInt.asUintN(64, e.sentenceHash);
      for (let k = 7; k >= 0; k--) out.push(Number((h >> BigInt(k * 8)) & 0xffn));
      varint(e.sentenceUtf16Len);
      const spans = e.spans.slice().sort((a, b) => a.start - b.start);
      varint(spans.length);
      let prevEnd = 0;
      for (const sp of spans) {
        if (!(sp.start >= prevEnd && sp.end > sp.start && sp.end <= e.sentenceUtf16Len)) {
          throw new Error(`WA2FURI1: invalid span [${sp.start},${sp.end}) for len ${e.sentenceUtf16Len}`);
        }
        varint(sp.start - prevEnd);
        varint(sp.end - sp.start);
        varint(readingToId.get(sp.reading)!);
        prevEnd = sp.end;
      }
    }
    const raw = Uint8Array.from(out);
    const comp = zlibSync(raw, { level: 9 });
    const buf = new Uint8Array(HEADER_SIZE + comp.length);
    for (let k = 0; k < 8; k++) buf[k] = MAGIC.charCodeAt(k);
    const dv = new DataView(buf.buffer);
    dv.setInt32(8, FuriganaPack.FORMAT_VERSION);
    dv.setInt32(12, raw.length);
    dv.setInt32(16, comp.length);
    buf.set(comp, HEADER_SIZE);
    return buf;
  }

  private static sharedPromise: Promise<FuriganaPack> | null = null;
  private static sharedInstance: FuriganaPack | null = null;

  /** Bundled pack once loaded (EMPTY until [loadShared] resolves, or when unavailable / corrupt). */
  static get shared(): FuriganaPack {
    return FuriganaPack.sharedInstance ?? FuriganaPack.EMPTY;
  }

  /** Lazily loads the bundled `wa2_furigana.bin` via the installed loader (fail-safe EMPTY). */
  static loadShared(): Promise<FuriganaPack> {
    if (!FuriganaPack.sharedPromise) {
      const loader = engineData().furiganaBin;
      FuriganaPack.sharedPromise = (async () => {
        if (!loader) return FuriganaPack.EMPTY;
        try {
          const pack = FuriganaPack.decode(await loader());
          FuriganaPack.sharedInstance = pack;
          return pack;
        } catch {
          return FuriganaPack.EMPTY;
        }
      })();
    }
    return FuriganaPack.sharedPromise;
  }

  static resetShared(): void {
    FuriganaPack.sharedPromise = null;
    FuriganaPack.sharedInstance = null;
  }
}

onEngineDataInstalled(() => FuriganaPack.resetShared());

/**
 * Overlays clean-room furigana spans onto a parsed [RichText] without changing base codes, font
 * sizes, styles or control items (port of `FuriganaOverlay`). Author `<R…|…>` rubies always win.
 */
export const FuriganaOverlay = {
  apply(
    rich: RichText,
    pack: FuriganaPack = FuriganaPack.shared,
    decoder: BilingualTextDecoder = new BilingualTextDecoder(),
    mode: FuriganaMode = 'ALL',
    fallbackAiPack: OfflineAiPack | null = null,
    scene: string | null = null,
    token: number | null = null,
  ): RichText {
    if (mode === 'OFF' || rich.isEmpty) return rich;
    const sentence = JpSentence.fromRich(rich, decoder).text;
    if (sentence.length === 0) return rich;
    const spans = pack.lookup(sentence, fallbackAiPack, scene, token);
    if (spans.length === 0) return rich;
    return FuriganaOverlay.applySpans(rich, spans, decoder);
  },

  /** Pure overlay of explicit [spans] (UTF-16 offsets in `JpSentence.fromRich(rich).text`). */
  applySpans(rich: RichText, spans: readonly PackRuby[], decoder: BilingualTextDecoder = new BilingualTextDecoder()): RichText {
    if (rich.isEmpty || spans.length === 0) return rich;
    const clean: PackRuby[] = [];
    let lastEnd = 0;
    const sorted = spans.map((s, i) => ({ s, i })).sort((a, b) => a.s.start - b.s.start || a.i - b.i).map((x) => x.s);
    for (const sp of sorted) {
      if (sp.start < lastEnd || sp.end <= sp.start || isBlank(sp.reading)) continue;
      clean.push(sp);
      lastEnd = sp.end;
    }
    if (clean.length === 0) return rich;
    const out: TextItem[] = [];
    let utf16Offset = 0;
    let cursor = 0;
    let modified = false;
    for (const item of rich.items) {
      if (item.kind === 'ruby') {
        for (const code of item.base) utf16Offset += decoder.jpChar(code).length;
        out.push(item);
        while (cursor < clean.length && clean[cursor]!.start < utf16Offset) cursor++;
      } else if (item.kind !== 'run') {
        out.push(item);
      } else {
        const codes = item.codes;
        const runStart = utf16Offset;
        const codeStarts = new Int32Array(codes.length);
        const codeEnds = new Int32Array(codes.length);
        for (let k = 0; k < codes.length; k++) {
          codeStarts[k] = utf16Offset;
          utf16Offset += decoder.jpChar(codes[k]!).length;
          codeEnds[k] = utf16Offset;
        }
        const runEnd = utf16Offset;
        while (cursor < clean.length && clean[cursor]!.start < runStart) cursor++;
        let emittedUpTo = 0;
        let runModified = false;
        while (cursor < clean.length) {
          const sp = clean[cursor]!;
          if (sp.start >= runEnd) break;
          cursor++;
          if (sp.end > runEnd) continue;
          let gStart = -1;
          for (let k = emittedUpTo; k < codes.length; k++) {
            if (codeStarts[k] === sp.start && codeEnds[k]! > sp.start) {
              gStart = k;
              break;
            }
            if (codeStarts[k]! > sp.start) break;
          }
          if (gStart < 0) continue;
          let gEndExcl = -1;
          for (let k = gStart; k < codes.length; k++) {
            if (codeEnds[k] === sp.end && codeStarts[k]! < sp.end) {
              gEndExcl = k + 1;
              break;
            }
            if (codeEnds[k]! > sp.end) break;
          }
          if (gEndExcl <= gStart) continue;
          const readingCodes = SjisKanaEncoder.encode(sp.reading);
          if (readingCodes === null) continue;
          if (gStart > emittedUpTo) out.push(TextItems.run(codes.slice(emittedUpTo, gStart), item.size, item.style));
          out.push(TextItems.ruby(codes.slice(gStart, gEndExcl), readingCodes, item.size, true));
          emittedUpTo = gEndExcl;
          runModified = true;
          modified = true;
        }
        if (!runModified) out.push(item);
        else if (emittedUpTo < codes.length) out.push(TextItems.run(codes.slice(emittedUpTo), item.size, item.style));
      }
    }
    return modified ? richText(out) : rich;
  },
};

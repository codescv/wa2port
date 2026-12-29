import { Cp932 } from '../text/cp932.js';
import type { RangeReader } from './kcap-archive.js';

/** One entry of a `LAC\0` audio archive: payload bytes `[offset, offset + size)` of the archive file. */
export interface LacEntry {
  readonly name: string;
  readonly offset: number;
  readonly size: number;
}

/**
 * Reader for Leaf `LAC\0` audio archives (`BGM.PAK`, `SE.PAK`, `VOICE.PAK`, and their `IC/` copies)
 * (port of `LacArchive.kt`).
 *
 * Layout: `"LAC\0" u32 count`, then `count` × 40-byte entries
 * `{char name[32] (each byte XOR 0xFF, padding = raw 0x00), u32 size, u32 offset}`.
 * Payloads are stored uncompressed (OGG Vorbis / RIFF WAV) and are streamed via slice offsets.
 */
export class LacArchive {
  static readonly ENTRY_SIZE = 40;

  readonly entries: readonly LacEntry[];
  private readonly byName: Map<string, LacEntry>;

  constructor(
    readonly relPath: string,
    readonly size: number,
    entries: readonly LacEntry[],
    private readonly reader: RangeReader | null,
  ) {
    this.entries = entries;
    this.byName = new Map();
    for (const e of entries) this.byName.set(e.name.toLowerCase(), e);
  }

  static isLac(head: Uint8Array): boolean {
    return head.length >= 4 && head[0] === 0x4c && head[1] === 0x41 && head[2] === 0x43 && head[3] === 0;
  }

  static entryCount(head: Uint8Array, label = 'archive'): number {
    if (!LacArchive.isLac(head) || head.length < 8) throw new Error(`${label}: not a LAC archive`);
    const count = new DataView(head.buffer, head.byteOffset, head.byteLength).getInt32(4, true);
    if (count < 0 || count > 1_000_000) throw new Error(`${label}: bad entry count ${count}`);
    return count;
  }

  static parseToc(toc: Uint8Array, count: number): LacEntry[] {
    const padded = toc.length >= count * LacArchive.ENTRY_SIZE ? toc : (() => {
      const p = new Uint8Array(count * LacArchive.ENTRY_SIZE);
      p.set(toc);
      return p;
    })();
    const dv = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
    const out: LacEntry[] = [];
    for (let k = 0; k < count; k++) {
      const o = k * LacArchive.ENTRY_SIZE;
      // Terminate on the first *raw* 0x00 (padding), then undo the XOR on the name bytes.
      let n = 0;
      while (n < 32 && padded[o + n] !== 0) n++;
      const plain = new Uint8Array(n);
      for (let i = 0; i < n; i++) plain[i] = padded[o + i]! ^ 0xff;
      const size = dv.getInt32(o + 32, true);
      const off = dv.getUint32(o + 36, true);
      out.push({ name: Cp932.decode(plain), offset: off, size });
    }
    return out;
  }

  static fromBytes(relPath: string, data: Uint8Array): LacArchive {
    const count = LacArchive.entryCount(data, relPath);
    const entries = LacArchive.parseToc(data.subarray(8, 8 + count * LacArchive.ENTRY_SIZE), count);
    return new LacArchive(relPath, data.length, entries, async (o, l) => data.subarray(o, Math.min(data.length, o + l)));
  }

  find(name: string): LacEntry | null {
    return this.byName.get(name.toLowerCase()) ?? null;
  }

  contains(name: string): boolean {
    return this.find(name) !== null;
  }

  async read(entry: LacEntry): Promise<Uint8Array> {
    if (!this.reader) throw new Error(`${this.relPath}: no reader`);
    const got = await this.reader(entry.offset, entry.size);
    if (got.length >= entry.size) return got.length === entry.size ? got : got.subarray(0, entry.size);
    const out = new Uint8Array(entry.size);
    out.set(got);
    return out;
  }

  async readByName(name: string): Promise<Uint8Array | null> {
    const e = this.find(name);
    return e ? this.read(e) : null;
  }
}

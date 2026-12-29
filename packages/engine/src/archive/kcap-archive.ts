import { Cp932 } from '../text/cp932.js';
import { OkumuraLzss } from './okumura-lzss.js';

/** One entry of a Leaf `KCAP` archive. */
export interface KcapEntry {
  readonly flag: number;
  readonly name: string;
  /** Raw FILETIME as a BigInt (64-bit). */
  readonly fileTime: bigint;
  readonly offset: number;
  readonly size: number;
}

/** `0xCCCCCCCC` (and anything other than 0/1) marks directory / junk index rows. */
export function kcapIsFile(e: KcapEntry): boolean {
  return e.flag === 0 || e.flag === 1;
}

export function kcapIsCompressed(e: KcapEntry): boolean {
  return e.flag === 1;
}

/** Async positional byte reader (main-thread `ResourceSource.readRange`). */
export type RangeReader = (offset: number, length: number) => Promise<Uint8Array>;

/**
 * Reader for Leaf `KCAP` `.pak` archives (port of `KcapArchive.kt`).
 *
 * Layout: `"KCAP" u32 u32 u32 count`, then `count` × 44-byte entries
 * `{u32 flag, char name[24] (cp932), u64 FILETIME, u32 offset, u32 size}`. Compressed payloads
 * (`flag == 1`) start with `u32 csize, u32 usize` followed by LZSS data; we always decompress
 * `raw[8 : entry.size]` until `usize` bytes are produced (never trusting `csize`).
 *
 * The table of contents is parsed once (at `Wa2Assets.open()`); payloads are fetched through
 * [RangeReader] unless the whole archive was preloaded ([data]), in which case [readSync] works.
 */
export class KcapArchive {
  static readonly ENTRY_SIZE = 44;

  readonly entries: readonly KcapEntry[];
  readonly files: readonly KcapEntry[];
  private readonly byName: Map<string, KcapEntry>;

  constructor(
    /** Relative path of the archive inside the resource source (e.g. `IC/grp.pak`). */
    readonly relPath: string,
    readonly size: number,
    entries: readonly KcapEntry[],
    private readonly reader: RangeReader | null,
    /** Whole archive bytes when preloaded (`script.pak`, `ck-gal.pak`). */
    private readonly data: Uint8Array | null = null,
  ) {
    this.entries = entries;
    this.files = entries.filter(kcapIsFile);
    this.byName = new Map();
    for (const e of this.files) this.byName.set(e.name.toLowerCase(), e);
  }

  get isPreloaded(): boolean {
    return this.data !== null;
  }

  /** Parses the header + TOC from [head] (must hold `16 + count*44` bytes, or just 16 to learn count). */
  static entryCount(head: Uint8Array, label = 'archive'): number {
    if (head.length < 16 || head[0] !== 0x4b || head[1] !== 0x43 || head[2] !== 0x41 || head[3] !== 0x50) {
      throw new Error(`${label}: not a KCAP archive`);
    }
    const count = new DataView(head.buffer, head.byteOffset, head.byteLength).getInt32(12, true);
    if (count < 0 || count > 1_000_000) throw new Error(`${label}: bad entry count ${count}`);
    return count;
  }

  static parseToc(toc: Uint8Array, count: number): KcapEntry[] {
    const dv = new DataView(toc.buffer, toc.byteOffset, toc.byteLength);
    const list: KcapEntry[] = [];
    for (let k = 0; k < count; k++) {
      const o = k * KcapArchive.ENTRY_SIZE;
      if (o + KcapArchive.ENTRY_SIZE > toc.length) {
        // Short TOC read (EOF): the JVM reader zero-fills.
        const pad = new Uint8Array(KcapArchive.ENTRY_SIZE);
        pad.set(toc.subarray(o));
        list.push(...KcapArchive.parseToc(pad, 1));
        continue;
      }
      const flag = dv.getInt32(o, true);
      let nul = 0;
      while (nul < 24 && toc[o + 4 + nul] !== 0) nul++;
      const name = Cp932.decode(toc, o + 4, nul);
      const ft = dv.getBigInt64(o + 28, true);
      const off = dv.getUint32(o + 36, true);
      const size = dv.getInt32(o + 40, true);
      list.push({ flag, name, fileTime: ft, offset: off, size });
    }
    return list;
  }

  /** Builds an archive fully in memory (preloaded or synthetic). */
  static fromBytes(relPath: string, data: Uint8Array): KcapArchive {
    const count = KcapArchive.entryCount(data, relPath);
    const toc = data.subarray(16, 16 + count * KcapArchive.ENTRY_SIZE);
    return new KcapArchive(relPath, data.length, KcapArchive.parseToc(toc, count), null, data);
  }

  static isKcap(head: Uint8Array): boolean {
    return head.length >= 4 && head[0] === 0x4b && head[1] === 0x43 && head[2] === 0x41 && head[3] === 0x50;
  }

  find(name: string): KcapEntry | null {
    return this.byName.get(name.toLowerCase()) ?? null;
  }

  contains(name: string): boolean {
    return this.find(name) !== null;
  }

  private rawSync(offset: number, len: number): Uint8Array {
    const d = this.data!;
    const out = new Uint8Array(Math.max(0, len));
    const end = Math.min(d.length, offset + len);
    if (offset < end) out.set(d.subarray(offset, end));
    return out;
  }

  private async raw(offset: number, len: number): Promise<Uint8Array> {
    if (this.data) return this.rawSync(offset, len);
    if (!this.reader) throw new Error(`${this.relPath}: no reader`);
    const got = await this.reader(offset, Math.max(0, len));
    if (got.length >= len) return got.length === len ? got : got.subarray(0, len);
    const out = new Uint8Array(len);
    out.set(got);
    return out;
  }

  private decode(entry: KcapEntry, raw: Uint8Array): Uint8Array {
    if (!kcapIsCompressed(entry)) return raw;
    if (raw.length < 8) throw new Error(`${entry.name}: truncated LZSS header`);
    const usize = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getInt32(4, true);
    if (usize < 0 || usize > 256 << 20) throw new Error(`${entry.name}: bad usize ${usize}`);
    return OkumuraLzss.decompress(raw, 8, raw.length - 8, usize);
  }

  /** Decompressed payload of [entry] (sync; only for preloaded archives). */
  readSync(entry: KcapEntry): Uint8Array {
    if (!this.data) throw new Error(`${this.relPath}: not preloaded`);
    return this.decode(entry, this.rawSync(entry.offset, entry.size));
  }

  /** Decompressed payload of [entry]. */
  async read(entry: KcapEntry): Promise<Uint8Array> {
    return this.decode(entry, await this.raw(entry.offset, entry.size));
  }

  async readByName(name: string): Promise<Uint8Array | null> {
    const e = this.find(name);
    return e ? this.read(e) : null;
  }

  /** Reads only the first [len] decompressed bytes (cheap header peeks). */
  async readHead(entry: KcapEntry, len: number): Promise<Uint8Array> {
    if (!kcapIsCompressed(entry)) return this.raw(entry.offset, Math.min(len, entry.size));
    const raw = await this.raw(entry.offset, Math.min(entry.size, 8 + len * 2 + 64));
    const usize = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getInt32(4, true);
    return OkumuraLzss.decompress(raw, 8, raw.length - 8, Math.min(len, usize));
  }
}

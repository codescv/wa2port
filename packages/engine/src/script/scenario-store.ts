import type { RichText } from '../text/types.js';
import { Cp932 } from '../text/cp932.js';
import { RICH_EMPTY, ScenarioTextParser, splitLines } from '../text/bilingual-text.js';
import type { KcapArchive } from '../archive/kcap-archive.js';
import type { Wa2Assets } from '../archive/wa2-assets.js';
import { FunctionTable, type FuncSpec } from './function-table.js';
import { LscrProgram } from './lscr-program.js';
import { kotlinTrim, toIntOrNull } from '../util/kt.js';

/** Comma-token stream of one `NNNN.txt` (raw cp932/pseudo-SJIS bytes per token). */
export class TokenStream {
  private readonly richCache = new Map<number, RichText>();

  constructor(readonly tokens: readonly Uint8Array[]) {}

  get size(): number {
    return this.tokens.length;
  }

  get(i: number): Uint8Array {
    return this.tokens[i] ?? new Uint8Array(0);
  }

  rich(i: number): RichText {
    if (i < 0 || i >= this.tokens.length) return RICH_EMPTY;
    let r = this.richCache.get(i);
    if (!r) {
      r = ScenarioTextParser.parse(this.tokens[i]!);
      this.richCache.set(i, r);
    }
    return r;
  }

  /** Naive split on 0x2C: commas never occur as SJIS trail bytes (trail ≥ 0x40). */
  static split(data: Uint8Array): TokenStream {
    const out: Uint8Array[] = [];
    let s = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] === 0x2c) {
        out.push(data.slice(s, i));
        s = i + 1;
      }
    }
    out.push(data.slice(s));
    return new TokenStream(out);
  }
}

/** One scene: shared `.bnr` program plus the paired JP and CN token streams (1:1 by ordinal). */
export class Scene {
  constructor(
    readonly name: string,
    readonly program: LscrProgram,
    readonly jp: TokenStream,
    readonly cn: TokenStream | null,
  ) {}
}

/** `Global.vrb` entry: `type,name,init`. */
export interface GlobalVar {
  readonly type: number;
  readonly name: string;
  readonly init: number;
}

/**
 * Loads scenes from `script.pak` (JP, + `IC/script.pak` fallback) and `ck-gal.pak` (CN) (port of
 * `ScenarioStore.kt`). Both archives are preloaded whole by `Wa2Assets.open()`, so every lookup is
 * synchronous.
 */
export class ScenarioStore {
  private readonly jpArchives: readonly KcapArchive[];
  private readonly cnArchives: readonly KcapArchive[];
  private readonly cache = new Map<string, Scene>();
  private sceneNamesCache: string[] | null = null;
  private functionsCache: Map<number, FuncSpec> | null = null;
  private globalVarsCache: GlobalVar[] | null = null;
  private gflagNamesCache: string[] | null = null;

  constructor(assets: Wa2Assets) {
    this.jpArchives = [assets.kcap('script'), assets.kcap('script', true)].filter((a): a is KcapArchive => a !== null);
    this.cnArchives = [assets.kcap('ck-gal'), assets.kcap('ck-gal', true)].filter((a): a is KcapArchive => a !== null);
  }

  get hasJp(): boolean {
    return this.jpArchives.length > 0;
  }

  get hasCn(): boolean {
    return this.cnArchives.length > 0;
  }

  private readFirst(list: readonly KcapArchive[], name: string): Uint8Array | null {
    for (const a of list) {
      const e = a.find(name);
      if (e) return a.readSync(e);
    }
    return null;
  }

  private readAny(name: string): Uint8Array | null {
    return this.readFirst(this.jpArchives, name) ?? this.readFirst(this.cnArchives, name);
  }

  /** All scene names (entries with both `.txt` and `.bnr`), digits first, then lexicographic. */
  get sceneNames(): readonly string[] {
    if (this.sceneNamesCache) return this.sceneNamesCache;
    const names = new Set<string>();
    for (const a of [...this.jpArchives, ...this.cnArchives]) {
      const files = a.files.map((e) => e.name);
      const bnr = new Set(files.filter((f) => f.toLowerCase().endsWith('.bnr')).map((f) => f.slice(0, -4)));
      for (const f of files) {
        if (!f.toLowerCase().endsWith('.txt')) continue;
        const stem = f.slice(0, -4);
        if (bnr.has(stem)) names.add(stem);
      }
    }
    const isDigitStart = (s: string) => /^\p{Nd}/u.test(s);
    this.sceneNamesCache = [...names].sort((x, y) => {
      const a = isDigitStart(x) ? 0 : 1;
      const b = isDigitStart(y) ? 0 : 1;
      if (a !== b) return a - b;
      return x < y ? -1 : x > y ? 1 : 0;
    });
    return this.sceneNamesCache;
  }

  scene(name: string): Scene | null {
    const key = name.toLowerCase();
    const hit = this.cache.get(key);
    if (hit) return hit;
    const bnr = this.readAny(`${name}.bnr`);
    if (!bnr) return null;
    const prog = LscrProgram.parse(name, bnr);
    const jpTxt = this.readFirst(this.jpArchives, `${name}.txt`) ?? this.readFirst(this.cnArchives, `${name}.txt`) ?? new Uint8Array(0);
    const cnTxt = this.readFirst(this.cnArchives, `${name}.txt`);
    const sc = new Scene(name, prog, TokenStream.split(jpTxt), cnTxt ? TokenStream.split(cnTxt) : null);
    this.cache.set(key, sc);
    return sc;
  }

  get functions(): ReadonlyMap<number, FuncSpec> {
    if (this.functionsCache) return this.functionsCache;
    const out = new Map<number, FuncSpec>();
    for (const f of ['LFScriptFunc.fnc', 'LFScriptFuncEx.fnc']) {
      const data = this.readAny(f);
      if (data) for (const spec of FunctionTable.parse(data)) out.set(spec.id, spec);
    }
    this.functionsCache = out;
    return out;
  }

  get globalVars(): readonly GlobalVar[] {
    if (this.globalVarsCache) return this.globalVarsCache;
    const data = this.readAny('Global.vrb');
    const out: GlobalVar[] = [];
    if (data) {
      for (const line of splitLines(Cp932.decode(data))) {
        const f = kotlinTrim(line).split(',');
        if (f.length < 3) continue;
        out.push({ type: toIntOrNull(f[0]) ?? 0, name: f[1]!, init: toIntOrNull(kotlinTrim(f[2]!)) ?? 0 });
      }
    }
    this.globalVarsCache = out;
    return out;
  }

  /** `GFLAG.dat`: u32 count, then count × {u32 value, char name[256]}. */
  get gflagNames(): readonly string[] {
    if (this.gflagNamesCache) return this.gflagNamesCache;
    const data = this.readAny('GFLAG.dat');
    const out: string[] = [];
    if (data) {
      const n = new DataView(data.buffer, data.byteOffset, data.byteLength).getInt32(0, true);
      for (let k = 0; k < n; k++) {
        const o = 4 + k * 260 + 4;
        if (o + 256 > data.length) continue;
        let end = o + 256;
        for (let p = o; p < o + 256; p++) {
          if (data[p] === 0) {
            end = p;
            break;
          }
        }
        out.push(Cp932.decode(data, o, end - o));
      }
    }
    this.gflagNamesCache = out;
    return out;
  }
}

import type { ResourceSlice, ResourceSource, Wa2AssetsApi } from './resource-source.js';
import { buildAssetIndex, type AssetIndex, type BuildIndexOptions, type IndexedFile } from './asset-index.js';
import type { KcapArchive } from './kcap-archive.js';
import type { LacArchive } from './lac-archive.js';

const EMPTY_DIR: ReadonlyMap<string, IndexedFile> = new Map();

/**
 * Engine-faithful asset file system over a WA2 install (port of `Wa2Assets.kt`).
 *
 * Lookup order mirrors `WA2.exe`: loose `<root>/<dir>/<file>` → `<root>/patch.pak` (optional) →
 * `<root>/<dir>.pak` → `<root>/IC/<dir>.pak`. All name matching is case-insensitive.
 *
 * [open] builds the synchronous [AssetIndex] once; afterwards [exists] / [audio] / [movie] are
 * synchronous (the engine calls them inside VM opcodes) and payload reads go through
 * [ResourceSource.readRange] (main thread only), except preloaded `script.pak` / `ck-gal.pak`.
 */
export class Wa2Assets implements Wa2AssetsApi {
  private constructor(
    readonly source: ResourceSource,
    readonly index: AssetIndex,
  ) {}

  static async open(source: ResourceSource, opts: BuildIndexOptions = {}): Promise<Wa2Assets> {
    return new Wa2Assets(source, await buildAssetIndex(source, opts));
  }

  /** True when this directory looks like a WA2 install (has the JP or CN scenario archive). */
  get isValid(): boolean {
    return this.file('script.pak') !== null || this.file('ck-gal.pak') !== null;
  }

  /** Resolves a top-level file case-insensitively. */
  file(name: string): IndexedFile | null {
    return this.index.rootListing.get(name.toLowerCase()) ?? null;
  }

  icFile(name: string): IndexedFile | null {
    return this.index.icListing.get(name.toLowerCase()) ?? null;
  }

  /** Every `.pak` present in the root and `IC/` directories, sorted by path. */
  allPakFiles(): readonly { relPath: string; size: number }[] {
    return [...this.index.rootListing.values(), ...this.index.icListing.values()]
      .filter((f) => !f.isDirectory && f.name.toLowerCase().endsWith('.pak'))
      .map((f) => ({ relPath: f.relPath, size: f.size }))
      .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  }

  /** KCAP archive `<name>.pak` in the root (`ic = false`) or the `IC/` folder (`ic = true`). */
  kcap(name: string, ic = false): KcapArchive | null {
    const key = (ic ? 'ic/' : '') + `${name}.pak`.toLowerCase();
    return this.index.kcaps.get(key) ?? null;
  }

  /** LAC archive `<name>.PAK` in the root or `IC/`. */
  lac(name: string, ic = false): LacArchive | null {
    const key = (ic ? 'ic/' : '') + `${name}.pak`.toLowerCase();
    return this.index.lacs.get(key) ?? null;
  }

  /** Loose `<root>/<dir>/` listing (lower-cased names), empty when absent. */
  looseDir(dir: string): ReadonlyMap<string, IndexedFile> {
    return this.index.looseDirs.get(dir.toLowerCase()) ?? EMPTY_DIR;
  }

  /** True when [read] would find the file. */
  exists(dir: string, name: string): boolean {
    return (
      this.looseDir(dir).has(name.toLowerCase()) ||
      this.kcap('patch')?.contains(name) === true ||
      this.kcap(dir)?.contains(name) === true ||
      this.kcap(dir, true)?.contains(name) === true
    );
  }

  /**
   * Synchronous read for payloads living in preloaded archives (`script` / `ck-gal`). Returns
   * `undefined` when the lookup resolves to a non-preloaded source (use [read]), `null` when absent.
   */
  readSync(dir: string, name: string): Uint8Array | null | undefined {
    if (this.looseDir(dir).has(name.toLowerCase())) return undefined;
    for (const a of [this.kcap('patch'), this.kcap(dir), this.kcap(dir, true)]) {
      if (!a) continue;
      const e = a.find(name);
      if (!e) continue;
      return a.isPreloaded ? a.readSync(e) : undefined;
    }
    return null;
  }

  /** Reads `<dir>/<name>` following the engine search order. */
  async read(dir: string, name: string): Promise<Uint8Array | null> {
    const loose = this.looseDir(dir).get(name.toLowerCase());
    if (loose) return this.source.readRange(loose.relPath, 0, loose.size);
    for (const a of [this.kcap('patch'), this.kcap(dir), this.kcap(dir, true)]) {
      if (!a) continue;
      const e = a.find(name);
      if (e) return a.read(e);
    }
    return null;
  }

  /** Locates an audio payload (`BGM`, `SE`, `VOICE`) as a streamable slice, root archive first. */
  audio(group: string, name: string): ResourceSlice | null {
    const loose = this.looseDir(group).get(name.toLowerCase());
    if (loose) return { relPath: loose.relPath, offset: 0, length: loose.size, name: loose.name };
    for (const ic of [false, true]) {
      const a = this.lac(group, ic);
      if (!a) continue;
      const e = a.find(name);
      if (!e) continue;
      return { relPath: a.relPath, offset: e.offset, length: e.size, name: e.name };
    }
    return null;
  }

  async readAudio(group: string, name: string): Promise<Uint8Array | null> {
    const s = this.audio(group, name);
    return s ? this.source.readRange(s.relPath, s.offset, s.length) : null;
  }

  /** Movie container `mvNN{variant}.pak` (raw ASF), root first then `IC/`. */
  movie(stem: string, variant: 0 | 1 = 0): { relPath: string; size: number } | null {
    const f = this.file(`${stem}${variant}.pak`) ?? this.icFile(`${stem}${variant}.pak`);
    return f && !f.isDirectory ? { relPath: f.relPath, size: f.size } : null;
  }

  /** User-supplied loose `mvNN.mp4` (root first, then `IC/`). */
  looseMovieMp4(stem: string): { relPath: string; size: number } | null {
    const f = this.file(`${stem}.mp4`) ?? this.icFile(`${stem}.mp4`);
    return f && !f.isDirectory ? { relPath: f.relPath, size: f.size } : null;
  }

  readRange(relPath: string, offset: number, length: number): Promise<Uint8Array> {
    return this.source.readRange(relPath, offset, length);
  }

  async close(): Promise<void> {
    await this.source.close();
  }
}

import type { ResourceEntry, ResourceSource } from './resource-source.js';
import { KcapArchive } from './kcap-archive.js';
import { LacArchive } from './lac-archive.js';

/** A file known to the index: display name + relative path + size. */
export interface IndexedFile {
  readonly name: string;
  readonly relPath: string;
  readonly size: number;
  readonly isDirectory: boolean;
}

/** Archive stems whose KCAP payloads are preloaded whole at session start (~10 MB). */
export const PRELOADED_KCAP_STEMS: readonly string[] = ['script', 'ck-gal'];

/**
 * Synchronous in-memory index of a WA2 install, built once by [buildAssetIndex]: root + `IC/`
 * listings, one level of every loose root directory, and the table of contents of every KCAP / LAC
 * `.pak` (ASF movie paks are listed but not parsed). `script.pak` / `ck-gal.pak` are preloaded whole.
 */
export interface AssetIndex {
  readonly rootListing: ReadonlyMap<string, IndexedFile>;
  readonly icDir: IndexedFile | null;
  readonly icListing: ReadonlyMap<string, IndexedFile>;
  /** Loose directory listings keyed by lower-cased root directory name. */
  readonly looseDirs: ReadonlyMap<string, ReadonlyMap<string, IndexedFile>>;
  /** Keyed by `name.pak` lower-case with optional `ic/` prefix. */
  readonly kcaps: ReadonlyMap<string, KcapArchive>;
  readonly lacs: ReadonlyMap<string, LacArchive>;
}

function joinRel(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

function toIndexed(dir: string, e: ResourceEntry): IndexedFile {
  return { name: e.name, relPath: joinRel(dir, e.name), size: e.size, isDirectory: e.isDirectory };
}

function listingMap(dir: string, entries: readonly ResourceEntry[]): Map<string, IndexedFile> {
  // Kotlin `associateBy { it.name.lowercase() }`: last one wins on case-insensitive collisions.
  const m = new Map<string, IndexedFile>();
  for (const e of entries) m.set(e.name.toLowerCase(), toIndexed(dir, e));
  return m;
}

export interface BuildIndexOptions {
  /** Preload `script.pak` / `ck-gal.pak` whole (default true). */
  readonly preload?: boolean;
}

/** Builds the [AssetIndex] for [source] (the only async step before the engine runs synchronously). */
export async function buildAssetIndex(source: ResourceSource, opts: BuildIndexOptions = {}): Promise<AssetIndex> {
  const preload = opts.preload ?? true;
  const rootEntries = await source.listDir('');
  const rootListing = listingMap('', rootEntries);
  const icEntry = rootListing.get('ic');
  const icDir = icEntry && icEntry.isDirectory ? icEntry : null;
  const icListing = icDir ? listingMap(icDir.relPath, await source.listDir(icDir.relPath)) : new Map<string, IndexedFile>();

  const looseDirs = new Map<string, Map<string, IndexedFile>>();
  for (const [lower, f] of rootListing) {
    if (!f.isDirectory) continue;
    if (lower === 'ic') {
      looseDirs.set(lower, icListing);
      continue;
    }
    looseDirs.set(lower, listingMap(f.relPath, await source.listDir(f.relPath)));
  }

  const kcaps = new Map<string, KcapArchive>();
  const lacs = new Map<string, LacArchive>();
  const scan = async (listing: ReadonlyMap<string, IndexedFile>, prefix: string) => {
    for (const [lower, f] of listing) {
      if (f.isDirectory || !lower.endsWith('.pak')) continue;
      const key = prefix + lower;
      const head = await source.readRange(f.relPath, 0, 16);
      const reader = (o: number, l: number) => source.readRange(f.relPath, o, l);
      if (KcapArchive.isKcap(head)) {
        let count: number;
        try {
          count = KcapArchive.entryCount(head, f.name);
        } catch {
          continue;
        }
        const stem = lower.slice(0, -4);
        if (preload && PRELOADED_KCAP_STEMS.includes(stem)) {
          const data = await source.readRange(f.relPath, 0, f.size);
          kcaps.set(key, KcapArchive.fromBytes(f.relPath, data));
        } else {
          const toc = await source.readRange(f.relPath, 16, count * KcapArchive.ENTRY_SIZE);
          kcaps.set(key, new KcapArchive(f.relPath, f.size, KcapArchive.parseToc(toc, count), reader));
        }
      } else if (LacArchive.isLac(head)) {
        let count: number;
        try {
          count = LacArchive.entryCount(head, f.name);
        } catch {
          continue;
        }
        const toc = await source.readRange(f.relPath, 8, count * LacArchive.ENTRY_SIZE);
        lacs.set(key, new LacArchive(f.relPath, f.size, LacArchive.parseToc(toc, count), reader));
      }
    }
  };
  await scan(rootListing, '');
  await scan(icListing, 'ic/');
  return { rootListing, icDir, icListing, looseDirs, kcaps, lacs };
}

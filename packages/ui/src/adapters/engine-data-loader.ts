import { FuriganaPack, installEngineData } from '@wa2port/engine';
import cgCardsUrl from '@wa2port/engine/data/cg_cards.tsv?url';
import cnCellsUrl from '@wa2port/engine/data/cn_cells.tsv?url';
import cnRenderRemapUrl from '@wa2port/engine/data/cn_render_remap.tsv?url';
import furiganaBinUrl from '@wa2port/engine/data/wa2_furigana.bin?url';

function resolveBundleUrl(rawUrl: string): string {
  try {
    if (typeof window !== 'undefined' && window.location?.href) {
      return new URL(rawUrl, window.location.href).href;
    }
    if (typeof self !== 'undefined' && self.location?.href) {
      return new URL(rawUrl, self.location.href).href;
    }
  } catch {
    // Fall through to rawUrl.
  }
  return rawUrl;
}

async function fetchTextOrUndefined(rawUrl: string): Promise<string | undefined> {
  try {
    const res = await fetch(resolveBundleUrl(rawUrl));
    if (!res.ok) return undefined;
    return await res.text();
  } catch {
    return undefined;
  }
}

async function fetchBytes(rawUrl: string): Promise<Uint8Array> {
  const res = await fetch(resolveBundleUrl(rawUrl));
  if (!res.ok) {
    throw new Error(`Failed to fetch engine data (${res.status}): ${rawUrl}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

let installPromise: Promise<void> | null = null;
let furiganaBytesPromise: Promise<Uint8Array> | null = null;
let furiganaReadyListeners: Array<() => void> = [];
let furiganaVersion = 0;

export function getFuriganaDataVersion(): number {
  return furiganaVersion;
}

export function onFuriganaDataReady(cb: () => void): () => void {
  furiganaReadyListeners.push(cb);
  return () => {
    furiganaReadyListeners = furiganaReadyListeners.filter((x) => x !== cb);
  };
}

/**
 * Fetches bundled engine TSV tables (`cn_cells.tsv`, `cn_render_remap.tsv`, `cg_cards.tsv`)
 * and registers a lazy URL loader for `wa2_furigana.bin` (1.25 MB, never inlined into JS).
 */
export function ensureEngineDataInstalled(): Promise<void> {
  if (installPromise) return installPromise;
  installPromise = (async () => {
    if (typeof fetch !== 'function') return;
    const [cnCellsTsv, cnRenderRemapTsv, cgCardsTsv] = await Promise.all([
      fetchTextOrUndefined(cnCellsUrl),
      fetchTextOrUndefined(cnRenderRemapUrl),
      fetchTextOrUndefined(cgCardsUrl),
    ]);

    installEngineData({
      ...(cnCellsTsv !== undefined ? { cnCellsTsv } : {}),
      ...(cnRenderRemapTsv !== undefined ? { cnRenderRemapTsv } : {}),
      ...(cgCardsTsv !== undefined ? { cgCardsTsv } : {}),
      furiganaBin: () => {
        if (!furiganaBytesPromise) {
          furiganaBytesPromise = fetchBytes(furiganaBinUrl);
        }
        return furiganaBytesPromise;
      },
    });

    // Warm furigana binary lazily in the background without blocking startup paint.
    void FuriganaPack.loadShared()
      .then((pack) => {
        if (!pack.isEmpty) {
          furiganaVersion += 1;
          for (const cb of furiganaReadyListeners) cb();
        }
      })
      .catch(() => {});
  })();

  installPromise.catch(() => {
    installPromise = null;
  });
  return installPromise;
}

export const ENGINE_DATA_URLS = {
  cnCellsUrl,
  cnRenderRemapUrl,
  cgCardsUrl,
  furiganaBinUrl,
} as const;

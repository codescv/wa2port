/**
 * Shared access to the real WA2 install used by the real-asset test suites (port of
 * `TestAssets.kt`). Resolves `WA2_RESOURCE_DIR` (or `WA2_ROOT`); suites gate on [TestAssets.available]
 * and skip cleanly when unset. Node-only (tests run under vitest's node environment).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ResourceEntry, ResourceSource } from '../archive/resource-source.js';
import { Wa2Assets } from '../archive/wa2-assets.js';
import { installEngineData } from '../data/engine-data.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ENGINE_DATA_DIR = path.resolve(here, '../../data');

/** Installs the bundled `packages/engine/data/*` files (like a host does at startup). */
export function installTestEngineData(): void {
  installEngineData({
    cnCellsTsv: fs.readFileSync(path.join(ENGINE_DATA_DIR, 'cn_cells.tsv'), 'utf8'),
    cnRenderRemapTsv: fs.readFileSync(path.join(ENGINE_DATA_DIR, 'cn_render_remap.tsv'), 'utf8'),
    cgCardsTsv: fs.readFileSync(path.join(ENGINE_DATA_DIR, 'cg_cards.tsv'), 'utf8'),
    furiganaBin: async () => new Uint8Array(fs.readFileSync(path.join(ENGINE_DATA_DIR, 'wa2_furigana.bin'))),
  });
}

/** Read-only `ResourceSource` over a local directory (test / tooling only). */
export class NodeResourceSource implements ResourceSource {
  readonly kind = 'memory' as const;
  readonly displayLabel: string;
  private readonly fds = new Map<string, number>();

  constructor(readonly root: string) {
    this.displayLabel = root;
  }

  private abs(rel: string): string {
    return path.join(this.root, ...rel.split('/').filter(Boolean));
  }

  async listDir(rel: string): Promise<readonly ResourceEntry[]> {
    const dir = this.abs(rel);
    return fs
      .readdirSync(dir)
      .map((name) => {
        const st = fs.statSync(path.join(dir, name));
        return { name, lowerName: name.toLowerCase(), isDirectory: st.isDirectory(), size: st.isDirectory() ? 0 : st.size };
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async stat(rel: string): Promise<{ size: number } | null> {
    try {
      return { size: fs.statSync(this.abs(rel)).size };
    } catch {
      return null;
    }
  }

  async readRange(rel: string, offset: number, length: number): Promise<Uint8Array> {
    let fd = this.fds.get(rel);
    if (fd === undefined) {
      fd = fs.openSync(this.abs(rel), 'r');
      this.fds.set(rel, fd);
    }
    const buf = Buffer.alloc(length);
    let n = 0;
    while (n < length) {
      const k = fs.readSync(fd, buf, n, length - n, offset + n);
      if (k <= 0) break;
      n += k;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, n);
  }

  async close(): Promise<void> {
    for (const fd of this.fds.values()) fs.closeSync(fd);
    this.fds.clear();
  }
}

function resolveRoot(): string {
  const env = process.env['WA2_RESOURCE_DIR'] ?? process.env['WA2_ROOT'];
  return env && env.length > 0 ? path.resolve(env) : '';
}

let assetsPromise: Promise<Wa2Assets> | null = null;

export const TestAssets = {
  root: resolveRoot(),

  /** True when a WA2 install (script.pak or ck-gal.pak) is present at `WA2_RESOURCE_DIR`. */
  get available(): boolean {
    const r = TestAssets.root;
    return r.length > 0 && (fs.existsSync(path.join(r, 'script.pak')) || fs.existsSync(path.join(r, 'ck-gal.pak')));
  },

  /** Opens (once) the indexed assets; callers must gate on [available]. */
  require(): Promise<Wa2Assets> {
    if (!TestAssets.available) throw new Error(`WA2 resources not found at '${TestAssets.root}' (set WA2_RESOURCE_DIR)`);
    installTestEngineData();
    if (!assetsPromise) assetsPromise = Wa2Assets.open(new NodeResourceSource(TestAssets.root));
    return assetsPromise;
  },
};

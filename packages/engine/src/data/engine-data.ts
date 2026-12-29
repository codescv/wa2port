/**
 * Host-installed bundled data files (`packages/engine/data/*`, copied verbatim from the legacy
 * `core/src/main/resources/wa2/`). The engine performs no I/O itself: hosts read the files with
 * their bundler / platform and call [installEngineData] once at startup. Missing data degrades
 * exactly like the Kotlin classpath fallbacks (empty CN table, stem-grouped CG gallery, empty
 * furigana pack).
 */
export interface EngineDataFiles {
  /** `data/cn_cells.tsv` (UTF-8 text). */
  readonly cnCellsTsv?: string;
  /** `data/cn_render_remap.tsv` (UTF-8 text). */
  readonly cnRenderRemapTsv?: string;
  /** `data/cg_cards.tsv` (UTF-8 text). */
  readonly cgCardsTsv?: string;
  /** Lazy loader of `data/wa2_furigana.bin` (1.2 MB; only fetched on first furigana use). */
  readonly furiganaBin?: () => Promise<Uint8Array>;
}

let installed: EngineDataFiles = {};
const listeners: Array<() => void> = [];

/** Installs (or replaces) the bundled data; resets every lazily derived table. */
export function installEngineData(files: EngineDataFiles): void {
  installed = { ...files };
  for (const l of listeners) l();
}

export function engineData(): EngineDataFiles {
  return installed;
}

/** Registers a reset hook invoked whenever [installEngineData] runs (internal). */
export function onEngineDataInstalled(fn: () => void): void {
  listeners.push(fn);
}

/** Relative file names inside `packages/engine/data/`. */
export const ENGINE_DATA_FILES = {
  cnCells: 'cn_cells.tsv',
  cnRenderRemap: 'cn_render_remap.tsv',
  cgCards: 'cg_cards.tsv',
  sjisRows: 'sjis_rows.txt',
  furigana: 'wa2_furigana.bin',
} as const;

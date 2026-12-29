import type { Wa2Assets } from '../archive/wa2-assets.js';
import type { SystemData } from '../engine/save-data.js';
import { engineData } from '../data/engine-data.js';
import { splitLines } from '../text/bilingual-text.js';
import { Wa2I18n, type Wa2Strings } from '../i18n/strings.js';
import { pad, toIntOrNull } from '../util/kt.js';

/** Chapter bucket for event CG cards. */
export type CgCategory = 'IC' | 'CC' | 'OTHER';

export const CgCategories: Readonly<Record<CgCategory, { readonly labelCn: string; readonly labelEn: string }>> = {
  IC: { labelCn: 'IC 序章', labelEn: 'Introductory Chapter' },
  CC: { labelCn: 'CC 终章·Coda', labelEn: 'Closing Chapter / Coda' },
  OTHER: { labelCn: '其他', labelEn: 'Other' },
};

export function cgCategoryLabel(c: CgCategory, strings: Wa2Strings = Wa2I18n.s): string {
  return c === 'IC' ? strings.cgFilterIc : c === 'CC' ? strings.cgFilterCc : strings.cgCategoryOther;
}

/** Maps the first digit of a CG stem (`1` = IC, `2`/`3` = CC/Coda, others = OTHER). */
export function cgCategoryFromStem(stemDigits: string): CgCategory {
  const c = stemDigits[0];
  return c === '1' ? 'IC' : c === '2' || c === '3' ? 'CC' : 'OTHER';
}

/** One event CG gallery card (`WA2.exe` card table `.data 0x4c01b0`, or 5-digit stem fallback). */
export class CgGroup {
  constructor(
    readonly id: string,
    readonly category: CgCategory,
    readonly variations: readonly string[],
    readonly variationArchives: ReadonlyMap<string, string> = new Map(),
    readonly record = -1,
  ) {}

  /** Numeric stem of the card's primary CG (e.g. `"100100"` for `"v100100"`). */
  get stemDigits(): string {
    let i = 0;
    while (i < this.id.length && !/\p{Nd}/u.test(this.id[i]!)) i++;
    return this.id.slice(i);
  }

  get cover(): string {
    const c = this.variations[0];
    if (c === undefined) throw new Error('List is empty.');
    return c;
  }

  coverFor(system: SystemData, showAll = false): string {
    if (showAll) return this.cover;
    return this.variations.find((v) => CgGallery.isUnlocked(v, system)) ?? this.cover;
  }

  isUnlocked(system: SystemData): boolean {
    return this.variations.some((v) => CgGallery.isUnlocked(v, system)) || CgGallery.isUnlocked(this.id, system);
  }

  unlockedCount(system: SystemData): number {
    return this.variations.filter((v) => CgGallery.isUnlocked(v, system)).length;
  }
}

interface CardRow {
  readonly record: number;
  readonly category: CgCategory;
  readonly stems: readonly number[];
}

const CG_FILE_REGEX = /^([vh])(\d{6})\.tga$/i;
const DIGITS_6_REGEX = /\d{6}/;
const DIGITS_5_REGEX = /\d{5}/;

/** 8 `v*.tga` files present in the archives that belong to no card and stay hidden. */
export const HIDDEN_STEMS: ReadonlySet<number> = new Set([101301, 101401, 101501, 101601, 102301, 103201, 200301, 220300]);
export const HIDDEN_FILES: ReadonlySet<string> = new Set([...HIDDEN_STEMS].map((s) => `v${pad(s, 6)}.tga`));

function stripTga(s: string): string {
  return s.endsWith('.tga') ? s.slice(0, -4) : s;
}

/**
 * Event CG index across loose `grp/`, `patch.pak`, `grp.pak` and `IC/grp.pak`, organized by the
 * `WA2.exe` card table (`data/cg_cards.tsv`, 149 cards / 272 variants) with a 5-digit stem fallback
 * (port of `CgGallery.kt`).
 */
export class CgGallery {
  constructor(
    readonly groups: readonly CgGroup[],
    readonly variationArchives: ReadonlyMap<string, string>,
  ) {}

  archiveOf(variation: string): string | null {
    return this.variationArchives.get(normalizeVariationFile(variation)) ?? null;
  }

  groupsFor(category: CgCategory | null): readonly CgGroup[] {
    return category === null ? this.groups : this.groups.filter((g) => g.category === category);
  }

  isGroupUnlocked(group: CgGroup, system: SystemData): boolean {
    return group.isUnlocked(system);
  }

  /** Checks whether a variation or group [name] is unlocked. */
  isNameUnlocked(name: string, system: SystemData): boolean {
    const g = this.groups.find((it) => it.id.toLowerCase() === name.trim().toLowerCase() && !name.toLowerCase().endsWith('.tga'));
    if (g && g.variations.length > 1 && name.length <= 6) return g.isUnlocked(system);
    return CgGallery.isUnlocked(name, system);
  }

  static readonly HIDDEN_STEMS = HIDDEN_STEMS;
  static readonly HIDDEN_FILES = HIDDEN_FILES;

  /**
   * Builds the gallery index from [assets] using [cardTable] (default: installed `cg_cards.tsv`),
   * falling back to 5-digit stem grouping when the table is unavailable (pass `null`).
   */
  static fromAssets(assets: Wa2Assets, cardTable: string | null | undefined = engineData().cgCardsTsv): CgGallery {
    const allSources = scanArchiveSources(assets);
    const cardRows = cardTable != null ? loadCardTable(cardTable) : [];
    if (cardRows.length > 0) {
      const cardGroups: CgGroup[] = [];
      const usedSources = new Map<string, string>();
      for (const row of cardRows) {
        const vars = row.stems.map((s) => `v${pad(s, 6)}.tga`).filter((v) => allSources.has(v));
        if (vars.length === 0) continue;
        const groupArchives = new Map<string, string>();
        for (const v of vars) {
          const src = allSources.get(v)!;
          groupArchives.set(v, src);
          usedSources.set(v, src);
        }
        cardGroups.push(new CgGroup(`v${pad(row.stems[0]!, 6)}`, row.category, vars, groupArchives, row.record));
      }
      if (cardGroups.length > 0) return new CgGallery(cardGroups, usedSources);
    }
    return CgGallery.fromStemFallback(allSources);
  }

  /** Fallback grouping by 5-digit stem prefix when `cg_cards.tsv` is missing. */
  static fromStemFallback(allSources: ReadonlyMap<string, string>): CgGallery {
    const filtered = new Map<string, string>();
    for (const [k, v] of allSources) if (!HIDDEN_FILES.has(k)) filtered.set(k, v);
    const byGroup = new Map<string, string[]>();
    for (const fileName of filtered.keys()) {
      const groupId = fileName.substring(0, 6);
      let l = byGroup.get(groupId);
      if (!l) {
        l = [];
        byGroup.set(groupId, l);
      }
      l.push(fileName);
    }
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const entries = [...byGroup.entries()].sort(
      (x, y) => cmp(x[0].substring(1, 6), y[0].substring(1, 6)) || (x[0].startsWith('v') ? 0 : 1) - (y[0].startsWith('v') ? 0 : 1) || cmp(x[0], y[0]),
    );
    const groups = entries.map(([groupId, vars]) => {
      const sortedVars = vars.slice().sort(cmp);
      const stem5 = groupId.substring(1, 6);
      return new CgGroup(groupId, cgCategoryFromStem(stem5), sortedVars, new Map(sortedVars.map((v) => [v, filtered.get(v)!] as const)));
    });
    return new CgGallery(groups, filtered);
  }

  /** Whether a CG variation or stem [name] is marked seen in `SystemData.cgFlags`. */
  static isUnlocked(name: string, system: SystemData): boolean {
    if (system.cgFlags.size === 0) return false;
    const trimmed = stripTga(name.trim().toLowerCase());
    if (trimmed.length === 0) return false;
    const stem6 = DIGITS_6_REGEX.exec(trimmed)?.[0];
    if (stem6 !== undefined) {
      const prefix = trimmed.startsWith('h') ? 'h' : 'v';
      const canonical = `${prefix}${stem6}`;
      const stem5 = stem6.substring(0, 5);
      for (const raw of system.cgFlags) {
        const f = stripTga(raw.trim().toLowerCase());
        if (f === canonical || f === stem6 || (f.includes(':') && f.includes(stem5))) return true;
      }
      return false;
    }
    const stem5 = DIGITS_5_REGEX.exec(trimmed)?.[0] ?? trimmed;
    for (const raw of system.cgFlags) {
      const f = stripTga(raw.trim().toLowerCase());
      if (f === trimmed || f.includes(stem5)) return true;
    }
    return false;
  }
}

function scanArchiveSources(assets: Wa2Assets): Map<string, string> {
  const sources = new Map<string, string>();
  const recordName = (rawName: string, label: string) => {
    const m = CG_FILE_REGEX.exec(rawName.trim());
    if (!m) return;
    const key = `${m[1]!.toLowerCase()}${m[2]!}.tga`;
    if (!sources.has(key)) sources.set(key, label);
  };
  // 1. Loose <root>/grp/ directory
  for (const f of assets.looseDir('grp').values()) if (!f.isDirectory) recordName(f.name, 'grp');
  // 2. Optional patch.pak
  for (const e of assets.kcap('patch')?.files ?? []) recordName(e.name, 'patch.pak');
  // 3. Root grp.pak
  for (const e of assets.kcap('grp', false)?.files ?? []) recordName(e.name, 'grp.pak');
  // 4. IC/grp.pak
  for (const e of assets.kcap('grp', true)?.files ?? []) recordName(e.name, 'IC/grp.pak');
  return sources;
}

function loadCardTable(text: string): CardRow[] {
  const rows: CardRow[] = [];
  for (const raw of splitLines(text)) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const rec = toIntOrNull(parts[0]!.trim());
    if (rec === null) continue;
    const catRaw = parts[1]!.trim().toUpperCase();
    const cat: CgCategory = catRaw === 'IC' || catRaw === 'CC' || catRaw === 'OTHER' ? catRaw : rec < 36 ? 'IC' : 'CC';
    const stems = parts[2]!.split(',').map((s) => toIntOrNull(s.trim())).filter((n): n is number => n !== null && n > 0);
    if (stems.length > 0) rows.push({ record: rec, category: cat, stems });
  }
  return rows;
}

function normalizeVariationFile(variation: string): string {
  const lower = variation.trim().toLowerCase();
  return lower.endsWith('.tga') ? lower : `${lower}.tga`;
}

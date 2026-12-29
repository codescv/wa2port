import type { RichText, TextLang } from '@wa2port/engine';
import { decodeTgaIndexed, indexedToAlpha8 } from '../workers/codecs.js';
import { ByteLruCache } from './texture-lru.js';

export const BODY_ATLAS = '本体80.tga';
export const OUTLINE_ATLAS = '袋影80.tga';
export const CELLS_PER_ROW = 80;
export const FONT_MAP_CELLS = 7680;
export const MIN_RUBY_SCALE = 0.34;
/** Fraction of an atlas cell forming one em (30/40). */
export const CELL_EM = 0.75;
/** Cell-relative offset of the em box top-left corner (4/40). */
export const CELL_ORIGIN = 0.1;

export type ReflowMode = 'KEEP_ALL' | 'SENTENCE' | 'JOIN_ALL';

/**
 * Exact `WA2.exe` range table B (`Wa2FontMap.kt:23-39`, 59 inclusive `{lo, hi}` ranges, 7655 cells,
 * including `0x??7F` codes used by the CN atlas).
 */
const FONT_MAP_RANGES = new Int32Array([
  0x0020, 0x007d, 0xffb1, 0xffdd,
  0x8140, 0x81ac, 0x81b8, 0x81bf, 0x81c8, 0x81ce, 0x81da, 0x81fc,
  0x824f, 0x8258, 0x8260, 0x8279, 0x8281, 0x829a, 0x829f, 0x82f1,
  0x8340, 0x8396, 0x839f, 0x83b6, 0x83bf, 0x83d6,
  0x8440, 0x8460, 0x8470, 0x8491, 0x849f, 0x84be,
  0x8740, 0x875d, 0x875f, 0x8775, 0x877e, 0x878f,
  0x889f, 0x88fc,
  0x8940, 0x89fc, 0x8a40, 0x8afc, 0x8b40, 0x8bfc, 0x8c40, 0x8cfc, 0x8d40, 0x8dfc,
  0x8e40, 0x8efc, 0x8f40, 0x8ffc, 0x9040, 0x90fc, 0x9140, 0x91fc, 0x9240, 0x92fc,
  0x9340, 0x93fc, 0x9440, 0x94fc, 0x9540, 0x95fc, 0x9640, 0x96fc, 0x9740, 0x97fc,
  0x9840, 0x9872, 0x989f, 0x98fc,
  0x9940, 0x99fc, 0x9a40, 0x9afc, 0x9b40, 0x9bfc, 0x9c40, 0x9cfc, 0x9d40, 0x9dfc,
  0x9e40, 0x9efc, 0x9f40, 0x9ffc,
  0xe040, 0xe0fc, 0xe140, 0xe1fc, 0xe240, 0xe2fc, 0xe340, 0xe3fc, 0xe440, 0xe4fc,
  0xe540, 0xe5fc, 0xe640, 0xe6fc, 0xe740, 0xe7fc, 0xe840, 0xe8fc, 0xe940, 0xe9fc,
  0xea40, 0xeaa4,
  0xf040, 0xf0c0,
  0xfa40, 0xfafc, 0xfb40, 0xfbfc, 0xfc40, 0xfc4b,
]);

const RANGE_COUNT = FONT_MAP_RANGES.length / 2;
const RANGE_STARTS = new Int32Array(RANGE_COUNT);
let totalMapped = 0;
for (let k = 0; k < RANGE_COUNT; k++) {
  RANGE_STARTS[k] = totalMapped;
  totalMapped += FONT_MAP_RANGES[2 * k + 1]! - FONT_MAP_RANGES[2 * k]! + 1;
}

export const MAPPED_GLYPH_CELLS = totalMapped; // 7655

export function fontCode16(code: number): number {
  return code >= 0x80 && code <= 0xff ? 0xff00 | code : code;
}

/** Cell index for an engine glyph code, or `-1` when unmapped (`Wa2FontMap.cellOf`). */
export function fontCellOf(code: number): number {
  const c = fontCode16(code);
  for (let k = 0; k < RANGE_COUNT; k++) {
    const lo = FONT_MAP_RANGES[2 * k]!;
    const hi = FONT_MAP_RANGES[2 * k + 1]!;
    if (c >= lo && c <= hi) {
      return RANGE_STARTS[k]! + (c - lo);
    }
  }
  return -1;
}

export function fontCellX(cell: number, cellSize: number): number {
  return (cell % CELLS_PER_ROW) * cellSize;
}

export function fontCellY(cell: number, cellSize: number): number {
  return Math.floor(cell / CELLS_PER_ROW) * cellSize;
}

/** Closing punctuation allowed to hang past the right edge (`GlyphAtlasText.HANGING`). */
export const HANGING_CODES = new Set<number>([
  0x8141, 0x8142, 0x8143, 0x8144, 0x8145, 0x8146, 0x8147, 0x8148, 0x8149,
  0x8163, 0x8164,
  0x8166, 0x8168, 0x816a, 0x816c, 0x816e, 0x8170, 0x8172, 0x8174, 0x8176, 0x8178, 0x817a,
  0x815b, 0x8160,
  0x2c, 0x2e, 0x21, 0x3f,
]);

/** JIS X 4051 forbidden line-start codes (`GlyphAtlasText.NO_LINE_START`). */
export const NO_LINE_START_CODES = new Set<number>([
  ...HANGING_CODES,
  0x829f, 0x82a1, 0x82a3, 0x82a5, 0x82a7, 0x82c1, 0x82e1, 0x82e3, 0x82e5, 0x82ec,
  0x8340, 0x8342, 0x8344, 0x8346, 0x8348, 0x8362, 0x8383, 0x8385, 0x8387, 0x838e, 0x8395, 0x8396,
  0x8152, 0x8153, 0x8154, 0x8155, 0x8156, 0x8158, 0x8159,
]);

const SENTENCE_END_CODES = new Set<number>([
  0x8142, 0x8148, 0x8149, 0x8163, 0x8164,
  0x8176, 0x8178, 0x816a, 0x816e, 0x8172, 0x8174, 0x817a, 0x8168, 0x8166,
  0x2e, 0x21, 0x3f,
]);

const OPENER_CODES = new Set<number>([
  0x8175, 0x8177, 0x8169, 0x816d, 0x8171, 0x8173, 0x8179, 0x8167, 0x8165,
]);

/** Exact `MessageLayout.balancedCap` (`MessageLayout.kt:85-92`). */
export function balancedCap(chars: number, maxChars: number): number {
  if (maxChars <= 0 || chars <= maxChars) return maxChars;
  const lines = Math.ceil(chars / maxChars);
  const even = Math.ceil(chars / lines);
  const lastWithSlack = chars - (lines - 1) * (even + 1);
  const slack = lastWithSlack >= Math.max(4, even / 2) ? 1 : 0;
  return Math.min(maxChars, even + slack);
}

export interface PlacedGlyph {
  readonly code: number;
  readonly x: number;
  readonly top: number;
  readonly size: number;
  readonly advance: number;
  readonly index: number;
}

export interface PlacedRuby {
  readonly code: number;
  readonly x: number;
  readonly top: number;
  readonly baseIndex: number;
  readonly size: number;
  readonly auto: boolean;
  readonly groupId: number;
}

export interface RubyGroup {
  readonly groupId: number;
  readonly startGlyph: number;
  readonly endGlyph: number;
  readonly auto: boolean;
}

export class TextLayout {
  constructor(
    readonly glyphs: readonly PlacedGlyph[],
    readonly rubies: readonly PlacedRuby[],
    readonly sizePx: number,
    readonly height: number,
    readonly lineCount: number,
    readonly glyphCount: number,
    readonly endX: number,
    readonly endY: number,
    readonly pageBreaks: readonly number[],
    readonly rubyGroups: readonly RubyGroup[],
  ) {}

  autoRubyGroupForGlyph(glyphIndex: number): number {
    if (glyphIndex < 0 || this.rubyGroups.length === 0) return -1;
    let lo = 0;
    let hi = this.rubyGroups.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const g = this.rubyGroups[mid]!;
      if (glyphIndex < g.startGlyph) hi = mid - 1;
      else if (glyphIndex >= g.endGlyph) lo = mid + 1;
      else return g.auto ? g.groupId : -1;
    }
    return -1;
  }

  cursorAfter(visibleGlyphs: number): { x: number; y: number } {
    if (visibleGlyphs >= this.glyphs.length) return { x: this.endX, y: this.endY };
    if (visibleGlyphs <= 0) {
      const first = this.glyphs[0];
      return { x: first?.x ?? 0, y: first?.top ?? this.endY };
    }
    const g = this.glyphs[visibleGlyphs - 1]!;
    return { x: g.x + g.advance, y: g.top };
  }

  revealedHeight(visibleGlyphs: number): number {
    if (visibleGlyphs <= 0 || this.glyphs.length === 0) return 0;
    if (visibleGlyphs >= this.glyphs.length) return this.height;
    const g = this.glyphs[visibleGlyphs - 1]!;
    return Math.min(this.height, g.top + g.size);
  }
}

export interface GlyphAtlasData {
  readonly width: number;
  readonly height: number;
  readonly cellSize: number;
  readonly bodyAlpha: Uint8Array;
  readonly outlineAlpha: Uint8Array | null;
}

export interface GlyphQuad {
  readonly cell: number;
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
  readonly color: string;
}

export interface FallbackGlyphDraw {
  readonly code: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly color: string;
  readonly outline: boolean;
}

export interface GlyphDrawPlan {
  readonly outlineQuads: readonly GlyphQuad[];
  readonly bodyQuads: readonly GlyphQuad[];
  readonly fallbackDraws: readonly FallbackGlyphDraw[];
}

export interface GlyphDrawOptions {
  readonly color: string;
  readonly outlineColor?: string | null;
  readonly visibleGlyphs?: number;
  readonly hideAutoRuby?: boolean;
  readonly revealedRubyGroups?: ReadonlySet<number>;
}

export interface GlyphAtlasTextOptions {
  readonly loadAtlasFile?: (dir: 'fnt' | 'fon', name: string) => Promise<Uint8Array | null>;
  readonly decodeIndexedAlpha8?: (
    bytes: Uint8Array,
  ) => Promise<{ width: number; height: number; alpha: Uint8Array }>;
  /** Remaps raw CN atlas cell index (e.g. `CnCellTable.atlasCell`). */
  readonly mapCnCell?: (rawCell: number) => number;
  /** Optional fallback decoder when the bitmap atlas is missing. */
  readonly decodeFallbackChar?: (code: number, lang: TextLang) => string;
  readonly lineSpacing?: number;
  readonly letterSpacing?: number;
  readonly rubyScale?: number;
  readonly smallScale?: number;
  readonly pageBreakIsNewLine?: boolean;
  readonly outlineColor?: string | null;
}

interface LayoutChunk {
  readonly codes: Int32Array;
  readonly reading: Int32Array | null;
  readonly scale: number;
  readonly hardBreak: boolean;
  readonly pageBreak: boolean;
  readonly autoRuby: boolean;
  readonly width: number;
}

interface PendingRuby {
  readonly reading: Int32Array;
  readonly readingUnits: number;
  readonly baseStartX: number;
  readonly baseEndX: number;
  readonly top: number;
  readonly firstIndex: number;
  readonly autoRuby: boolean;
}

function advanceFor(code: number, full: number): number {
  return code < 0x100 ? full / 2 : full;
}

function isWordChar(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

function parseCssRgba(css: string): [number, number, number, number] {
  const hex = css.trim();
  if (hex.startsWith('#')) {
    const h = hex.slice(1);
    if (h.length === 6) {
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
        255,
      ];
    }
    if (h.length === 8) {
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
        parseInt(h.slice(6, 8), 16),
      ];
    }
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(hex);
  if (m) {
    return [
      Math.round(Number(m[1])),
      Math.round(Number(m[2])),
      Math.round(Number(m[3])),
      m[4] !== undefined ? Math.round(Number(m[4]) * 255) : 255,
    ];
  }
  return [255, 255, 255, 255];
}

function defaultFallbackChar(code: number): string {
  if (code >= 0x20 && code <= 0x7e) return String.fromCharCode(code);
  return '□';
}

/**
 * Bitmap-font text layout and renderer matching `GlyphAtlasText.kt`.
 * Draws `袋影80.tga` outline pass first for all visible glyphs, then `本体80.tga` body pass.
 */
export class GlyphAtlasText {
  lineSpacing: number;
  letterSpacing: number;
  rubyScale: number;
  smallScale: number;
  pageBreakIsNewLine: boolean;
  outlineColor: string | null;

  private readonly loadAtlasFile: ((dir: 'fnt' | 'fon', name: string) => Promise<Uint8Array | null>) | null;
  private readonly decodeAlpha8: (
    bytes: Uint8Array,
  ) => Promise<{ width: number; height: number; alpha: Uint8Array }>;
  private readonly mapCnCell: (rawCell: number) => number;
  private readonly decodeFallbackChar: (code: number, lang: TextLang) => string;

  private readonly atlases: Record<TextLang, GlyphAtlasData | null> = { JP: null, CN: null };
  private readonly tried: Record<TextLang, boolean> = { JP: false, CN: false };
  private readonly loading: Partial<Record<TextLang, Promise<GlyphAtlasData | null>>> = {};
  /** Bounded 2D raster cache of individual tinted glyph cells (<= 4 MB). */
  private readonly cellCanvasCache = new ByteLruCache<string, HTMLCanvasElement>(
    4 * 1024 * 1024,
    (_key, canvas) => {
      canvas.width = 0;
      canvas.height = 0;
    },
  );

  constructor(options: GlyphAtlasTextOptions = {}) {
    this.loadAtlasFile = options.loadAtlasFile ?? null;
    this.decodeAlpha8 =
      options.decodeIndexedAlpha8 ??
      (async (bytes) => {
        const indexed = decodeTgaIndexed(bytes);
        return { width: indexed.width, height: indexed.height, alpha: indexedToAlpha8(indexed) };
      });
    this.mapCnCell = options.mapCnCell ?? ((c) => c);
    this.decodeFallbackChar = options.decodeFallbackChar ?? ((c) => defaultFallbackChar(c));
    this.lineSpacing = options.lineSpacing ?? 1.5;
    this.letterSpacing = options.letterSpacing ?? 0;
    this.rubyScale = options.rubyScale ?? 0.45;
    this.smallScale = options.smallScale ?? 0.8;
    this.pageBreakIsNewLine = options.pageBreakIsNewLine ?? false;
    this.outlineColor = options.outlineColor !== undefined ? options.outlineColor : 'rgba(0,0,0,0.88)';
  }

  setAtlas(lang: TextLang, atlas: GlyphAtlasData | null): void {
    this.atlases[lang] = atlas;
    this.tried[lang] = true;
    this.cellCanvasCache.clear();
  }

  getAtlas(lang: TextLang): GlyphAtlasData | null {
    return this.atlases[lang];
  }

  isAtlasAvailable(lang: TextLang): boolean {
    return this.atlases[lang] !== null;
  }

  async preload(...langs: TextLang[]): Promise<void> {
    await Promise.all(langs.map((l) => this.ensureAtlas(l)));
  }

  async ensureAtlas(lang: TextLang): Promise<GlyphAtlasData | null> {
    if (this.tried[lang]) return this.atlases[lang];
    const inflight = this.loading[lang];
    if (inflight) return inflight;
    if (!this.loadAtlasFile) {
      this.tried[lang] = true;
      return null;
    }
    const dir: 'fnt' | 'fon' = lang === 'CN' ? 'fon' : 'fnt';
    const promise = (async (): Promise<GlyphAtlasData | null> => {
      try {
        const bodyBytes = await this.loadAtlasFile!(dir, BODY_ATLAS);
        if (!bodyBytes) return null;
        const body = await this.decodeAlpha8(bodyBytes);
        const outlineBytes = await this.loadAtlasFile!(dir, OUTLINE_ATLAS);
        const outline = outlineBytes ? await this.decodeAlpha8(outlineBytes) : null;
        const cellSize = Math.floor(body.width / CELLS_PER_ROW);
        if (cellSize <= 0) return null;
        return {
          width: body.width,
          height: body.height,
          cellSize,
          bodyAlpha: body.alpha,
          outlineAlpha: outline?.alpha ?? null,
        };
      } catch {
        return null;
      } finally {
        this.tried[lang] = true;
        delete this.loading[lang];
      }
    })();
    this.loading[lang] = promise;
    const loaded = await promise;
    this.atlases[lang] = loaded;
    return loaded;
  }

  glyphCount(rich: RichText): number {
    let n = 0;
    for (const item of rich.items) {
      if (item.kind === 'run') n += item.codes.length;
      else if (item.kind === 'ruby') n += item.base.length;
    }
    return n;
  }

  layout(
    rich: RichText,
    _lang: TextLang,
    maxWidth: number,
    sizePx: number,
    maxChars = 0,
    reflow: ReflowMode = 'KEEP_ALL',
  ): TextLayout {
    const full = sizePx * (1 + this.letterSpacing);
    const pitch = sizePx * this.lineSpacing;
    const band = Math.max(0, pitch - sizePx);
    const rubySize = sizePx * this.rubyScale;

    const makeChunk = (
      codes: Int32Array,
      reading: Int32Array | null,
      scale = 1,
      hardBreak = false,
      pageBreak = false,
      autoRuby = false,
    ): LayoutChunk => {
      let width = 0;
      for (let i = 0; i < codes.length; i++) width += advanceFor(codes[i]!, full) * scale;
      return { codes, reading, scale, hardBreak, pageBreak, autoRuby, width };
    };

    const units: LayoutChunk[] = [];
    for (const item of rich.items) {
      if (item.kind === 'run') {
        const c = item.codes;
        const sc = item.size !== 0 ? this.smallScale : 1;
        let i = 0;
        while (i < c.length) {
          if (isWordChar(c[i]!)) {
            let j = i;
            while (j < c.length && isWordChar(c[j]!)) j++;
            units.push(makeChunk(c.slice(i, j), null, sc));
            i = j;
          } else {
            units.push(makeChunk(new Int32Array([c[i]!]), null, sc));
            i++;
          }
        }
      } else if (item.kind === 'ruby') {
        units.push(
          makeChunk(item.base, item.reading, item.size !== 0 ? this.smallScale : 1, false, false, item.auto),
        );
      } else if (item.kind === 'newline') {
        units.push(makeChunk(new Int32Array(0), null, 1, true, false));
      } else if (item.kind === 'pageBreak') {
        units.push(makeChunk(new Int32Array(0), null, 1, this.pageBreakIsNewLine, true));
      }
    }

    const charsOf = (u: LayoutChunk): number => {
      let acc = 0;
      for (let i = 0; i < u.codes.length; i++) acc += u.codes[i]! < 0x100 ? 0.5 : 1;
      return acc;
    };

    const keptBreak = new Uint8Array(units.length);
    let prevCode = -1;
    for (let ui = 0; ui < units.length; ui++) {
      const u = units[ui]!;
      if (u.hardBreak) {
        if (u.pageBreak || reflow === 'KEEP_ALL') {
          keptBreak[ui] = 1;
        } else if (reflow === 'JOIN_ALL') {
          keptBreak[ui] = 0;
        } else {
          let next: LayoutChunk | undefined;
          for (let k = ui + 1; k < units.length; k++) {
            const cand = units[k]!;
            if (cand.codes.length > 0 || cand.hardBreak) {
              next = cand;
              break;
            }
          }
          if (SENTENCE_END_CODES.has(prevCode) || (next && next.codes.length > 0 && OPENER_CODES.has(next.codes[0]!))) {
            keptBreak[ui] = 1;
          }
        }
      } else if (u.codes.length > 0) {
        prevCode = u.codes[u.codes.length - 1]!;
      }
    }

    const segCap = new Float32Array(units.length);
    segCap.fill(maxChars);
    if (maxChars > 0) {
      let start = 0;
      while (start < units.length) {
        let end = start;
        let n = 0;
        let lastChars = 0;
        let lastHangs = false;
        while (end < units.length && !(units[end]!.hardBreak && keptBreak[end] === 1)) {
          const u = units[end]!;
          if (u.codes.length > 0) {
            lastChars = charsOf(u);
            lastHangs = u.codes.length === 1 && HANGING_CODES.has(u.codes[0]!);
          }
          n += charsOf(u);
          end++;
        }
        if (lastHangs) n -= lastChars;
        if (n > maxChars) {
          const cap = balancedCap(n, maxChars);
          for (let k = start; k < end; k++) segCap[k] = cap;
        }
        start = end + 1;
      }
    }

    const nextContentUnit = (from: number): number => {
      for (let k = from; k < units.length; k++) {
        const cand = units[k]!;
        if (cand.hardBreak) {
          if (keptBreak[k] === 1) return -1;
        } else if (cand.codes.length > 0) {
          return k;
        }
      }
      return -1;
    };

    const needsKinsokuBackoff = (
      ui: number,
      afterPenX: number,
      afterChars: number,
      cap: number,
      afterHung: boolean,
    ): boolean => {
      const n1 = nextContentUnit(ui + 1);
      if (n1 < 0) return false;
      const u1 = units[n1]!;
      const u1Chars = charsOf(u1);
      const u1Over = afterPenX + u1.width > maxWidth || (cap > 0 && afterChars + u1Chars > cap + 0.01);
      if (!u1Over) return false;
      const u1Hang = u1.codes.length === 1 && HANGING_CODES.has(u1.codes[0]!) && !afterHung;
      if (!u1Hang) return NO_LINE_START_CODES.has(u1.codes[0]!);
      const n2 = nextContentUnit(n1 + 1);
      return n2 >= 0 && NO_LINE_START_CODES.has(units[n2]!.codes[0]!);
    };

    const glyphs: PlacedGlyph[] = [];
    const rubies: PlacedRuby[] = [];
    const rubyGroups: RubyGroup[] = [];
    const pageBreaks: number[] = [];
    const lineRubies: PendingRuby[] = [];

    const flushLineRubies = () => {
      const n = lineRubies.length;
      if (n === 0) return;
      const gapRatio = 0.08;
      let rSize = rubySize;
      let gap = rSize * gapRatio;
      let totalUnits = 0;
      for (const p of lineRubies) totalUnits += p.readingUnits;
      if (maxWidth > 0 && totalUnits > 0) {
        const totalAtDefault = totalUnits * rSize + gap * (n - 1);
        if (totalAtDefault > maxWidth) {
          const denom = totalUnits + gapRatio * (n - 1);
          rSize = Math.min(rubySize, (maxWidth / denom) * 0.9999);
          gap = rSize * gapRatio;
        }
      }
      const widths = new Float32Array(n);
      const xs = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = lineRubies[i]!;
        const w = p.readingUnits * rSize;
        widths[i] = w;
        let cx = p.baseStartX + (p.baseEndX - p.baseStartX - w) / 2;
        if (maxWidth > 0 && cx + w > maxWidth) cx = maxWidth - w;
        xs[i] = Math.max(0, cx);
      }
      for (let i = 1; i < n; i++) {
        const minX = xs[i - 1]! + widths[i - 1]! + gap;
        if (xs[i]! < minX) xs[i] = minX;
      }
      if (maxWidth > 0 && xs[n - 1]! + widths[n - 1]! > maxWidth) {
        xs[n - 1] = Math.max(0, maxWidth - widths[n - 1]!);
        for (let i = n - 2; i >= 0; i--) {
          const maxX = xs[i + 1]! - gap - widths[i]!;
          if (xs[i]! > maxX) xs[i] = Math.max(0, maxX);
        }
      }
      for (let i = 0; i < n; i++) {
        const p = lineRubies[i]!;
        let rx = xs[i]!;
        const rTop = p.top - rSize - band * 0.05;
        for (let k = 0; k < p.reading.length; k++) {
          const c = p.reading[k]!;
          rubies.push({
            code: c,
            x: rx,
            top: rTop,
            baseIndex: p.firstIndex,
            size: rSize,
            auto: p.autoRuby,
            groupId: p.firstIndex,
          });
          rx += c < 0x100 ? rSize / 2 : rSize;
        }
      }
      lineRubies.length = 0;
    };

    let line = 0;
    let penX = 0;
    let index = 0;
    let lineChars = 0;
    let hungOnLine = false;
    let backoffCarry = 0;

    for (let ui = 0; ui < units.length; ui++) {
      const u = units[ui]!;
      if (u.pageBreak) pageBreaks.push(index);
      if (u.hardBreak) {
        if (keptBreak[ui] !== 1) continue;
        flushLineRubies();
        line++;
        penX = 0;
        lineChars = 0;
        hungOnLine = false;
        backoffCarry = 0;
        continue;
      }
      if (u.codes.length === 0) continue;
      const uChars = charsOf(u);
      const overWidth = penX + u.width > maxWidth;
      const rawCap = segCap[ui]!;
      const cap = rawCap > 0 ? Math.min(maxChars, rawCap + backoffCarry) : 0;
      const overChars = cap > 0 && lineChars + uChars > cap + 0.01;
      const hang = u.codes.length === 1 && HANGING_CODES.has(u.codes[0]!) && !hungOnLine;
      if (penX > 0 && (overWidth || overChars)) {
        if (hang) {
          hungOnLine = true;
        } else {
          flushLineRubies();
          line++;
          penX = 0;
          lineChars = 0;
          hungOnLine = false;
          backoffCarry = 0;
        }
      } else if (
        penX > 0 &&
        u.codes.length > 0 &&
        !NO_LINE_START_CODES.has(u.codes[0]!) &&
        needsKinsokuBackoff(ui, penX + u.width, lineChars + uChars, cap, hungOnLine)
      ) {
        flushLineRubies();
        line++;
        penX = 0;
        lineChars = 0;
        hungOnLine = false;
        backoffCarry = uChars;
      }
      lineChars += uChars;
      const top = line * pitch + band;
      const startX = penX;
      const firstIndex = index;
      const gs = sizePx * u.scale;
      const gTop = top + (sizePx - gs);
      for (let k = 0; k < u.codes.length; k++) {
        const c = u.codes[k]!;
        const a = advanceFor(c, full) * u.scale;
        glyphs.push({ code: c, x: penX, top: gTop, size: gs, advance: a, index: index++ });
        penX += a;
      }
      if (u.reading && u.reading.length > 0) {
        rubyGroups.push({ groupId: firstIndex, startGlyph: firstIndex, endGlyph: index, auto: u.autoRuby });
        let readingUnits = 0;
        for (let k = 0; k < u.reading.length; k++) readingUnits += u.reading[k]! < 0x100 ? 0.5 : 1;
        lineRubies.push({
          reading: u.reading,
          readingUnits,
          baseStartX: startX,
          baseEndX: penX,
          top,
          firstIndex,
          autoRuby: u.autoRuby,
        });
      }
    }
    flushLineRubies();

    const lineCount = glyphs.length === 0 && line === 0 ? 0 : line + 1;
    const last = glyphs[glyphs.length - 1];
    return new TextLayout(
      glyphs,
      rubies,
      sizePx,
      lineCount * pitch,
      lineCount,
      index,
      penX,
      last ? last.top : line * pitch + band,
      pageBreaks,
      rubyGroups,
    );
  }

  /** Builds pure draw quads (outline pass first, then body pass) usable by WebGL2 or Canvas2D. */
  buildDrawPlan(
    layout: TextLayout,
    lang: TextLang,
    x: number,
    y: number,
    options: GlyphDrawOptions,
  ): GlyphDrawPlan {
    const atlas = this.atlases[lang];
    const outlineColor = options.outlineColor !== undefined ? options.outlineColor : this.outlineColor;
    const visibleGlyphs = options.visibleGlyphs ?? Number.MAX_SAFE_INTEGER;
    const hideAutoRuby = options.hideAutoRuby ?? false;
    const revealed = options.revealedRubyGroups;
    const defaultRubySize = layout.sizePx * this.rubyScale;

    const outlineQuads: GlyphQuad[] = [];
    const bodyQuads: GlyphQuad[] = [];
    const fallbackDraws: FallbackGlyphDraw[] = [];

    const emit = (code: number, gx: number, gy: number, size: number, outline: boolean, color: string) => {
      if (code === 0x20 || code === 0x8140) return;
      const raw = fontCellOf(code);
      if (raw < 0) return;
      const cell = lang === 'CN' ? this.mapCnCell(raw) : raw;
      if (atlas) {
        if (outline && !atlas.outlineAlpha) return;
        const cs = atlas.cellSize;
        const sx = fontCellX(cell, cs);
        const sy = fontCellY(cell, cs);
        if (sx + cs > atlas.width || sy + cs > atlas.height) return;
        const k = size / (cs * CELL_EM);
        const quad: GlyphQuad = {
          cell,
          sx,
          sy,
          sw: cs,
          sh: cs,
          dx: gx - cs * CELL_ORIGIN * k,
          dy: gy - cs * CELL_ORIGIN * k,
          dw: cs * k,
          dh: cs * k,
          color,
        };
        if (outline) outlineQuads.push(quad);
        else bodyQuads.push(quad);
      } else {
        fallbackDraws.push({
          code,
          text: this.decodeFallbackChar(code, lang),
          x: gx,
          y: gy + size * 0.86,
          size: size * 0.92,
          color,
          outline,
        });
      }
    };

    const passes: Array<{ outline: boolean; color: string }> = [];
    if (outlineColor) passes.push({ outline: true, color: outlineColor });
    passes.push({ outline: false, color: options.color });

    for (const pass of passes) {
      for (const g of layout.glyphs) {
        if (g.index >= visibleGlyphs) break;
        emit(g.code, x + g.x, y + g.top, g.size, pass.outline, pass.color);
      }
      for (const r of layout.rubies) {
        if (r.baseIndex >= visibleGlyphs) continue;
        if (r.auto && hideAutoRuby && (!revealed || !revealed.has(r.groupId))) continue;
        const rSize = r.size > 0 ? r.size : defaultRubySize;
        emit(r.code, x + r.x, y + r.top, rSize, pass.outline, pass.color);
      }
    }

    return { outlineQuads, bodyQuads, fallbackDraws };
  }

  /** Renders a precomputed `TextLayout` onto a 2D canvas (outline pass first, then body pass). */
  drawLayout2d(
    ctx: CanvasRenderingContext2D,
    layout: TextLayout,
    lang: TextLang,
    x: number,
    y: number,
    options: GlyphDrawOptions,
  ): void {
    const plan = this.buildDrawPlan(layout, lang, x, y, options);
    const atlas = this.atlases[lang];
    if (atlas) {
      ctx.imageSmoothingEnabled = true;
      for (const q of plan.outlineQuads) {
        const tile = this.getTintedCellCanvas(lang, atlas, q, true);
        if (tile) ctx.drawImage(tile, q.dx, q.dy, q.dw, q.dh);
      }
      for (const q of plan.bodyQuads) {
        const tile = this.getTintedCellCanvas(lang, atlas, q, false);
        if (tile) ctx.drawImage(tile, q.dx, q.dy, q.dw, q.dh);
      }
      return;
    }
    ctx.save();
    ctx.textBaseline = 'alphabetic';
    for (const f of plan.fallbackDraws) {
      ctx.font = `bold ${f.size}px sans-serif`;
      if (f.outline) {
        ctx.strokeStyle = f.color;
        ctx.lineWidth = f.size * 0.12;
        ctx.lineJoin = 'round';
        ctx.strokeText(f.text, f.x, f.y);
      } else {
        ctx.fillStyle = f.color;
        ctx.fillText(f.text, f.x, f.y);
      }
    }
    ctx.restore();
  }

  dispose(): void {
    this.cellCanvasCache.clear();
    this.atlases.JP = null;
    this.atlases.CN = null;
    this.tried.JP = false;
    this.tried.CN = false;
  }

  private getTintedCellCanvas(
    lang: TextLang,
    atlas: GlyphAtlasData,
    quad: GlyphQuad,
    outline: boolean,
  ): HTMLCanvasElement | null {
    const srcAlpha = outline ? atlas.outlineAlpha : atlas.bodyAlpha;
    if (!srcAlpha || typeof document === 'undefined') return null;
    const key = `${lang}:${outline ? 'o' : 'b'}:${quad.cell}:${quad.color}`;
    const cached = this.cellCanvasCache.get(key);
    if (cached) return cached;

    const canvas = document.createElement('canvas');
    canvas.width = quad.sw;
    canvas.height = quad.sh;
    const c2d = canvas.getContext('2d');
    if (!c2d) return null;
    const [r, g, b, aTint] = parseCssRgba(quad.color);
    const imgData = c2d.createImageData(quad.sw, quad.sh);
    const dst = imgData.data;
    for (let row = 0; row < quad.sh; row++) {
      const sOff = (quad.sy + row) * atlas.width + quad.sx;
      const dOff = row * quad.sw * 4;
      for (let col = 0; col < quad.sw; col++) {
        const cov = srcAlpha[sOff + col]!;
        const a = Math.trunc((cov * aTint + 127) / 255);
        const o = dOff + col * 4;
        dst[o] = r;
        dst[o + 1] = g;
        dst[o + 2] = b;
        dst[o + 3] = a;
      }
    }
    c2d.putImageData(imgData, 0, 0);
    this.cellCanvasCache.set(key, canvas, quad.sw * quad.sh * 4);
    return canvas;
  }
}

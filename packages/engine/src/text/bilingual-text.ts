import type { RichText, TextItem, TextLang } from './types.js';
import { Cp932 } from './cp932.js';
import { Wa2FontMap } from './wa2-font-map.js';
import { engineData, onEngineDataInstalled } from '../data/engine-data.js';

/** Builds an immutable [RichText] over [items] (port of the Kotlin `RichText` data class). */
export function richText(items: readonly TextItem[]): RichText {
  return {
    items,
    isEmpty: items.length === 0,
    baseCodes(): Int32Array {
      const out: number[] = [];
      for (const it of items) {
        if (it.kind === 'run') for (const c of it.codes) out.push(c);
        else if (it.kind === 'ruby') for (const c of it.base) out.push(c);
      }
      return Int32Array.from(out);
    },
  };
}

/** Shared empty text (`RichText.EMPTY`). */
export const RICH_EMPTY: RichText = richText([]);

export const TextItems = {
  run(codes: Int32Array | readonly number[], size = 0, style = ' '): TextItem {
    return { kind: 'run', codes: codes instanceof Int32Array ? codes : Int32Array.from(codes), size, style };
  },
  ruby(base: Int32Array | readonly number[], reading: Int32Array | readonly number[], size = 0, auto = false): TextItem {
    return {
      kind: 'ruby',
      base: base instanceof Int32Array ? base : Int32Array.from(base),
      reading: reading instanceof Int32Array ? reading : Int32Array.from(reading),
      size,
      auto,
    };
  },
  NEW_LINE: { kind: 'newline' } as TextItem,
  PAGE_BREAK: { kind: 'pageBreak' } as TextItem,
  wait(value: number, lower: boolean): TextItem {
    return { kind: 'wait', value, lower };
  },
};

function i32Equals(a: Int32Array, b: Int32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Structural equality of two text items (Kotlin data-class `equals`). */
export function textItemEquals(a: TextItem, b: TextItem): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'run': {
      const o = b as typeof a;
      return i32Equals(a.codes, o.codes) && a.size === o.size && a.style === o.style;
    }
    case 'ruby': {
      const o = b as typeof a;
      return i32Equals(a.base, o.base) && i32Equals(a.reading, o.reading) && a.size === o.size && a.auto === o.auto;
    }
    case 'wait': {
      const o = b as typeof a;
      return a.value === o.value && a.lower === o.lower;
    }
    default:
      return true;
  }
}

export function richTextEquals(a: RichText | null | undefined, b: RichText | null | undefined): boolean {
  if (a == null || b == null) return a == b;
  if (a.items.length !== b.items.length) return false;
  for (let i = 0; i < a.items.length; i++) if (!textItemEquals(a.items[i]!, b.items[i]!)) return false;
  return true;
}

/**
 * Shift-JIS-aware parser for WA2 `.txt` tokens (port of `ScenarioTextParser`). Accepts trail byte
 * 0x7F; ASCII markup is only recognised on lead positions, so trail bytes 0x5C (`\`) and 0x7C (`|`)
 * inside double-byte characters are safe.
 */
export const ScenarioTextParser = {
  parse(bytes: Uint8Array): RichText {
    const p = new Parser(bytes);
    return richText(p.parseUntil(false, 0, ' '));
  },
};

class Parser {
  i = 0;
  constructor(private readonly b: Uint8Array) {}

  private u(k: number): number {
    return this.b[k]!;
  }

  readCode(): number {
    const c = this.u(this.i);
    if (Wa2FontMap.isLeadByte(c) && this.i + 1 < this.b.length) {
      const t = this.u(this.i + 1);
      this.i += 2;
      return (c << 8) | t;
    }
    this.i += 1;
    return c;
  }

  readNumber(): number {
    let v = 0;
    let any = false;
    let neg = false;
    const b = this.b;
    if (this.i < b.length && this.u(this.i) === 0x2d) {
      neg = true;
      this.i++;
    }
    while (this.i < b.length && this.u(this.i) >= 0x30 && this.u(this.i) <= 0x39) {
      v = (Math.imul(v, 10) + (this.u(this.i) - 0x30)) | 0;
      this.i++;
      any = true;
    }
    return !any ? 0 : neg ? -v | 0 : v;
  }

  parseUntil(closer: boolean, size: number, style: string): TextItem[] {
    const out: TextItem[] = [];
    let run: number[] = [];
    const b = this.b;
    const flush = () => {
      if (run.length > 0) {
        out.push(TextItems.run(run, size, style));
        run = [];
      }
    };
    while (this.i < b.length) {
      const c = this.u(this.i);
      if (closer && c === 0x3e) {
        this.i++;
        flush();
        return out;
      } else if (c === 0x5c) {
        // Literal escapes; CK-GAL occasionally doubles the backslash.
        let j = this.i;
        while (j < b.length && this.u(j) === 0x5c) j++;
        const n = j < b.length ? this.u(j) : 0;
        if (n === 0x6e) {
          flush();
          out.push(TextItems.NEW_LINE);
          this.i = j + 1;
        } else if (n === 0x6b) {
          flush();
          out.push(TextItems.PAGE_BREAK);
          this.i = j + 1;
        } else {
          run.push(c);
          this.i++;
        }
      } else if (c === 0x3c && this.i + 1 < b.length) {
        const tag = this.u(this.i + 1);
        if (tag === 0x52) {
          // 'R'
          flush();
          this.i += 2;
          const base: number[] = [];
          while (this.i < b.length && this.u(this.i) !== 0x7c && this.u(this.i) !== 0x3e) base.push(this.readCode());
          const reading: number[] = [];
          if (this.i < b.length && this.u(this.i) === 0x7c) {
            this.i++;
            while (this.i < b.length && this.u(this.i) !== 0x3e) reading.push(this.readCode());
          }
          if (this.i < b.length) this.i++; // '>'
          out.push(TextItems.ruby(base, reading, size));
        } else if (tag === 0x57 || tag === 0x77) {
          // 'W' / 'w'
          flush();
          this.i += 2;
          const v = this.readNumber();
          if (this.i < b.length && this.u(this.i) === 0x3e) this.i++;
          out.push(TextItems.wait(v, tag === 0x77));
        } else if (tag === 0x46 || tag === 0x53) {
          // 'F' / 'S': font size block / style block (may nest <W..>/<R..>).
          flush();
          this.i += 2;
          const v = this.readNumber();
          const nested = this.parseUntil(true, tag === 0x46 ? v : size, tag === 0x53 ? 'S' : style);
          for (const it of nested) out.push(it);
        } else {
          run.push(this.readCode());
        }
      } else {
        run.push(this.readCode());
      }
    }
    flush();
    return out;
  }
}

/**
 * Recovered CN atlas cell → Unicode table (`data/cn_cells.tsv`) plus the render remap
 * (`data/cn_render_remap.tsv`) that fixes CK-GAL's off-by-one atlas bug for cells 4320..4350.
 */
export class CnCellTable {
  constructor(
    private readonly map: ReadonlyMap<number, string>,
    private readonly remap: ReadonlyMap<number, number> = new Map(),
  ) {}

  get size(): number {
    return this.map.size;
  }

  unicodeOf(cell: number): string | null {
    return this.map.get(cell) ?? null;
  }

  mapView(): ReadonlyMap<number, string> {
    return this.map;
  }

  /** Atlas cell to draw for CN text cell [cell] (identity except the CK-GAL bug range). */
  atlasCell(cell: number): number {
    return this.remap.get(cell) ?? cell;
  }

  private static sharedInstance: CnCellTable | null = null;

  /** Process-wide instance built from the installed engine data (empty when not installed). */
  static get shared(): CnCellTable {
    if (!CnCellTable.sharedInstance) CnCellTable.sharedInstance = CnCellTable.load();
    return CnCellTable.sharedInstance;
  }

  static resetShared(): void {
    CnCellTable.sharedInstance = null;
  }

  static parse(text: string): CnCellTable {
    const m = new Map<number, string>();
    for (const line of splitLines(text)) {
      if (/^\s*$/.test(line) || line.startsWith('#')) continue;
      const f = line.split('\t');
      if (f.length < 2) continue;
      const cell = parseDecInt(f[0]!.trim());
      if (cell === null) continue;
      let hex = f[1]!.trim();
      if (hex.startsWith('U+')) hex = hex.slice(2);
      if (hex.startsWith('u+')) hex = hex.slice(2);
      if (!/^[+-]?[0-9a-fA-F]+$/.test(hex)) continue;
      const cp = parseInt(hex, 16);
      if (cp < 0 || cp > 0x10ffff) continue;
      m.set(cell, String.fromCodePoint(cp));
    }
    return new CnCellTable(m);
  }

  static load(): CnCellTable {
    const data = engineData();
    const text = data.cnCellsTsv;
    if (text == null) return new CnCellTable(new Map());
    const remap = new Map<number, number>();
    if (data.cnRenderRemapTsv != null) {
      for (const line of splitLines(data.cnRenderRemapTsv)) {
        if (/^\s*$/.test(line) || line.startsWith('#')) continue;
        const f = line.split('\t');
        const a = f[0] !== undefined ? parseDecInt(f[0].trim()) : null;
        const b = f[1] !== undefined ? parseDecInt(f[1].trim()) : null;
        if (a !== null && b !== null) remap.set(a, b);
      }
    }
    return new CnCellTable(CnCellTable.parse(text).mapView(), remap);
  }
}

onEngineDataInstalled(() => CnCellTable.resetShared());

/** Kotlin `lineSequence()` (splits on CRLF, LF and CR). */
export function splitLines(text: string): string[] {
  return text.split(/\r\n|\n|\r/);
}

function parseDecInt(s: string): number | null {
  if (!/^[+-]?\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= -2147483648 && n <= 2147483647 ? n : null;
}

/** CP932 vs JIS differences pinned explicitly (some runtimes map Shift_JIS to plain JIS). */
const FIXUPS: ReadonlyMap<number, string> = new Map([
  [0x8160, '\uFF5E'],
  [0x8161, '\u2225'],
  [0x817c, '\uFF0D'],
  [0x8191, '\uFFE0'],
  [0x8192, '\uFFE1'],
  [0x81ca, '\uFFE2'],
]);

/** JP display string of one engine glyph code (CP932 with WA2 fallbacks). */
export function codeToCp932(code: number): string {
  const fx = FIXUPS.get(code);
  if (fx !== undefined) return fx;
  if (code < 0x20) return '';
  if (code < 0x100) {
    if (code >= 0x20 && code <= 0x7e) return String.fromCharCode(code);
    return Cp932.decode(Uint8Array.of(code & 0xff));
  }
  const trail = code & 0xff;
  if (trail === 0x7f) return '\u30FB'; // CP932 cannot decode trail 0x7F: engine shows '・' in JP.
  const s = Cp932.decode(Uint8Array.of((code >> 8) & 0xff, trail));
  return s === '\uFFFD' || s.length === 0 ? '\u3013' : s;
}

/**
 * Converts parsed tokens to Unicode for either language (port of `BilingualTextDecoder`).
 * JP: CP932 per code. CN: codes are pseudo-SJIS cell indices into `fon.pak`; Unicode comes from
 * the recovered cell table ([CnCellTable]).
 */
export class BilingualTextDecoder {
  private readonly jpCache = new Map<number, string>();

  constructor(private readonly cnTableRef: CnCellTable | null = null) {}

  get cnTable(): CnCellTable {
    return this.cnTableRef ?? CnCellTable.shared;
  }

  jpChar(code: number): string {
    let s = this.jpCache.get(code);
    if (s === undefined) {
      s = codeToCp932(code);
      this.jpCache.set(code, s);
    }
    return s;
  }

  cnChar(code: number): string {
    const cell = Wa2FontMap.cellOf(code);
    if (cell >= 0) {
      const u = this.cnTable.unicodeOf(cell);
      if (u !== null) return u;
    }
    return this.jpChar(code);
  }

  char(code: number, lang: TextLang): string {
    return lang === 'JP' ? this.jpChar(code) : this.cnChar(code);
  }

  /** Flattens [text]: ruby → `base` or `base(reading)`; `\n` and page breaks → '\n'. */
  toPlain(text: RichText, lang: TextLang, withRuby = false): string {
    let sb = '';
    for (const item of text.items) {
      switch (item.kind) {
        case 'run':
          for (const c of item.codes) sb += this.char(c, lang);
          break;
        case 'ruby':
          for (const c of item.base) sb += this.char(c, lang);
          if (withRuby && item.reading.length > 0) {
            sb += '(';
            for (const c of item.reading) sb += this.char(c, lang);
            sb += ')';
          }
          break;
        case 'newline':
        case 'pageBreak':
          sb += '\n';
          break;
        case 'wait':
          break;
      }
    }
    return sb;
  }

  decode(bytes: Uint8Array, lang: TextLang, withRuby = false): string {
    return this.toPlain(ScenarioTextParser.parse(bytes), lang, withRuby);
  }
}

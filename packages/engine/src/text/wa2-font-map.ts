/**
 * `WA2.exe` code → glyph-atlas cell index (port of `Wa2FontMap.kt`; routine `0x401050`, range
 * table B at `.rdata 0x4a14b8`: 59 `{lo, hi}` ranges, 7655 cells).
 *
 * Both the JP (`fnt.pak`) and CN (`fon.pak`) atlases share this layout. Atlas position:
 * `col = cell % 80`, `row = cell / 80`.
 *
 * Code construction: double-byte pair → `lead << 8 | trail` (trail 0x7F is valid); single byte
 * `b` → `b` for `b < 0x80`, else `0xFF00 | b` (half-width kana). Unmapped codes return -1.
 */
const RANGES: readonly number[] = [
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
];

const RANGE_START: Int32Array = (() => {
  const starts = new Int32Array(RANGES.length / 2);
  let acc = 0;
  for (let k = 0; k < starts.length; k++) {
    starts[k] = acc;
    acc += RANGES[2 * k + 1]! - RANGES[2 * k]! + 1;
  }
  return starts;
})();

const CELLS = 7680;

const CELL_TO_CODE: Int32Array = (() => {
  const arr = new Int32Array(CELLS).fill(-1);
  for (let k = 0; k < RANGE_START.length; k++) {
    const lo = RANGES[2 * k]!;
    const hi = RANGES[2 * k + 1]!;
    for (let c = lo; c <= hi; c++) arr[RANGE_START[k]! + (c - lo)] = c;
  }
  return arr;
})();

export const Wa2FontMap = {
  CELLS,
  CELLS_PER_ROW: 80,
  KANJI_START: 748,
  NO_GLYPH_CELL: 7655,

  /** Total number of mapped cells (7655). */
  mappedCells: RANGE_START[RANGE_START.length - 1]! + (RANGES[RANGES.length - 1]! - RANGES[RANGES.length - 2]! + 1),

  isLeadByte(b: number): boolean {
    return (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc);
  },

  /** Normalises a parsed code (single byte 0x80..0xFF → `0xFF00 | b`). */
  code16(code: number): number {
    return code >= 0x80 && code <= 0xff ? 0xff00 | code : code;
  },

  /** Cell index for an engine code, or -1 when it has no glyph. */
  cellOf(code: number): number {
    const c = Wa2FontMap.code16(code);
    for (let k = 0; k < RANGE_START.length; k++) {
      const lo = RANGES[2 * k]!;
      const hi = RANGES[2 * k + 1]!;
      if (c >= lo && c <= hi) return RANGE_START[k]! + (c - lo);
    }
    return -1;
  },

  /** Code occupying [cell] (half-width kana as 0xB1..0xDD), or -1. */
  codeOf(cell: number): number {
    if (cell < 0 || cell >= CELLS) return -1;
    const c = CELL_TO_CODE[cell]!;
    return c >= 0xff00 && c <= 0xffff ? c & 0xff : c;
  },

  cellX(cell: number, cellSize: number): number {
    return (cell % 80) * cellSize;
  },

  cellY(cell: number, cellSize: number): number {
    return Math.trunc(cell / 80) * cellSize;
  },
};

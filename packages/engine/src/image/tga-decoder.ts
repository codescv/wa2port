import { IndexedImage, Wa2Image } from './wa2-image.js';

export interface TgaHeader {
  readonly idLength: number;
  readonly colorMapType: number;
  readonly imageType: number;
  readonly cmFirst: number;
  readonly cmLength: number;
  readonly cmBpp: number;
  readonly width: number;
  readonly height: number;
  readonly bpp: number;
  readonly descriptor: number;
}

export const TgaHeaders = {
  topDown: (h: TgaHeader) => (h.descriptor & 0x20) !== 0,
  rightToLeft: (h: TgaHeader) => (h.descriptor & 0x10) !== 0,
  isRle: (h: TgaHeader) => h.imageType >= 9,
  baseType: (h: TgaHeader) => (h.imageType >= 9 ? h.imageType - 8 : h.imageType),
};

/**
 * Decoder for the uncompressed / RLE TGA variants in WA2 archives (port of `TgaDecoder.kt`):
 * types 1/2/3 and RLE 9/10/11, bottom-up or top-down. WA2 quirk: most `char.pak` sprites declare
 * `bpp = 0`; the real depth is inferred from the payload length. Sprite alpha is straight;
 * [decode] premultiplies it.
 */
export const TgaDecoder = {
  header(data: Uint8Array): TgaHeader {
    if (data.length < 18) throw new Error(`TGA too short (${data.length} B)`);
    const u8 = (i: number) => data[i]!;
    const u16 = (i: number) => u8(i) | (u8(i + 1) << 8);
    return {
      idLength: u8(0),
      colorMapType: u8(1),
      imageType: u8(2),
      cmFirst: u16(3),
      cmLength: u16(5),
      cmBpp: u8(7),
      width: u16(12),
      height: u16(14),
      bpp: u8(16),
      descriptor: u8(17),
    };
  },

  /** Decodes to `ARGB` pixels (premultiplied when [premultiply]). */
  decode(data: Uint8Array, premultiply = true): Wa2Image {
    const h = TgaDecoder.header(data);
    const w = h.width;
    const ht = h.height;
    if (!(w > 0 && ht > 0)) throw new Error(`TGA bad size ${w}x${ht}`);
    let pos = 18 + h.idLength;
    let palette: Int32Array | null = null;
    if (h.colorMapType === 1) {
      const entryBytes = Math.trunc((h.cmBpp + 7) / 8);
      palette = new Int32Array(h.cmFirst + h.cmLength);
      for (let i = 0; i < h.cmLength; i++) palette[h.cmFirst + i] = readColor(data, pos + i * entryBytes, h.cmBpp);
      pos += h.cmLength * entryBytes;
    }
    const n = w * ht;
    let bpp = h.bpp;
    if (bpp === 0) {
      // char.pak quirk: infer bytes-per-pixel from the payload size.
      bpp = Math.trunc(((data.length - pos) * 8) / n);
      bpp = bpp >= 32 ? 32 : bpp >= 24 ? 24 : bpp >= 16 ? 16 : 8;
    }
    const bytesPP = Math.trunc((bpp + 7) / 8);
    let raw: Uint8Array;
    if (TgaHeaders.isRle(h)) raw = unRle(data, pos, n, bytesPP);
    else {
      const need = n * bytesPP;
      if (pos + need <= data.length) raw = data.slice(pos, pos + need);
      else {
        raw = new Uint8Array(need);
        if (data.length > pos) raw.set(data.subarray(pos));
      }
    }
    const out = new Int32Array(n);
    const base = TgaHeaders.baseType(h);
    for (let i = 0; i < n; i++) {
      let c: number;
      if (base === 1) {
        const idx = raw[i]!;
        c = palette && idx < palette.length ? palette[idx]! : 0xff000000 | 0;
      } else if (base === 3) {
        const g = raw[i]!;
        c = (0xff << 24) | (g << 16) | (g << 8) | g;
      } else c = readColor(raw, i * bytesPP, bpp);
      out[i] = c;
    }
    const hasAlpha = bpp === 32 || (base === 1 && h.cmBpp === 32);
    const pixels = orient(out, w, ht, TgaHeaders.topDown(h), TgaHeaders.rightToLeft(h));
    if (hasAlpha && premultiply) {
      for (let i = 0; i < pixels.length; i++) pixels[i] = Wa2Image.premultiply(pixels[i]!);
    }
    return new Wa2Image(w, ht, pixels, hasAlpha, premultiply || !hasAlpha);
  },

  /** Decodes an 8-bpp colour-mapped/grey TGA without expanding it (font atlases). */
  decodeIndexed(data: Uint8Array): IndexedImage {
    const h = TgaDecoder.header(data);
    const base = TgaHeaders.baseType(h);
    if (!(base === 1 || base === 3)) throw new Error(`not an 8-bpp indexed TGA (type ${h.imageType})`);
    let pos = 18 + h.idLength;
    const palette = Int32Array.from({ length: 256 }, (_, g) => (0xff << 24) | (g << 16) | (g << 8) | g);
    if (h.colorMapType === 1) {
      const entryBytes = Math.trunc((h.cmBpp + 7) / 8);
      for (let i = 0; i < h.cmLength; i++) {
        const idx = h.cmFirst + i;
        if (idx < 256) palette[idx] = readColor(data, pos + i * entryBytes, h.cmBpp);
      }
      pos += h.cmLength * entryBytes;
    }
    const n = h.width * h.height;
    let raw: Uint8Array;
    if (TgaHeaders.isRle(h)) raw = unRle(data, pos, n, 1);
    else {
      const slice = data.slice(pos, Math.min(data.length, pos + n));
      if (slice.length < n) {
        raw = new Uint8Array(n);
        raw.set(slice);
      } else raw = slice;
    }
    let rows = raw;
    if (!TgaHeaders.topDown(h)) {
      rows = new Uint8Array(n);
      for (let y = 0; y < h.height; y++) {
        rows.set(raw.subarray((h.height - 1 - y) * h.width, (h.height - y) * h.width), y * h.width);
      }
    }
    return new IndexedImage(h.width, h.height, rows, palette);
  },
};

function readColor(b: Uint8Array, i: number, bpp: number): number {
  if (i < 0 || i + Math.trunc((bpp + 7) / 8) > b.length) return 0;
  switch (bpp) {
    case 32:
      return ((b[i + 3]! << 24) | (b[i + 2]! << 16) | (b[i + 1]! << 8) | b[i]!) | 0;
    case 24:
      return ((0xff << 24) | (b[i + 2]! << 16) | (b[i + 1]! << 8) | b[i]!) | 0;
    case 15:
    case 16: {
      const v = b[i]! | (b[i + 1]! << 8);
      const r = (v >> 10) & 0x1f;
      const g = (v >> 5) & 0x1f;
      const bl = v & 0x1f;
      return ((0xff << 24) | (Math.trunc((r * 255) / 31) << 16) | (Math.trunc((g * 255) / 31) << 8) | Math.trunc((bl * 255) / 31)) | 0;
    }
    case 8: {
      const g = b[i]!;
      return ((0xff << 24) | (g << 16) | (g << 8) | g) | 0;
    }
    default:
      return 0;
  }
}

function unRle(data: Uint8Array, start: number, pixels: number, bpp: number): Uint8Array {
  const out = new Uint8Array(pixels * bpp);
  let p = start;
  let o = 0;
  while (o < out.length && p < data.length) {
    const hdr = data[p++]!;
    const count = (hdr & 0x7f) + 1;
    if ((hdr & 0x80) !== 0) {
      if (p + bpp > data.length) break;
      for (let k = 0; k < count; k++) {
        if (o + bpp <= out.length) out.set(data.subarray(p, p + bpp), o);
        o += bpp;
      }
      p += bpp;
    } else {
      const len = Math.min(count * bpp, out.length - o, data.length - p);
      if (len < 0) throw new RangeError('TGA RLE overrun');
      out.set(data.subarray(p, p + len), o);
      o += count * bpp;
      p += count * bpp;
    }
  }
  return out;
}

function orient(src: Int32Array, w: number, h: number, topDown: boolean, rtl: boolean): Int32Array {
  if (topDown && !rtl) return src;
  const out = new Int32Array(src.length);
  for (let y = 0; y < h; y++) {
    const sy = topDown ? y : h - 1 - y;
    if (!rtl) out.set(src.subarray(sy * w, sy * w + w), y * w);
    else for (let x = 0; x < w; x++) out[y * w + x] = src[sy * w + (w - 1 - x)]!;
  }
  return out;
}

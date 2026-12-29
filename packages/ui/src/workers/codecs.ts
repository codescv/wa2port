/**
 * Pure-TS decoders for WA2 image formats matching Android Kotlin `:core/image/`:
 * - `TgaDecoder.kt` (types 1/2/3 & RLE 9/10/11, `bpp == 0` 32-bpp inference quirk, `decodeIndexed`)
 * - `BmpDecoder.kt` (`BITMAPINFOHEADER`+ 8/24/32-bpp `BI_RGB` and 8-bpp `BI_RLE8`, mask levels)
 * - `AmpLut.kt` (`256`/`768`/`1280`-byte layouts, `mix(c, lut(c), a)` on straight colors)
 * - `Wa2Image.kt` (premultiply/unpremultiply rounding)
 *
 * All RGBA output buffers use top-down rows, `R, G, B, A` byte order (matching WebGL2
 * `gl.RGBA, gl.UNSIGNED_BYTE` and Canvas `ImageData`).
 */

export interface DecodedRgbaImage {
  readonly width: number;
  readonly height: number;
  readonly hasAlpha: boolean;
  readonly premultiplied: boolean;
  readonly data: Uint8Array;
}

export interface DecodedIndexedImage {
  readonly width: number;
  readonly height: number;
  readonly indices: Uint8Array;
  /** 256-entry palette in `R, G, B, A` byte order (1024 bytes). */
  readonly paletteRgba: Uint8Array;
}

export interface ParsedAmpLut {
  readonly name: string;
  readonly red: Uint8Array;
  readonly green: Uint8Array;
  readonly blue: Uint8Array;
  /** 256x1 RGBA8 strip ready for a WebGL2 `gl.RGBA8` LUT texture. */
  readonly rgbaStrip: Uint8Array;
}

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
  readonly topDown: boolean;
  readonly rightToLeft: boolean;
  readonly isRle: boolean;
  readonly baseType: number;
}

export interface DecodeTgaOptions {
  /** Convert straight alpha to premultiplied RGBA. Default `true`. */
  readonly premultiply?: boolean;
}

/** Exact `Wa2Image.premultiply` formula (`((c * a + 127) / 255) | 0`) in RGBA order. */
export function premultiplyRgbaInPlace(rgba: Uint8Array): void {
  for (let i = 0; i < rgba.byteLength; i += 4) {
    const a = rgba[i + 3]!;
    if (a === 255) continue;
    if (a === 0) {
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      continue;
    }
    rgba[i] = ((rgba[i]! * a + 127) / 255) | 0;
    rgba[i + 1] = ((rgba[i + 1]! * a + 127) / 255) | 0;
    rgba[i + 2] = ((rgba[i + 2]! * a + 127) / 255) | 0;
  }
}

/** Exact `Wa2Image.unpremultiply` formula in RGBA order. */
export function unpremultiplyRgbaInPlace(rgba: Uint8Array): void {
  for (let i = 0; i < rgba.byteLength; i += 4) {
    const a = rgba[i + 3]!;
    if (a === 255 || a === 0) continue;
    const half = a >> 1;
    rgba[i] = Math.min(255, ((rgba[i]! * 255 + half) / a) | 0);
    rgba[i + 1] = Math.min(255, ((rgba[i + 1]! * 255 + half) / a) | 0);
    rgba[i + 2] = Math.min(255, ((rgba[i + 2]! * 255 + half) / a) | 0);
  }
}

/**
 * Parses a `.AMP` color-grading LUT (`AmpLut.kt:6-75`).
 * - `>= 1024` B (e.g. `1280` B): `T0` master curve folded after channel curves (`T1=R, T2=G, T3=B`).
 * - `768` B: direct `R, G, B` curves.
 * - `256` B: `T0` applied to all 3 channels.
 */
export function parseAmpLut(name: string, data: Uint8Array): ParsedAmpLut {
  if (data.byteLength < 256 || data.byteLength % 256 !== 0) {
    throw new Error(`${name}: bad AMP size ${data.byteLength}`);
  }
  const tableCount = data.byteLength / 256;
  const red = new Uint8Array(256);
  const green = new Uint8Array(256);
  const blue = new Uint8Array(256);

  if (tableCount >= 4) {
    for (let i = 0; i < 256; i++) {
      red[i] = data[data[256 + i]!]!;
      green[i] = data[data[512 + i]!]!;
      blue[i] = data[data[768 + i]!]!;
    }
  } else if (tableCount === 3) {
    red.set(data.subarray(0, 256));
    green.set(data.subarray(256, 512));
    blue.set(data.subarray(512, 768));
  } else {
    red.set(data.subarray(0, 256));
    green.set(data.subarray(0, 256));
    blue.set(data.subarray(0, 256));
  }

  const rgbaStrip = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const o = i * 4;
    rgbaStrip[o] = red[i]!;
    rgbaStrip[o + 1] = green[i]!;
    rgbaStrip[o + 2] = blue[i]!;
    rgbaStrip[o + 3] = 255;
  }
  return { name, red, green, blue, rgbaStrip };
}

/**
 * Applies `lut` to an RGBA buffer in place using exact `AmpLut.kt:33-43` semantics:
 * `a === 0` is untouched; `0 < a < 255` blends `(lut(c) * a + c * (255 - a)) >> 8`
 * on straight (un-premultiplied) color channels.
 */
export function applyAmpLutRgbaInPlace(
  rgba: Uint8Array,
  lut: ParsedAmpLut,
  isPremultiplied: boolean,
): void {
  const { red, green, blue } = lut;
  for (let i = 0; i < rgba.byteLength; i += 4) {
    const a = rgba[i + 3]!;
    if (a === 0) continue;
    let r = rgba[i]!;
    let g = rgba[i + 1]!;
    let b = rgba[i + 2]!;
    if (a === 255) {
      rgba[i] = red[r]!;
      rgba[i + 1] = green[g]!;
      rgba[i + 2] = blue[b]!;
      continue;
    }
    if (isPremultiplied) {
      const half = a >> 1;
      r = Math.min(255, ((r * 255 + half) / a) | 0);
      g = Math.min(255, ((g * 255 + half) / a) | 0);
      b = Math.min(255, ((b * 255 + half) / a) | 0);
    }
    const inv = 255 - a;
    let r2 = (red[r]! * a + r * inv) >> 8;
    let g2 = (green[g]! * a + g * inv) >> 8;
    let b2 = (blue[b]! * a + b * inv) >> 8;
    if (isPremultiplied) {
      r2 = ((r2 * a + 127) / 255) | 0;
      g2 = ((g2 * a + 127) / 255) | 0;
      b2 = ((b2 * a + 127) / 255) | 0;
    }
    rgba[i] = r2;
    rgba[i + 1] = g2;
    rgba[i + 2] = b2;
  }
}

export function parseTgaHeader(data: Uint8Array): TgaHeader {
  if (data.byteLength < 18) {
    throw new Error(`TGA too short (${data.byteLength} B)`);
  }
  const u8 = (i: number) => data[i]!;
  const u16 = (i: number) => data[i]! | (data[i + 1]! << 8);
  const imageType = u8(2);
  const descriptor = u8(17);
  const isRle = imageType >= 9;
  return {
    idLength: u8(0),
    colorMapType: u8(1),
    imageType,
    cmFirst: u16(3),
    cmLength: u16(5),
    cmBpp: u8(7),
    width: u16(12),
    height: u16(14),
    bpp: u8(16),
    descriptor,
    topDown: (descriptor & 0x20) !== 0,
    rightToLeft: (descriptor & 0x10) !== 0,
    isRle,
    baseType: isRle ? imageType - 8 : imageType,
  };
}

function readTgaColorRgba(
  src: Uint8Array,
  offset: number,
  bpp: number,
  out: Uint8Array,
  dst: number,
): void {
  const bytesPP = (bpp + 7) >> 3;
  if (offset < 0 || offset + bytesPP > src.byteLength) {
    out[dst] = 0;
    out[dst + 1] = 0;
    out[dst + 2] = 0;
    out[dst + 3] = 0;
    return;
  }
  switch (bpp) {
    case 32:
      out[dst] = src[offset + 2]!;
      out[dst + 1] = src[offset + 1]!;
      out[dst + 2] = src[offset]!;
      out[dst + 3] = src[offset + 3]!;
      break;
    case 24:
      out[dst] = src[offset + 2]!;
      out[dst + 1] = src[offset + 1]!;
      out[dst + 2] = src[offset]!;
      out[dst + 3] = 255;
      break;
    case 15:
    case 16: {
      const v = src[offset]! | (src[offset + 1]! << 8);
      const r = (v >> 10) & 0x1f;
      const g = (v >> 5) & 0x1f;
      const b = v & 0x1f;
      out[dst] = ((r * 255) / 31) | 0;
      out[dst + 1] = ((g * 255) / 31) | 0;
      out[dst + 2] = ((b * 255) / 31) | 0;
      out[dst + 3] = 255;
      break;
    }
    case 8: {
      const g = src[offset]!;
      out[dst] = g;
      out[dst + 1] = g;
      out[dst + 2] = g;
      out[dst + 3] = 255;
      break;
    }
    default:
      out[dst] = 0;
      out[dst + 1] = 0;
      out[dst + 2] = 0;
      out[dst + 3] = 0;
      break;
  }
}

function unRleTga(data: Uint8Array, start: number, pixels: number, bytesPP: number): Uint8Array {
  const out = new Uint8Array(pixels * bytesPP);
  let p = start;
  let o = 0;
  while (o < out.byteLength && p < data.byteLength) {
    const hdr = data[p++]!;
    const count = (hdr & 0x7f) + 1;
    if ((hdr & 0x80) !== 0) {
      if (p + bytesPP > data.byteLength) break;
      for (let k = 0; k < count; k++) {
        if (o + bytesPP <= out.byteLength) {
          for (let b = 0; b < bytesPP; b++) out[o + b] = data[p + b]!;
        }
        o += bytesPP;
      }
      p += bytesPP;
    } else {
      const want = count * bytesPP;
      const len = Math.min(want, out.byteLength - o, data.byteLength - p);
      if (len > 0) out.set(data.subarray(p, p + len), o);
      o += want;
      p += want;
    }
  }
  return out;
}

export function decodeTga(data: Uint8Array, options: DecodeTgaOptions = {}): DecodedRgbaImage {
  const premultiply = options.premultiply ?? true;
  const h = parseTgaHeader(data);
  const { width, height } = h;
  if (width <= 0 || height <= 0) {
    throw new Error(`TGA bad size ${width}x${height}`);
  }
  let pos = 18 + h.idLength;

  let palette: Uint8Array | null = null;
  let paletteEntries = 0;
  if (h.colorMapType === 1) {
    const entryBytes = (h.cmBpp + 7) >> 3;
    paletteEntries = h.cmFirst + h.cmLength;
    palette = new Uint8Array(paletteEntries * 4);
    for (let i = 0; i < h.cmLength; i++) {
      readTgaColorRgba(data, pos + i * entryBytes, h.cmBpp, palette, (h.cmFirst + i) * 4);
    }
    pos += h.cmLength * entryBytes;
  }

  const pixelCount = width * height;
  let bpp = h.bpp;
  if (bpp === 0) {
    // WA2 char.pak quirk: infer depth from payload length when header declares bpp = 0.
    const inferred = Math.floor(((data.byteLength - pos) * 8) / pixelCount);
    bpp = inferred >= 32 ? 32 : inferred >= 24 ? 24 : inferred >= 16 ? 16 : 8;
  }
  const bytesPP = (bpp + 7) >> 3;
  let raw: Uint8Array;
  if (h.isRle) {
    raw = unRleTga(data, pos, pixelCount, bytesPP);
  } else {
    const need = pixelCount * bytesPP;
    if (pos + need <= data.byteLength) {
      raw = data.subarray(pos, pos + need);
    } else {
      raw = new Uint8Array(need);
      const avail = Math.max(0, data.byteLength - pos);
      if (avail > 0) raw.set(data.subarray(pos, pos + avail), 0);
    }
  }

  const rgba = new Uint8Array(pixelCount * 4);
  const { baseType, topDown, rightToLeft } = h;
  for (let sy = 0; sy < height; sy++) {
    const dy = topDown ? sy : height - 1 - sy;
    const srcRow = sy * width;
    const dstRow = dy * width;
    for (let sx = 0; sx < width; sx++) {
      const dx = rightToLeft ? width - 1 - sx : sx;
      const si = srcRow + sx;
      const dst = (dstRow + dx) * 4;
      if (baseType === 1) {
        const idx = raw[si]!;
        if (palette && idx < paletteEntries) {
          const po = idx * 4;
          rgba[dst] = palette[po]!;
          rgba[dst + 1] = palette[po + 1]!;
          rgba[dst + 2] = palette[po + 2]!;
          rgba[dst + 3] = palette[po + 3]!;
        } else {
          rgba[dst] = 0;
          rgba[dst + 1] = 0;
          rgba[dst + 2] = 0;
          rgba[dst + 3] = 255;
        }
      } else if (baseType === 3) {
        const g = raw[si]!;
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = 255;
      } else {
        readTgaColorRgba(raw, si * bytesPP, bpp, rgba, dst);
      }
    }
  }

  const hasAlpha = bpp === 32 || (baseType === 1 && h.cmBpp === 32);
  if (hasAlpha && premultiply) {
    premultiplyRgbaInPlace(rgba);
  }
  return {
    width,
    height,
    hasAlpha,
    premultiplied: premultiply || !hasAlpha,
    data: rgba,
  };
}

/**
 * Decodes an 8-bpp indexed/grey TGA without expanding to RGBA8 (matches `TgaDecoder.decodeIndexed`,
 * keeping 3200x3840 WA2 font atlases at ~12 MB instead of ~49 MB).
 */
export function decodeTgaIndexed(data: Uint8Array): DecodedIndexedImage {
  const h = parseTgaHeader(data);
  if (h.baseType !== 1 && h.baseType !== 3) {
    throw new Error(`not an 8-bpp indexed TGA (type ${h.imageType})`);
  }
  let pos = 18 + h.idLength;
  const paletteRgba = new Uint8Array(256 * 4);
  for (let g = 0; g < 256; g++) {
    paletteRgba[g * 4] = g;
    paletteRgba[g * 4 + 1] = g;
    paletteRgba[g * 4 + 2] = g;
    paletteRgba[g * 4 + 3] = 255;
  }
  if (h.colorMapType === 1) {
    const entryBytes = (h.cmBpp + 7) >> 3;
    for (let i = 0; i < h.cmLength; i++) {
      const idx = h.cmFirst + i;
      if (idx >= 0 && idx < 256) {
        readTgaColorRgba(data, pos + i * entryBytes, h.cmBpp, paletteRgba, idx * 4);
      }
    }
    pos += h.cmLength * entryBytes;
  }
  const n = h.width * h.height;
  let raw: Uint8Array;
  if (h.isRle) {
    raw = unRleTga(data, pos, n, 1);
  } else {
    raw = new Uint8Array(n);
    const avail = Math.min(n, Math.max(0, data.byteLength - pos));
    if (avail > 0) raw.set(data.subarray(pos, pos + avail), 0);
  }
  let indices: Uint8Array;
  if (h.topDown) {
    indices = raw;
  } else {
    indices = new Uint8Array(n);
    for (let y = 0; y < h.height; y++) {
      const srcOff = (h.height - 1 - y) * h.width;
      indices.set(raw.subarray(srcOff, srcOff + h.width), y * h.width);
    }
  }
  return { width: h.width, height: h.height, indices, paletteRgba };
}

/** Extracts palette alpha channel per pixel (`GlyphAtlasText.alphaBitmap`). */
export function indexedToAlpha8(img: DecodedIndexedImage): Uint8Array {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = img.paletteRgba[i * 4 + 3]!;
  const out = new Uint8Array(img.indices.byteLength);
  for (let i = 0; i < out.byteLength; i++) {
    out[i] = lut[img.indices[i]!]!;
  }
  return out;
}

/** Decodes Windows BMP (`BI_RGB` 8/24/32-bpp and `BI_RLE8`, bottom-up or top-down) into opaque RGBA8. */
export function decodeBmp(data: Uint8Array): DecodedRgbaImage {
  if (data.byteLength < 54 || data[0] !== 0x42 || data[1] !== 0x4d) {
    throw new Error('not a BMP');
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const dataOff = view.getInt32(10, true);
  const hdrSize = view.getInt32(14, true);
  const width = view.getInt32(18, true);
  const rawH = view.getInt32(22, true);
  const bpp = view.getUint16(28, true);
  const compression = view.getInt32(30, true);
  let colors = view.getInt32(46, true);
  const topDown = rawH < 0;
  const height = Math.abs(rawH);
  if (width <= 0 || height <= 0) {
    throw new Error('BMP bad size');
  }

  const palOff = 14 + hdrSize;
  if (bpp <= 8 && colors === 0) colors = 1 << bpp;
  const palette = new Uint8Array(256 * 4);
  for (let i = 0; i < Math.min(colors, 256); i++) {
    const p = palOff + i * 4;
    if (p + 3 < data.byteLength) {
      palette[i * 4] = data[p + 2]!;
      palette[i * 4 + 1] = data[p + 1]!;
      palette[i * 4 + 2] = data[p]!;
      palette[i * 4 + 3] = 255;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  const putPalette = (x: number, row: number, idx: number) => {
    const y = topDown ? row : height - 1 - row;
    if (x >= 0 && x < width && y >= 0 && y < height) {
      const dst = (y * width + x) * 4;
      const po = idx * 4;
      rgba[dst] = palette[po]!;
      rgba[dst + 1] = palette[po + 1]!;
      rgba[dst + 2] = palette[po + 2]!;
      rgba[dst + 3] = palette[po + 3]!;
    }
  };

  if (compression === 1 && bpp === 8) {
    let p = dataOff;
    let x = 0;
    let row = 0;
    while (p + 1 < data.byteLength) {
      const a = data[p]!;
      const b = data[p + 1]!;
      p += 2;
      if (a > 0) {
        for (let k = 0; k < a; k++) putPalette(x++, row, b);
      } else if (b === 0) {
        x = 0;
        row++;
      } else if (b === 1) {
        break;
      } else if (b === 2) {
        if (p + 1 >= data.byteLength) break;
        x += data[p]!;
        row += data[p + 1]!;
        p += 2;
      } else {
        for (let k = 0; k < b && p + k < data.byteLength; k++) {
          putPalette(x++, row, data[p + k]!);
        }
        p += b + (b & 1);
      }
    }
    return { width, height, hasAlpha: false, premultiplied: true, data: rgba };
  }

  const stride = Math.floor((width * bpp + 31) / 32) * 4;
  for (let row = 0; row < height; row++) {
    const base = dataOff + row * stride;
    const y = topDown ? row : height - 1 - row;
    const rowDst = y * width * 4;
    for (let x = 0; x < width; x++) {
      const dst = rowDst + x * 4;
      if (bpp === 8) {
        if (base + x < data.byteLength) {
          const po = data[base + x]! * 4;
          rgba[dst] = palette[po]!;
          rgba[dst + 1] = palette[po + 1]!;
          rgba[dst + 2] = palette[po + 2]!;
          rgba[dst + 3] = palette[po + 3]!;
        }
      } else if (bpp === 24) {
        const p = base + x * 3;
        if (p + 2 < data.byteLength) {
          rgba[dst] = data[p + 2]!;
          rgba[dst + 1] = data[p + 1]!;
          rgba[dst + 2] = data[p]!;
          rgba[dst + 3] = 255;
        }
      } else if (bpp === 32) {
        const p = base + x * 4;
        if (p + 3 < data.byteLength) {
          rgba[dst] = data[p + 2]!;
          rgba[dst + 1] = data[p + 1]!;
          rgba[dst + 2] = data[p]!;
          rgba[dst + 3] = 255;
        }
      }
    }
  }
  return { width, height, hasAlpha: false, premultiplied: true, data: rgba };
}

/** Extracts top-down grey levels (red channel) from a BMP dissolve mask (`BmpDecoder.maskLevels`). */
export function decodeBmpMaskLevels(data: Uint8Array): { width: number; height: number; levels: Uint8Array } {
  const img = decodeBmp(data);
  const count = img.width * img.height;
  const levels = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    levels[i] = img.data[i * 4]!;
  }
  return { width: img.width, height: img.height, levels };
}

export function decodeImageWithLuts(
  data: Uint8Array,
  format: 'tga' | 'bmp',
  luts: readonly ParsedAmpLut[] = [],
  premultiply = true,
): DecodedRgbaImage {
  const img = format === 'bmp' ? decodeBmp(data) : decodeTga(data, { premultiply: false });
  for (const lut of luts) {
    applyAmpLutRgbaInPlace(img.data, lut, false);
  }
  if (img.hasAlpha && premultiply) {
    premultiplyRgbaInPlace(img.data);
  }
  return {
    width: img.width,
    height: img.height,
    hasAlpha: img.hasAlpha,
    premultiplied: premultiply || !img.hasAlpha,
    data: img.data,
  };
}

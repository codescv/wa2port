import { IndexedImage, Wa2Image } from './wa2-image.js';

interface Decoded {
  readonly width: number;
  readonly height: number;
  readonly argb: Int32Array;
}

/**
 * Decoder for the Windows BMP files in `grp.pak` (port of `BmpDecoder.kt`): `BITMAPINFOHEADER`+
 * with BI_RGB 8/24/32-bpp and BI_RLE8, bottom-up and top-down. Masks are 1280×720 8-bpp grey ramps.
 */
export const BmpDecoder = {
  decode(data: Uint8Array): Wa2Image {
    const d = parse(data);
    return new Wa2Image(d.width, d.height, d.argb.slice(), false, true);
  },

  /** Grey value (red channel) per pixel, top-down. */
  maskLevels(data: Uint8Array): IndexedImage {
    const d = parse(data);
    const out = new Uint8Array(d.width * d.height);
    for (let i = 0; i < out.length; i++) out[i] = (d.argb[i]! >>> 16) & 0xff;
    const pal = Int32Array.from({ length: 256 }, (_, g) => (0xff << 24) | (g << 16) | (g << 8) | g);
    return new IndexedImage(d.width, d.height, out, pal);
  },
};

function parse(data: Uint8Array): Decoded {
  const u8 = (i: number) => {
    const v = data[i];
    if (v === undefined) throw new RangeError(`BMP read past end (${i})`);
    return v;
  };
  const u16 = (i: number) => u8(i) | (u8(i + 1) << 8);
  const s32 = (i: number) => (u8(i) | (u8(i + 1) << 8) | (u8(i + 2) << 16) | (u8(i + 3) << 24)) | 0;
  if (!(data.length >= 54 && data[0] === 0x42 && data[1] === 0x4d)) throw new Error('not a BMP');
  const dataOff = s32(10);
  const hdrSize = s32(14);
  const w = s32(18);
  const rawH = s32(22);
  const bpp = u16(28);
  const compression = s32(30);
  let colors = s32(46);
  const topDown = rawH < 0;
  const h = Math.abs(rawH) | 0;
  if (!(w > 0 && h > 0)) throw new Error('BMP bad size');
  const palOff = 14 + hdrSize;
  if (bpp <= 8 && colors === 0) colors = 1 << bpp;
  const palette = new Int32Array(256);
  for (let i = 0; i < Math.min(colors, 256); i++) {
    const p = palOff + i * 4;
    if (p + 3 < data.length) palette[i] = ((0xff << 24) | (u8(p + 2) << 16) | (u8(p + 1) << 8) | u8(p)) | 0;
  }
  const out = new Int32Array(w * h);
  const put = (x: number, row: number, c: number) => {
    const y = topDown ? row : h - 1 - row;
    if (x >= 0 && x < w && y >= 0 && y < h) out[y * w + x] = c;
  };
  if (compression === 1 && bpp === 8) {
    let p = dataOff;
    let x = 0;
    let row = 0;
    loop: while (p + 1 < data.length) {
      const a = u8(p);
      const b = u8(p + 1);
      p += 2;
      if (a > 0) {
        for (let k = 0; k < a; k++) put(x++, row, palette[b]!);
      } else {
        switch (b) {
          case 0:
            x = 0;
            row++;
            break;
          case 1:
            break loop;
          case 2:
            x += u8(p);
            row += u8(p + 1);
            p += 2;
            break;
          default:
            for (let k = 0; k < b; k++) put(x++, row, palette[u8(p + k)]!);
            p += b + (b & 1);
        }
      }
    }
    return { width: w, height: h, argb: out };
  }
  const stride = Math.trunc((w * bpp + 31) / 32) * 4;
  for (let row = 0; row < h; row++) {
    const base = dataOff + row * stride;
    for (let x = 0; x < w; x++) {
      let c = 0;
      if (bpp === 8) c = base + x < data.length ? palette[u8(base + x)]! : 0;
      else if (bpp === 24) {
        const p = base + x * 3;
        c = p + 2 < data.length ? ((0xff << 24) | (u8(p + 2) << 16) | (u8(p + 1) << 8) | u8(p)) | 0 : 0;
      } else if (bpp === 32) {
        const p = base + x * 4;
        c = p + 3 < data.length ? ((0xff << 24) | (u8(p + 2) << 16) | (u8(p + 1) << 8) | u8(p)) | 0 : 0;
      }
      put(x, row, c);
    }
  }
  return { width: w, height: h, argb: out };
}

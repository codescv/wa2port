import { Wa2Image } from './wa2-image.js';

/**
 * `.AMP` colour-grading lookup tables from `grp.pak` (port of `AmpLut.kt`; `WA2.exe` LUT loop
 * 0x438cad).
 *
 * Layouts: 1280 B = five 256-entry tables `T0..T4` where per channel `c' = T0[Tc[c]]` (T1 = R,
 * T2 = G, T3 = B, T0 master applied after the channel curve, T4 unused); 256 B = `T0` only;
 * 768 B = R, G, B curves. Alpha 0 pixels are untouched; partial alpha blends
 * `(lut(c)·a + c·(255−a)) >> 8` on straight colours.
 */
export class AmpLut {
  readonly red: Int32Array;
  readonly green: Int32Array;
  readonly blue: Int32Array;

  constructor(
    readonly name: string,
    readonly tables: readonly Int32Array[],
  ) {
    const identity = Int32Array.from({ length: 256 }, (_, i) => i);
    if (tables.length >= 4) {
      const m = tables[0]!;
      this.red = Int32Array.from({ length: 256 }, (_, i) => m[tables[1]![i]!]!);
      this.green = Int32Array.from({ length: 256 }, (_, i) => m[tables[2]![i]!]!);
      this.blue = Int32Array.from({ length: 256 }, (_, i) => m[tables[3]![i]!]!);
    } else if (tables.length === 3) {
      this.red = tables[0]!;
      this.green = tables[1]!;
      this.blue = tables[2]!;
    } else if (tables.length > 0) {
      this.red = tables[0]!;
      this.green = tables[0]!;
      this.blue = tables[0]!;
    } else {
      this.red = identity;
      this.green = identity;
      this.blue = identity;
    }
  }

  /** Applies the LUT to one straight `ARGB` pixel; α = 0 is skipped. */
  apply(argb: number): number {
    const a = argb >>> 24;
    if (a === 0) return argb | 0;
    const r = (argb >>> 16) & 0xff;
    const g = (argb >>> 8) & 0xff;
    const b = argb & 0xff;
    if (a === 255) return ((argb & 0xff000000) | (this.red[r]! << 16) | (this.green[g]! << 8) | this.blue[b]!) | 0;
    const r2 = (this.red[r]! * a + r * (255 - a)) >> 8;
    const g2 = (this.green[g]! * a + g * (255 - a)) >> 8;
    const b2 = (this.blue[b]! * a + b * (255 - a)) >> 8;
    return ((a << 24) | (r2 << 16) | (g2 << 8) | b2) | 0;
  }

  /** Packs the effective curves into a 256×1 RGBA strip (GL LUT texture). */
  toRgbaStrip(): Uint8Array {
    const out = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      out[i * 4] = this.red[i]! & 0xff;
      out[i * 4 + 1] = this.green[i]! & 0xff;
      out[i * 4 + 2] = this.blue[i]! & 0xff;
      out[i * 4 + 3] = 0xff;
    }
    return out;
  }

  /** Returns a graded copy of [img] (premultiplied images are unpremultiplied around the lookup). */
  applyTo(img: Wa2Image): Wa2Image {
    const out = new Int32Array(img.pixels.length);
    for (let i = 0; i < out.length; i++) {
      const p = img.pixels[i]!;
      const a = p >>> 24;
      out[i] = !img.premultiplied || a === 255 ? this.apply(p) : a === 0 ? p : Wa2Image.premultiply(this.apply(Wa2Image.unpremultiply(p)));
    }
    return new Wa2Image(img.width, img.height, out, img.hasAlpha, img.premultiplied);
  }

  static parse(name: string, data: Uint8Array): AmpLut {
    if (!(data.length >= 256 && data.length % 256 === 0)) throw new Error(`${name}: bad AMP size ${data.length}`);
    const tables: Int32Array[] = [];
    for (let t = 0; t < data.length / 256; t++) tables.push(Int32Array.from(data.subarray(t * 256, t * 256 + 256)));
    return new AmpLut(name, tables);
  }

  /** Default sprite LUT per `SetTimeMode` when the background has no `B….amp` (.data 0x4be328). */
  static timeModeDefault(timeMode: number): string | null {
    switch (timeMode) {
      case 1:
        return 'evening.AMP';
      case 2:
        return 'night.AMP';
      case 3:
        return 'indoor.AMP';
      default:
        return null;
    }
  }
}

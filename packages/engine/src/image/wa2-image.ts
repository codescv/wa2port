/**
 * A decoded image, top-down rows, `0xAARRGGBB` pixels (port of `Wa2Image.kt`). Pixels are stored as
 * signed Int32 (Kotlin `IntArray`). Pixels are premultiplied when [premultiplied] is true.
 */
export class Wa2Image {
  constructor(
    readonly width: number,
    readonly height: number,
    readonly pixels: Int32Array,
    readonly hasAlpha: boolean,
    readonly premultiplied: boolean,
  ) {
    if (pixels.length !== width * height) throw new Error(`pixel buffer ${pixels.length} != ${width}x${height}`);
  }

  get(x: number, y: number): number {
    return this.pixels[y * this.width + x]!;
  }

  alphaAt(x: number, y: number): number {
    return this.pixels[y * this.width + x]! >>> 24;
  }

  /** RGBA byte order (GL `RGBA/UNSIGNED_BYTE`). */
  toRgbaBytes(): Uint8Array {
    const out = new Uint8Array(this.pixels.length * 4);
    let o = 0;
    for (const p of this.pixels) {
      out[o++] = (p >>> 16) & 0xff;
      out[o++] = (p >>> 8) & 0xff;
      out[o++] = p & 0xff;
      out[o++] = (p >>> 24) & 0xff;
    }
    return out;
  }

  /** Returns a copy with straight (non-premultiplied) alpha. */
  unpremultiplied(): Wa2Image {
    if (!this.premultiplied) return this;
    const out = new Int32Array(this.pixels.length);
    for (let i = 0; i < out.length; i++) out[i] = Wa2Image.unpremultiply(this.pixels[i]!);
    return new Wa2Image(this.width, this.height, out, this.hasAlpha, false);
  }

  /** Copies the [w]×[h] sub-rectangle at ([x], [y]). */
  crop(x: number, y: number, w: number, h: number): Wa2Image {
    const out = new Int32Array(w * h);
    for (let row = 0; row < h; row++) {
      const sy = y + row;
      if (sy < 0 || sy >= this.height) continue;
      for (let col = 0; col < w; col++) {
        const sx = x + col;
        if (sx >= 0 && sx < this.width) out[row * w + col] = this.pixels[sy * this.width + sx]!;
      }
    }
    return new Wa2Image(w, h, out, this.hasAlpha, this.premultiplied);
  }

  static premultiply(argb: number): number {
    const a = argb >>> 24;
    if (a === 255) return argb | 0;
    if (a === 0) return 0;
    const r = ((argb >>> 16) & 0xff) * a + 127;
    const g = ((argb >>> 8) & 0xff) * a + 127;
    const b = (argb & 0xff) * a + 127;
    return ((a << 24) | (Math.trunc(r / 255) << 16) | (Math.trunc(g / 255) << 8) | Math.trunc(b / 255)) | 0;
  }

  static unpremultiply(argb: number): number {
    const a = argb >>> 24;
    if (a === 255 || a === 0) return argb | 0;
    const r = Math.min(255, Math.trunc((((argb >>> 16) & 0xff) * 255 + Math.trunc(a / 2)) / a));
    const g = Math.min(255, Math.trunc((((argb >>> 8) & 0xff) * 255 + Math.trunc(a / 2)) / a));
    const b = Math.min(255, Math.trunc(((argb & 0xff) * 255 + Math.trunc(a / 2)) / a));
    return ((a << 24) | (r << 16) | (g << 8) | b) | 0;
  }
}

/** An 8-bit indexed image with a 256-entry `ARGB` palette (top-down rows). */
export class IndexedImage {
  constructor(
    readonly width: number,
    readonly height: number,
    readonly indices: Uint8Array,
    readonly palette: Int32Array,
  ) {}

  index(x: number, y: number): number {
    return this.indices[y * this.width + x]!;
  }

  /** Grey level (red channel of the palette entry) at ([x], [y]). */
  level(x: number, y: number): number {
    return (this.palette[this.index(x, y)]! >>> 16) & 0xff;
  }
}
